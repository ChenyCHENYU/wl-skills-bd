"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const installer = require("../lib/installer");
const { readManifest, writeManifest, MANIFEST_NAME } = require("../lib/manifest");
const { hashJson } = require("../lib/deterministic");
const { getJsoncValue, getJsoncNodeText } = require("../lib/shared-jsonc.cjs");
const { hash } = require("../lib/shared-assets");
const pkg = require("../package.json");
const OWNER = "wl-skills-bd";

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-native-mcp-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (rel, content) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
  put("package.json", JSON.stringify({ private: true, devDependencies: { [pkg.name]: pkg.version } }));
  fs.mkdirSync(path.join(root, "node_modules/@agile-team"), { recursive: true });
  fs.symlinkSync(path.resolve(__dirname, ".."), path.join(root, "node_modules/@agile-team/wl-skills-bd"), process.platform === "win32" ? "junction" : "dir");
  const install = options => { const plan = installer.buildPlan(root, options); const result = installer.applyPlan(plan, { confirm: true, planHash: plan.planHash }); assert.equal(result.ok, true, JSON.stringify(result)); return plan; };
  return { root, put, install, read: rel => fs.readFileSync(path.join(root, rel), "utf8") };
}

test("native MCP plans selected hosts, binds local execution and keeps preview/hash guards", t => {
  const f = fixture(t), before = fs.readdirSync(f.root).sort();
  const plan = installer.buildPlan(f.root, { hosts: "codex,cursor,claude" });
  assert.deepEqual(fs.readdirSync(f.root).sort(), before);
  assert.ok(plan.actions.some(item => item.rel === ".codex/config.toml"));
  assert.ok(!plan.actions.some(item => item.rel === ".vscode/mcp.json"));
  assert.equal(installer.applyPlan(plan, { planHash: plan.planHash }).reason, "confirm-required");
  assert.equal(installer.applyPlan(plan, { confirm: true, planHash: "wrong" }).reason, "plan-hash-mismatch");
  assert.equal(installer.applyPlan(plan, { confirm: true, planHash: plan.planHash }).ok, true);
  const state = readManifest(f.root);
  assert.deepEqual(Object.keys(state.managedMcp.records).sort(), [".codex/config.toml", ".cursor/mcp.json", ".mcp.json"]);
  assert.ok(!Object.keys(state.files).some(rel => /(?:mcp\.json|config\.toml)$/.test(rel)), "MCP ownership must not be duplicated in legacy file units");
  for (const rel of Object.keys(state.managedMcp.records)) {
    const body = f.read(rel);
    assert.ok(body.includes("WL_PROJECT_ROOT")); assert.ok(body.includes("wl-skills-bd")); assert.ok(!body.includes('"npx"'));
  }
  assert.equal(getJsoncValue(f.read(".cursor/mcp.json"), ["mcpServers", OWNER, "env", "WL_PROJECT_ROOT"]), f.root);
});

test("native configuration drift after preview causes zero install writes", t => {
  const f = fixture(t);
  const plan = installer.buildPlan(f.root, { hosts: "cursor", mcp: true });
  f.put(".cursor/mcp.json", '{"mcpServers":{"foreign":{"command":"user"}}}\n');
  const result = installer.applyPlan(plan, { confirm: true, planHash: plan.planHash });
  assert.equal(result.ok, false); assert.equal(result.reason, "plan-changed");
  assert.equal(fs.existsSync(path.join(f.root, MANIFEST_NAME)), false);
  assert.equal(getJsoncValue(f.read(".cursor/mcp.json"), ["mcpServers", OWNER]), undefined);
});

test("host switch and clean remove only owned native nodes and preserve foreign JSONC/TOML", t => {
  const f = fixture(t);
  f.put(".cursor/mcp.json", '{\r\n// user comment\r\n"mcpServers":{"foreign":{"command":"custom"}},"settings":{"user":true}\r\n}\r\n');
  const toml = '# user TOML\nmodel = "user-model"\n[mcp_servers.foreign]\ncommand = "custom"\n'; f.put(".codex/config.toml", toml);
  f.install({ hosts: "cursor,codex", mcp: true });
  f.install({ hosts: "codex", mcp: true });
  const json = f.read(".cursor/mcp.json"); assert.ok(json.includes("// user comment")); assert.equal(getJsoncValue(json, ["mcpServers", OWNER]), undefined);
  assert.equal(getJsoncValue(json, ["mcpServers", "foreign", "command"]), "custom");
  const clean = installer.buildCleanPlan(f.root);
  assert.equal(installer.applyCleanPlan(clean, { confirm: true, planHash: clean.planHash }).ok, true);
  assert.equal(f.read(".codex/config.toml"), toml);
});

