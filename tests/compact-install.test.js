"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const installer = require("../lib/installer");
const manifest = require("../lib/manifest");
const runtime = require("../lib/task-runtime");
const codegen = require("../lib/codegen");

function fixture(fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-compact-")));
  const put = (rel, value) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  const install = (options = {}) => { const plan = installer.buildPlan(root, options); const result = installer.applyPlan(plan, { confirm: true, planHash: plan.planHash }); assert.equal(result.ok, true, JSON.stringify(result)); return plan; };
  try { return fn({ root, put, install }); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test("compact default includes the Codex MCP entry and keeps task resources in the package", () => fixture(({ root, install }) => {
  const plan = install();
  assert.deepEqual(plan.actions.map((item) => item.rel).sort(), [".agents/skills/wl-skills-bd/SKILL.md", ".codex/config.toml", "AGENTS.md"]);
  assert.deepEqual(fs.readdirSync(root).sort(), [".agents", ".codex", ".wl-skills", "AGENTS.md"]);
  assert.equal(plan.installOptions.mcp, true);
  assert.equal(runtime.doctorHost(root, "codex").mcpConfiguration.status, "runtime-missing");
  assert.ok(fs.existsSync(path.join(root, manifest.MANIFEST_NAME)));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, ".wl-skills/config.json"), "utf8")).hosts, ["codex"]);
  const task = runtime.task(root, "Redis 缓存缺 TTL", { runId: "compact-real" });
  assert.equal(task.ready, true);
  assert.equal(task.preflight.source, "package");
  assert.ok(task.preflight.skills.every((item) => path.isAbsolute(item.file) && item.packageVersion === require("../package.json").version));
  assert.equal(runtime.status(root, { runId: "compact-real" }).runId, "compact-real");
  assert.equal(runtime.doctorHost(root, "codex").entryReadiness, "ready");
}));

test("host policy uses config and deduplicates common roots, directory presence cannot widen installation", () => fixture(({ root, put, install }) => {
  put("package.json", JSON.stringify({ wlSkills: { schemaVersion: 1, hosts: ["codex", "zcode", "kilo"], integration: "compact" } }));
  put(".cursor/user.txt", "other tool");
  const plan = install();
  assert.equal(plan.actions.filter((item) => item.rel.endsWith("/SKILL.md")).length, 1);
  assert.ok(!fs.existsSync(path.join(root, ".cursor/skills")));
  const selected = install({ hosts: "claude,cline", mcp: true });
  assert.equal(selected.actions.filter((item) => item.rel.endsWith("/SKILL.md") && item.action !== "remove-stale").length, 1);
  assert.ok(fs.existsSync(path.join(root, ".claude/skills/wl-skills-bd/SKILL.md")));
  assert.ok(!fs.existsSync(path.join(root, ".cline")));
  assert.ok(fs.existsSync(path.join(root, ".mcp.json")));
  assert.ok(!fs.existsSync(path.join(root, ".cursor/mcp.json")));
}));

