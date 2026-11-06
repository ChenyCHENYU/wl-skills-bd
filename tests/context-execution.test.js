"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const catalog = require("../lib/project-catalog");
const planner = require("../lib/context-planner");
const runtime = require("../lib/task-runtime");
const packageRoot = path.resolve(__dirname, "..");
const baseContract = JSON.parse(fs.readFileSync(path.join(packageRoot, "files/.github/templates/examples/feature-category.contract.json"), "utf8"));

function fixture(t, linked = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-context-execution-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, value) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), typeof value === "string" ? value : JSON.stringify(value));
  };
  write("package.json", { name: "fixture", version: "1.0.0", devDependencies: { "@agile-team/wl-skills-bd": require("../package.json").version } });
  write("pom.xml", "<project><modelVersion>4.0.0</modelVersion><groupId>test</groupId><artifactId>sample</artifactId><version>1.0.0</version></project>");
  fs.mkdirSync(path.join(root, "node_modules/@agile-team"), { recursive: true });
  fs.symlinkSync(packageRoot, path.join(root, "node_modules/@agile-team/wl-skills-bd"), "dir");
  const modules = linked ? ["order", "upstream"] : ["order"];
  const config = { schemaVersion: 1, project: { id: "sample", name: "Fixture" }, docsRoot: "docs/backend",
    commit: { types: ["feat", "fix"], requireDetailSeparator: true, maxHeaderLength: 100 }, modules: {} };
  for (const [index, name] of modules.entries()) {
    config.modules[name] = { displayName: name, sourceRoots: [`src/${name}`], contractRoots: [`contracts/${name}`],
      upstream: name === "order" && linked ? ["upstream"] : [], downstream: [], owners: ["fixture"] };
    const contract = JSON.parse(JSON.stringify(baseContract));
    contract.contractId = `${name}-record`; contract.module = name; contract.rootPackage = "com.example.business";
    contract.entity.name = `${name[0].toUpperCase()}${name.slice(1)}Record`; contract.entity.table = `${name.toUpperCase()}_RECORD`;
    contract.entity.description = `${name} record`; contract.api.requestPath = `${name}Record`; contract.api.externalBasePath = `/${name}/${name}Record`;
    contract.api.permissionPrefix = `${name}_record`;
    contract.api.permissions = Object.fromEntries(Object.keys(contract.api.permissions).map(key => [key, `${name}_record_${key}`]));
    contract.migration.version = `20261102_12000${index}`; contract.migration.verificationSql = [`SELECT COUNT(1) FROM ${contract.entity.table}`];
    write(`contracts/${name}/${name}.json`, contract); write(`src/${name}/Demo.java`, `package ${name};\nclass Demo {}\n`);
  }
  write(catalog.DEFAULT_CONFIG_REL, config);
  const refresh = name => {
    const plan = catalog.buildCatalogPlan(root, { module: name });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const result = catalog.applyCatalogPlan(plan, { confirm: true, planHash: plan.planHash });
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  refresh("order");
  const task = runId => runtime.task(root, "为订单模块建立项目上下文", { type: "project-context", runId, targets: ["src/order/Demo.java"] });
  const status = runId => runtime.status(root, { runId });
  return { root, write, refresh, task, status };
}

test("pure context planning stays read-only; recorded CLI closes the required boundary check", t => {
  const f = fixture(t);
  const pure = planner.buildContextPlan(f.root, { module: "order" });
  assert.equal(pure.ok, true);
  assert.equal(fs.existsSync(path.join(f.root, ".wl-skills/state/bd/runs")), false);
  const selected = f.task("context-cli");
  assert.ok(selected.decision.requiredChecks.includes("catalog-context-boundary"));
  const output = spawnSync(process.execPath, [path.join(packageRoot, "bin/wl-skills-bd.js"), "context", "plan", "--target", f.root, "--module", "order", "--run-id", "context-cli", "--json"], { cwd: f.root, encoding: "utf8" });
  assert.equal(output.status, 0, output.stderr);
  const result = JSON.parse(output.stdout);
  assert.equal(result.runId, "context-cli");
  assert.equal(result.receipt.checks.find(item => item.id === "catalog-context-boundary").status, "passed");
  const state = f.status("context-cli");
  assert.equal(state.pendingChecks.includes("catalog-context-boundary"), false);
  assert.equal(state.tools.length, 1);
  const read = state.tools[0].checkedFiles.map(item => item.path);
  for (const rel of [catalog.DEFAULT_CONFIG_REL, catalog.moduleCatalogRel("order"), "src/order/Demo.java", "contracts/order/order.json"]) assert.ok(read.includes(rel), rel);
  f.write("src/order/Demo.java", "package order; class Demo { int changed; }");
  assert.equal(f.status("context-cli").stale, true, "source used for freshness must bind the recorded result");
});