test("modified native nodes and foreign same-name services are never overwritten by force", t => {
  const f = fixture(t); f.install({ hosts: "cursor", mcp: true });
  const altered = f.read(".cursor/mcp.json").replace('"command":', '/* user node comment */"command":'); f.put(".cursor/mcp.json", altered);
  const update = installer.buildPlan(f.root, { hosts: "cursor", mcp: true });
  installer.applyPlan(update, { confirm: true, planHash: update.planHash, force: true });
  assert.equal(f.read(".cursor/mcp.json"), altered);
  const clean = installer.buildCleanPlan(f.root); installer.applyCleanPlan(clean, { confirm: true, planHash: clean.planHash });
  assert.equal(f.read(".cursor/mcp.json"), altered); assert.ok(readManifest(f.root).managedMcp.records[".cursor/mcp.json"]);
  const foreign = fixture(t); foreign.put(".cursor/mcp.json", '{"mcpServers":{"wl-skills-bd":{"command":"user"}}}');
  const plan = installer.buildPlan(foreign.root, { hosts: "cursor", mcp: true });
  assert.equal(installer.applyPlan(plan, { confirm: true, planHash: plan.planHash, force: true }).ok, false);
  assert.equal(getJsoncValue(foreign.read(".cursor/mcp.json"), ["mcpServers", OWNER, "command"]), "user");
});

test("legacy node hashes transfer once, including old semantic serialization, then disable cleanly", t => {
  const f = fixture(t), server = { command: "npx", args: ["--yes", "@agile-team/wl-skills-bd@0.42.1", "mcp"] };
  const content = JSON.stringify({ mcpServers: { foreign: { command: "user" }, [OWNER]: server } }, null, 2) + "\n";
  f.put(".cursor/mcp.json", content);
  writeManifest(f.root, { schemaVersion: 1, package: pkg.name, version: pkg.version, integration: { integration: "compact", hosts: ["cursor"] }, mcp: true,
    files: { ".cursor/mcp.json": { kind: "mcp", container: "mcpServers", installedHash: hashJson(server), installedTextHash: hash(getJsoncNodeText(content, ["mcpServers", OWNER])), createdFile: false } } });
  f.install({ hosts: "cursor", mcp: true });
  assert.equal(readManifest(f.root).files[".cursor/mcp.json"], undefined);
  assert.ok(readManifest(f.root).managedMcp.records[".cursor/mcp.json"]);
  f.install({ hosts: "cursor", mcp: false });
  assert.equal(getJsoncValue(f.read(".cursor/mcp.json"), ["mcpServers", OWNER]), undefined);
  assert.equal(getJsoncValue(f.read(".cursor/mcp.json"), ["mcpServers", "foreign", "command"]), "user");
});

test("manifest failure rolls back native config writes and previously present user bytes", t => {
  const f = fixture(t), original = '{"mcpServers":{"foreign":{"command":"user"}}}\n'; f.put(".cursor/mcp.json", original);
  const plan = installer.buildPlan(f.root, { hosts: "cursor", mcp: true });
  const rename = fs.renameSync;
  fs.renameSync = (source, target) => { if (target === path.join(f.root, MANIFEST_NAME)) throw new Error("manifest injected failure"); return rename(source, target); };
  try {
    const result = installer.applyPlan(plan, { confirm: true, planHash: plan.planHash });
    assert.equal(result.ok, false); assert.equal(result.rolledBack, true);
    assert.ok(result.attempted.every(item => !Object.hasOwn(item, "content")));
  } finally { fs.renameSync = rename; }
  assert.equal(f.read(".cursor/mcp.json"), original); assert.equal(fs.existsSync(path.join(f.root, MANIFEST_NAME)), false);
});
