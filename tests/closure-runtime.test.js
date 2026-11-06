"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const runtime = require("../lib/task-runtime");
const { handleValidate } = require("../mcp/tools/beRulesTools");
const { handleConfig, handleReview } = require("../mcp/tools/lifecycleTools");
const { formatReport } = require("../lib/reporters");
const sourcePackage = path.resolve(__dirname, "..");
function fixture(t, git = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-runtime-closure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, value) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), typeof value === "string" ? value : JSON.stringify(value)); }
  function command(args, bin = path.join(sourcePackage, "bin/wl-skills-bd.js")) {
    return spawnSync(process.execPath, [bin, ...args, "--target", root, "--json"], { cwd: root, encoding: "utf8", timeout: 30000, env: { ...process.env, NODE_PATH: path.join(sourcePackage, "node_modules") } });
  }
  write("package.json", { name: "fixture", private: true, dependencies: { "@agile-team/wl-skills-bd": require("../package.json").version } });
  write("pom.xml", "<project><modelVersion>4.0.0</modelVersion><groupId>fixture</groupId><artifactId>sample</artifactId><version>1.0.0</version></project>");
  write(".gitignore", "node_modules/\n.wl-skills/state/\ntarget/\n");
  write("src/Safe.java", "public class Safe {}\n");
  if (git) for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline"]]) {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr);
  }
  return { root, write, command };
}
function mcpRoot(t, root) {
  const old = process.env.WL_PROJECT_ROOT; process.env.WL_PROJECT_ROOT = root;
  t.after(() => { if (old === undefined) delete process.env.WL_PROJECT_ROOT; else process.env.WL_PROJECT_ROOT = old; });
}
test("无变更基线的review在CLI/MCP均阻断，不能凭静态0错误放行", t => {
  const f = fixture(t, false); mcpRoot(t, f.root);
  const result = f.command(["review", "run", "--rules", "B34"]);
  assert.equal(result.status, 1, result.stderr);
  const review = JSON.parse(result.stdout);
  assert.equal(review.decision, "block"); assert.equal(review.ok, false);
  assert.ok(review.findings.some(item => item.rule === "CHANGE_BASELINE_REQUIRED"));
  assert.equal(review.receipt.executionStatus, "failed");
  const mcp = handleReview({ mode: "run", rules: ["B34"] });
  assert.equal(mcp.isError, true); assert.equal(mcp.structuredContent.decision, "block");
});
test("CLI和MCP共用显式校验入口，status/报告/SARIF不把缺证据写成通过", t => {
  const f = fixture(t); mcpRoot(t, f.root);
  f.write("db/migration/V2.sql", "ALTER TABLE equipment ADD equipment_code VARCHAR(32);");
  const cli = f.command(["validate", "src", "--rules", "B34", "--run-id", "cli-check"]);
  assert.equal(cli.status, 1, cli.stderr);
  const result = JSON.parse(cli.stdout);
  assert.equal(result.status, "failed");
  assert.equal(result.issues.length, result.stats.total);
  const check = result.issues.find(item => item.rule === "CHANGE_ENVIRONMENT_DDL"); assert.ok(check.fingerprint);
  const sarif = JSON.parse(formatReport(result, "sarif")).runs[0];
  assert.equal(sarif.invocations[0].executionSuccessful, false);
  assert.ok(sarif.tool.driver.rules.some(rule => rule.id === check.rule));
  const mcp = handleValidate({ path: "src", rules: ["B34"], runId: "mcp-check", detail: "full" });
  assert.equal(mcp.structuredContent.status, "failed");
  assert.equal(mcp.structuredContent.total, result.stats.total);
});
test("默认工具调用继承当前任务，显式runId仍受尊重", t => {
  const f = fixture(t); mcpRoot(t, f.root);
  runtime.task(f.root, "Redis 缓存缺 TTL", { runId: "selected-task" });
  const cli = f.command(["validate", "src", "--rules", "B13"]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).runId, "selected-task");
  assert.equal(handleValidate({ path: "src", rules: ["B13"] }).structuredContent.runId, "selected-task");
  assert.equal(runtime.status(f.root, { runId: "selected-task" }).stages.toolsExecuted, 2);
  assert.equal(handleValidate({ path: "src", rules: ["B13"], runId: "explicit" }).structuredContent.runId, "explicit");
});
test("配置doctor产生真实检查回执；被归属门拒绝的MCP修复返回明确原因", t => {
  const f = fixture(t); mcpRoot(t, f.root);
  runtime.task(f.root, "检查Nacos配置", { type: "config-op", runId: "config-task" });
  const result = f.command(["config", "doctor"]);
  assert.equal(result.status, 1);
  const doctor = JSON.parse(result.stdout);
  assert.equal(doctor.runId, "config-task");
  assert.ok(doctor.receipt.checks.some(check => check.id === "config-doctor" && check.status === "failed"));
  assert.ok(!runtime.status(f.root, { runId: "config-task" }).pendingChecks.includes("config-doctor"));
  f.write("src/main/resources/bootstrap.yml", "spring:\n  datasource:\n    password: fixture-secret\n");
  const before = fs.readFileSync(path.join(f.root, "src/main/resources/bootstrap.yml"), "utf8");
  const preview = require("../lib/config-fix").buildFixPlan(f.root);
  const apply = handleConfig({ subcommand: "fix", confirmApply: true, planHash: preview.planHash });
  assert.equal(apply.isError, true);
  assert.equal(apply.structuredContent.reason, "configuration-ownership-unverified");
  assert.equal(fs.readFileSync(path.join(f.root, "src/main/resources/bootstrap.yml"), "utf8"), before);
});
test("补齐配置后同任务重新doctor能收口旧失败，不因文件清单改变永久失败", t => {
  const f = fixture(t);
  runtime.task(f.root, "检查Nacos配置", { type: "config-op", runId: "config-recovery" });
  assert.equal(runtime.configDoctor(f.root).ok, false);
  const engine = require("../lib/config-init"), { hashFile } = require("../lib/manifest");
  const build = () => engine.buildInitPlan(f.root, { project: "wl-test", module: "test", port: 9101, datasourceType: "mysql", dbCluster: "pt", customer: "internal" });
  const first = build(); f.write("docs/config-authority.md", "Fixture owner authorizes these generated configurations.");
  const refs = first.actions.map(item => item.rel).filter(require("../lib/change-readiness").configPath);
  const authorizationRef = "docs/config-authority.md";
  f.write(".wl-skills-bd/change-evidence.json", { schemaVersion: 1, inputs: { ...Object.fromEntries(refs.map(rel => [rel, fs.existsSync(path.join(f.root, rel)) ? hashFile(path.join(f.root, rel)) : null])), [authorizationRef]: hashFile(path.join(f.root, authorizationRef)) }, configuration: refs.map(file => ({ file, owner: "fixture-owner", authorizationRef })) });
  const plan = build(); assert.equal(engine.applyInitPlan(plan, { confirm: true, planHash: plan.planHash }).ok, true);
  const result = runtime.configDoctor(f.root);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const state = runtime.status(f.root, { runId: "config-recovery" });
  assert.equal(state.tools.filter(tool => tool.tool === "backend-config-doctor").length, 1);
  assert.equal(state.tools.find(tool => tool.tool === "backend-config-doctor").executionStatus, "completed");
});
test("纯Java精确修复计划不因无关JUnit/DDL证据变化而失效", t => {
  const f = fixture(t);
  f.write("src/Safe.java", "public class Safe { int result = OLD; }\n");
  f.write(".wl-skills-bd/quality-assertions.json", { schemaVersion: 1, assertions: [{ id: "SAFE_CONSTANT", module: "sample", description: "approved constant", evidenceRefs: ["src/Safe.java"], activateAnyOf: ["class Safe"], requireAnyOf: ["NEW"], forbidAnyOf: ["OLD"], severity: "error", message: "use approved constant", owner: "project", sourceRef: "APPROVED-1", safeReplacements: [{ file: "src/Safe.java", before: "OLD", after: "NEW" }] }] });
  const engine = require("../lib/policy-assertions"); const first = engine.buildAssertionFixPlan(f.root);
  f.write(".wl-skills-bd/change-evidence.json", { schemaVersion: 1, inputs: {}, "spring-context": { executionRef: "target/another.json" } });
  const second = engine.buildAssertionFixPlan(f.root);
  assert.equal(second.planHash, first.planHash); assert.equal(second.actions.length, 1);
  assert.equal(engine.applyAssertionFixPlan(first, { confirm: true, planHash: first.planHash }).ok, true);
});
test("同版本检测器实现变化使旧校验回执失效，测试不修改真实包", t => {
  const f = fixture(t);
  const copy = path.join(f.root, "node_modules/@agile-team/wl-skills-bd");
  fs.mkdirSync(copy, { recursive: true });
  for (const name of ["lib", "bin", "mcp", "files", "package.json"]) fs.cpSync(path.join(sourcePackage, name), path.join(copy, name), { recursive: true });
  const bin = path.join(copy, "bin/wl-skills-bd.js");
  const scan = f.command(["validate", "src", "--rules", "B34", "--run-id", "engine-version"], bin);
  assert.equal(scan.status, 0, scan.stderr);
  const before = JSON.parse(f.command(["status", "--run-id", "engine-version"], bin).stdout);
  assert.equal(before.stale, false);
  fs.appendFileSync(path.join(copy, "lib/change-readiness.js"), "\n// Same version detector correction fixture\n");
  const after = JSON.parse(f.command(["status", "--run-id", "engine-version"], bin).stdout);
  assert.equal(after.stale, true);
});