test("actual stdio context MCP closes the same check and keeps business sources read-only", t => {
  const f = fixture(t); f.task("context-mcp");
  const before = fs.readFileSync(path.join(f.root, "src/order/Demo.java"), "utf8");
  const frame = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "wls_be_context", arguments: { module: "order", runId: "context-mcp" } } };
  const child = spawnSync(process.execPath, [path.join(packageRoot, "mcp/server.js")], { cwd: f.root, env: { ...process.env, WL_PROJECT_ROOT: f.root }, input: JSON.stringify(frame) + "\n", encoding: "utf8", timeout: 15000 });
  assert.equal(child.status, 0, child.stderr);
  const response = JSON.parse(child.stdout.trim());
  assert.notEqual(response.result.isError, true, child.stdout);
  assert.match(response.result.content[0].text, /context-mcp/);
  assert.equal(f.status("context-mcp").pendingChecks.includes("catalog-context-boundary"), false);
  assert.equal(f.status("context-mcp").tools.length, 1);
  assert.equal(fs.readFileSync(path.join(f.root, "src/order/Demo.java"), "utf8"), before);
});

test("a missing linked snapshot is unverified and never falls back to scanning linked source", t => {
  const f = fixture(t, true); f.task("context-missing");
  const partial = planner.recordContextPlan(f.root, { module: "order", runId: "context-missing", task: "upstream" });
  assert.equal(partial.ok, true);
  assert.equal(partial.validationStatus, "partial");
  assert.equal(partial.receipt.checks[0].status, "unverified");
  assert.ok(f.status("context-missing").pendingChecks.includes("catalog-context-boundary"));
  assert.ok(partial.receipt.checkedFiles.every(item => !item.path.startsWith("src/upstream/")));
  f.refresh("upstream");
  const complete = planner.recordContextPlan(f.root, { module: "order", runId: "context-missing", task: "upstream" });
  assert.equal(complete.receipt.checks[0].status, "passed");
  assert.ok(complete.receipt.checkedFiles.some(item => item.path === catalog.moduleCatalogRel("upstream")));
  assert.ok(complete.receipt.checkedFiles.every(item => !item.path.startsWith("src/upstream/")));
});

test("stale catalogs and unexpected planner exceptions both leave terminal failed records", t => {
  const stale = fixture(t); stale.task("context-stale");
  stale.write("src/order/Demo.java", "package order; class Demo { int change; }");
  const failed = planner.recordContextPlan(stale.root, { module: "order", runId: "context-stale" });
  assert.equal(failed.reason, "catalog-stale");
  assert.equal(failed.receipt.validationStatus, "failed");
  assert.equal(stale.status("context-stale").executionStatus, "failed");
  const broken = fixture(t, true); broken.task("context-exception");
  broken.write(catalog.moduleCatalogRel("upstream"), { kind: "wl-backend-module-catalog" });
  const exception = planner.recordContextPlan(broken.root, { module: "order", runId: "context-exception" });
  assert.equal(exception.reason, "context-planner-error");
  assert.equal(exception.receipt.errorCode, "TypeError");
  assert.equal(broken.status("context-exception").executionStatus, "failed");
  assert.equal(broken.status("context-exception").records.filter(item => item.kind === "tool-started").length, broken.status("context-exception").records.filter(item => item.kind === "tool-finished").length);
});