test("compact Copilot bootstrap reaches the installed gateway and its local executor without copied rule trees", () => fixture(({ root, install }) => {
  install({ hosts: "copilot" });
  const entry = fs.readFileSync(path.join(root, ".github/copilot-instructions.md"), "utf8");
  const gatewayPath = entry.match(/`([^`]+\/wl-skills-bd\/SKILL\.md)`/)?.[1];
  assert.ok(gatewayPath, "Copilot 必须直接指向实际已安装的发现入口");
  const gateway = fs.readFileSync(path.join(root, gatewayPath), "utf8");
  const command = gateway.match(/`node ([^`]+ task --input "<完整任务>" --target \. --json)`/)?.[1];
  assert.ok(command, "发现入口应优先给出项目本地执行器");
  const packageParent = path.join(root, "node_modules/@agile-team");
  fs.mkdirSync(packageParent, { recursive: true });
  fs.symlinkSync(path.resolve(__dirname, ".."), path.join(packageParent, "wl-skills-bd"), process.platform === "win32" ? "junction" : "dir");
  const args = command.replace('"<完整任务>"', '"Redis 缓存缺 TTL"').match(/(?:[^\s"]+|"[^"]*")+/g).map((value) => value.replace(/^"|"$/g, ""));
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const task = JSON.parse(result.stdout);
  assert.equal(task.ready, true);
  assert.equal(task.packageVersion, require("../package.json").version);
  assert.ok(task.decision.requiredFiles.length > 0);
  assert.ok(task.decision.requiredFiles.every((file) => path.isAbsolute(file) && fs.statSync(file).isFile()));
  assert.ok(!fs.existsSync(path.join(root, ".github/skills")));
  assert.ok(!fs.existsSync(path.join(root, ".github/standards")));
  const fallback = gateway.match(/`(npx [^`]+)`/)?.[1];
  const flags = fallback.split(/\s+/);
  assert.ok(flags.includes("--offline"), "缺少本地依赖时仅允许已有缓存，不因技能调用联网下载");
  assert.equal(flags[flags.indexOf("--package") + 1], `@agile-team/wl-skills-bd@${task.packageVersion}`);
}));

test("compact migration removes only owned unchanged copies and preserves project profiles, overrides and Maven paths", () => fixture(({ root, put, install }) => {
  install({ integration: "expanded", hosts: "all", mcp: true });
  const old = path.join(root, manifest.LEGACY_MANIFEST_NAME);
  fs.renameSync(path.join(root, manifest.MANIFEST_NAME), old);
  put("pom.xml", '<project><build><plugins><configuration><configLocation>${maven.multiModuleProjectDirectory}/.github/java-quality/checkstyle/checkstyle.xml</configLocation></configuration></plugins></build></project>');
  const custom = ".github/skills/test/unit-test-gen/SKILL.md";
  fs.appendFileSync(path.join(root, custom), "\nProject-specific requirement.\n");
  put(".github/foreign.md", "user documentation");
  const profile = fs.readFileSync(path.join(root, ".wl-skills-bd/contracts/wl-delivery-profile.v1.json"));
  const plan = install({ integration: "compact", hosts: "codex", mcp: false });
  assert.ok(plan.actions.some((item) => item.rel === custom && item.action === "preserve-stale"));
  assert.ok(fs.existsSync(path.join(root, custom)));
  assert.deepEqual(fs.readFileSync(path.join(root, ".wl-skills-bd/contracts/wl-delivery-profile.v1.json")), profile);
  assert.ok(fs.existsSync(path.join(root, ".github/java-quality/checkstyle/checkstyle.xml")));
  assert.ok(!fs.existsSync(path.join(root, ".github/templates/Entity.java.tmpl")));
  assert.ok(!fs.existsSync(path.join(root, ".wl-skills-bd/schemas/contract.schema.json")));
  assert.equal(fs.readFileSync(path.join(root, ".github/foreign.md"), "utf8"), "user documentation");
  assert.ok(!fs.existsSync(old));
  assert.equal(runtime.task(root, "生成单元测试", { persist: false }).preflight.skills[0].source, "project-override");
  assert.equal(manifest.readManifest(root).files[custom].kind, "reference");
}));

test("failed compact manifest migration restores legacy ownership and all removed assets", () => fixture(({ root, install }) => {
  install({ integration: "expanded", hosts: "all", mcp: true });
  const legacy = path.join(root, manifest.LEGACY_MANIFEST_NAME);
  fs.renameSync(path.join(root, manifest.MANIFEST_NAME), legacy);
  const before = fs.readFileSync(legacy);
  const configBefore = fs.readFileSync(path.join(root, ".wl-skills/config.json"));
  const ignoreFile = path.join(root, ".wl-skills/state/.gitignore");
  fs.writeFileSync(ignoreFile, "# Team runtime cache\nteam-cache/\n");
  const ignoreBefore = fs.readFileSync(ignoreFile);
  const template = path.join(root, ".github/templates/Entity.java.tmpl");
  const bytes = fs.readFileSync(template);
  const plan = installer.buildPlan(root, { integration: "compact", hosts: "codex", mcp: false });
  const rename = fs.renameSync;
  let injected = false;
  fs.renameSync = (source, destination) => { if (!injected && destination === path.join(root, manifest.MANIFEST_NAME)) { injected = true; throw new Error("injected compact manifest failure"); } return rename(source, destination); };
  let result;
  try { result = installer.applyPlan(plan, { confirm: true, planHash: plan.planHash }); } finally { fs.renameSync = rename; }
  assert.equal(result.rolledBack, true);
  assert.deepEqual(fs.readFileSync(legacy), before);
  assert.deepEqual(fs.readFileSync(path.join(root, ".wl-skills/config.json")), configBefore);
  assert.deepEqual(fs.readFileSync(ignoreFile), ignoreBefore);
  assert.deepEqual(fs.readFileSync(template), bytes);
  assert.ok(!fs.existsSync(path.join(root, manifest.MANIFEST_NAME)));
}));

test("legacy codegen ownership remains readable after state directory consolidation", () => fixture(({ root, put }) => {
  const state = { schemaVersion: 1, generator: "@agile-team/wl-skills-bd", contracts: { retained: { files: {} } } };
  put(".wl-skills-bd/.state/codegen-manifest.json", JSON.stringify(state));
  assert.equal(codegen.readStatePath(root), path.join(root, ".wl-skills-bd/.state/codegen-manifest.json"));
  put(codegen.STATE_REL, JSON.stringify({ ...state, contracts: { current: { files: {} } } }));
  assert.equal(codegen.readStatePath(root), path.join(root, codegen.STATE_REL));
}));


test("configuration persistence merges existing dependencies and rejects configuration drift before any install write", () => fixture(({ root, put, install }) => {
  put("package.json", JSON.stringify({ name: "business", devDependencies: { existing: "1.0.0" }, wlSkills: { custom: "keep", hosts: ["codex"] } }));
  install({ hosts: "codex,zcode,kilo" });
  const metadata = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.deepEqual(metadata.devDependencies, { existing: "1.0.0" });
  assert.equal(metadata.wlSkills.custom, "keep");
  assert.deepEqual(metadata.wlSkills.hosts, ["codex"]);
  assert.deepEqual(metadata.wlSkills.packages.bd.hosts, ["codex", "zcode", "kilo"]);
  const plan = installer.buildPlan(root, { hosts: "claude" });
  put("package.json", JSON.stringify({ ...metadata, userChange: true }));
  const result = installer.applyPlan(plan, { confirm: true, planHash: plan.planHash });
  assert.equal(result.reason, "plan-changed");
  assert.ok(!fs.existsSync(path.join(root, ".claude")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).userChange, true);
}));

test("a directory occupying a required resource remains a visible gap", () => fixture(({ root, install }) => {
  install();
  fs.mkdirSync(path.join(root, ".github/standards/20-redis-cache.md"), { recursive: true });
  const task = runtime.task(root, "Redis 缓存缺 TTL", { persist: false });
  assert.equal(task.ready, false);
  assert.equal(task.decision.status, "gap");
  assert.ok(task.preflight.standards.some((item) => item.reason === "resource-is-not-file"));
  assert.equal(runtime.doctorHost(root, "codex").hostDiscovery, "unverified");
}));


test("shared runtime ignore preserves team rules, is idempotent and remains outside package clean ownership", () => fixture(({ root, put, install }) => {
  const relative = ".wl-skills/state/.gitignore";
  const original = "# Team generated files\r\nteam-cache/\r\n";
  put(relative, original);
  const plan = install();
  const first = fs.readFileSync(path.join(root, relative), "utf8");
  assert.ok(first.startsWith(original));
  for (const line of ["*/runs/", "*/cache/", "*/backups/"]) assert.equal(first.split(/\r?\n/).filter((item) => item === line).length, 1);
  assert.ok(!manifest.readManifest(root).files[relative]);
  assert.equal(installer.publicInstallPlan(plan).runtimeIgnore.rel, relative);
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
  assert.equal(git("init", "--quiet").status, 0);
  for (const runtimeFile of [".wl-skills/state/bd/runs/test.json", ".wl-skills/state/bd/cache/test.json", ".wl-skills/state/bd/backups/fix/test.java"]) {
    put(runtimeFile, "runtime evidence");
    assert.equal(git("check-ignore", "--quiet", runtimeFile).status, 0, runtimeFile);
  }
  assert.equal(git("check-ignore", "--quiet", manifest.MANIFEST_NAME).status, 1, "ownership manifests remain committable");
  install();
  assert.equal(fs.readFileSync(path.join(root, relative), "utf8"), first);
  const clean = installer.buildCleanPlan(root);
  assert.equal(installer.applyCleanPlan(clean, { confirm: true, planHash: clean.planHash }).ok, true);
  assert.equal(fs.readFileSync(path.join(root, relative), "utf8"), first);
}));

test("adding hosts includes their MCP entries unless an explicit scope is saved", () => fixture(({ root, install, put }) => {
  install();
  put(".vscode/mcp.json", '{"servers":{}}');
  const extended = install({ hosts: "codex,gemini-cli,copilot" });
  assert.deepEqual(installer.publicInstallPlan(extended).mcp.hosts, ["codex", "gemini", "copilot"]);
  assert.deepEqual(Object.keys(extended.managedMcp.records).sort(), [".codex/config.toml", ".gemini/settings.json", ".vscode/mcp.json"]);
  assert.ok(!fs.existsSync(path.join(root, ".github/copilot-instructions.md")));
  assert.equal(install().installOptions.mcpHosts, undefined);
}));

test("explicit MCP scope survives updates and config loss, empty scope keeps the skill only", () => fixture(({ root, put, install }) => {
  const config = ".wl-skills/config.json";
  put(config, JSON.stringify({ hosts: ["codex", "gemini"], mcpHosts: ["gemini-cli"] }));
  assert.deepEqual(Object.keys(install().managedMcp.records), [".gemini/settings.json"]);
  fs.unlinkSync(path.join(root, config));
  const expanded = install({ hosts: "codex,gemini,copilot" });
  assert.deepEqual(installer.publicInstallPlan(expanded).mcp.hosts, ["gemini"]);
  put(config, JSON.stringify({ hosts: ["gemini"], mcpHosts: [] }));
  const scoped = install();
  assert.deepEqual(installer.publicInstallPlan(scoped).mcp.hosts, []);
  assert.ok(!fs.existsSync(path.join(root, ".gemini/settings.json")));
  assert.equal(runtime.doctorHost(root, "gemini").entryReadiness, "ready");
  assert.equal(runtime.doctorHost(root, "gemini").mcpConfiguration.status, "not-requested");
}));
