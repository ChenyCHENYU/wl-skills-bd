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
  const invalid = planner.recordContextPlan(broken.root, { module: "order", runId: "context-exception" });
  assert.equal(invalid.reason, "linked-catalog-invalid");
  assert.equal(invalid.receipt.validationStatus, "failed");
  const exception = planner.recordContextPlan(broken.root, { module: "order", runId: "context-exception",
    get maxFiles() { throw new TypeError("unexpected options read failure"); } });
  assert.equal(exception.reason, "context-planner-error");
  assert.equal(exception.receipt.errorCode, "TypeError");
  assert.equal(broken.status("context-exception").executionStatus, "failed");
  assert.equal(broken.status("context-exception").records.filter(item => item.kind === "tool-started").length, broken.status("context-exception").records.filter(item => item.kind === "tool-finished").length);
});

test("business context CLI and MCP point to original symbols, leave semantics unverified and reject stale catalogs", t => {
  const f = fixture(t);
  const task = "抽取业务文档";
  f.write("src/order/Demo.java", [
    "package order;", "// class Ghost {}", "public class Demo {", " public void commit() {", '   String s = "class FalseHit {}";', " }", "}",
  ].join("\n"));
  f.write("src/order/OrderMapper.xml", [
    '<mapper namespace="demo">', ' <!-- <select id="ignored"/> -->', ' <select', '   id="getRecord">SELECT 1</select>', "</mapper>",
  ].join("\n"));
  f.refresh("order");
  const runId = "business-doc";
  const selected = runtime.task(f.root, task, { runId });
  assert(selected.decision.requiredChecks.includes("business-document-sources"));
  const output = spawnSync(process.execPath, [path.join(packageRoot, "bin/wl-skills-bd.js"), "context", "plan",
    "--target", f.root, "--module", "order", "--task", task, "--run-id", runId, "--json"], { cwd: f.root, encoding: "utf8" });
  assert.equal(output.status, 0, output.stderr);
  const result = JSON.parse(output.stdout);
  const sources = result.businessSources;
  assert.equal(result.validationStatus, "partial");
  assert.equal(sources.semanticReview, "unverified");
  assert.deepEqual(sources.anchors.map(row => [row.name, row.line]).sort(), [["Demo", 3], ["commit", 4], ["getRecord", 3]]);
  assert(f.status(runId).pendingChecks.includes("business-document-review"));
  assert(!f.status(runId).pendingChecks.includes("business-document-sources"));
  const frame = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "wls_be_context", arguments: { module: "order", task, runId } } };
  const child = spawnSync(process.execPath, [path.join(packageRoot, "mcp/server.js")], { cwd: f.root, env: { ...process.env, WL_PROJECT_ROOT: f.root }, input: JSON.stringify(frame) + "\n", encoding: "utf8", timeout: 15000 });
  const response = JSON.parse(child.stdout.trim());
  assert.notEqual(response.result.isError, true, child.stdout);
  assert.match(response.result.content[0].text, /Demo.java:4/);
  const limited = planner.buildContextPlan(f.root, { module: "order", task, maxFiles: 3 });
  assert.notEqual(limited.businessSources.status, "located");
  assert.equal(planner.buildContextPlan(f.root, { module: "order", task: "暂时不要抽取业务文档" }).businessSources, undefined);
  f.write("src/order/Demo.java", "package order; class Renamed {}");
  assert.equal(f.status(runId).stale, true);
  assert.equal(planner.buildContextPlan(f.root, { module: "order", task }).ok, false);
});

test("business requests use the local module and expose the next read-only command", t => {
  const f = fixture(t);
  for (const input of ["帮我读懂 order 模块在干什么", "后端业务沉淀", "提取业务文档", "根据现有代码整理订单模块的业务逻辑", "根据现有代码梳理订单业务流程"]) {
    const route = runtime.task(f.root, input, { persist: false });
    assert.equal(route.taskId, "extract-business-doc", input);
    assert.equal(route.decision.status, "matched");
    assert.equal(route.mode, "readonly");
    assert.match(route.notice.reason, /wls_be_context.*order/);
    assert.equal(route.decision.action.businessWritesAuthorized, false);
    assert.equal(planner.buildContextPlan(f.root, { task: input, module: "order" }).businessSources.status, "located");
  }
  for (const input of ["前端页面的业务文档", "上次提取业务文档，本次新增接口", "暂时不要提取业务文档", "重构订单模块的业务逻辑"]) {
    assert.notEqual(runtime.task(f.root, input, { persist: false }).taskId, "extract-business-doc", input);
  }
  assert.equal(runtime.task(f.root, "只解释如何抽取业务文档", { persist: false }).decision.action.checksAllowed, false);
  assert.equal(runtime.task(f.root, "抽取业务文档，不要执行检查", { persist: false }).decision.action.checksAllowed, false);
  const runId = "module-aware-documentation";
  const plan = runtime.task(f.root, "提取业务文档", { runId });
  assert.equal(plan.decision.action.mode, "inspect");
  const sources = planner.recordContextPlan(f.root, { module: "order", runId });
  assert.equal(sources.businessSources.status, "located");
  assert.equal(sources.validationStatus, "partial");
  assert.deepEqual(f.status(runId).pendingChecks, ["business-document-review"]);
});

test("business sources are bound to the requested module and do not select the first module", t => {
  const f = fixture(t, true);
  f.refresh("upstream");
  const input = "抽取业务文档";
  const route = runtime.task(f.root, input, { persist: false });
  assert.equal(route.decision.status, "needs-context");
  assert.equal(route.ready, false);
  assert.match(route.notice.reason, /order.*upstream/);
  const runId = "single-business-module";
  const plan = runtime.task(f.root, input, { targets: ["src/order/Demo.java"], runId });
  assert.equal(plan.decision.status, "matched");
  assert.equal(plan.decision.contextModule, "order");
  const wrong = planner.recordContextPlan(f.root, { module: "upstream", task: input, runId });
  assert.equal(wrong.reason, "context-module-mismatch");
  assert.equal(wrong.receipt.validationStatus, "failed");
  assert.equal(wrong.receipt.checkedFiles.some(item => item.path.includes("upstream")), false);
  assert.ok(f.status(runId).pendingChecks.includes("business-document-sources"));
  const right = planner.recordContextPlan(f.root, { module: "order", runId });
  assert.equal(right.businessSources.status, "located");
  assert.equal(f.status(runId).validationStatus, "partial");
  assert.deepEqual(f.status(runId).pendingChecks, ["business-document-review"]);
  assert.equal(runtime.task(f.root, "提取 upstream 模块业务文档", { persist: false }).decision.contextModule, "upstream");
});

test("context rejects edited catalog evidence and detects a changed linked contract", t => {
  const f = fixture(t, true);
  f.refresh("upstream");
  const rel = catalog.moduleCatalogRel("order");
  const target = catalog.readModuleCatalog(f.root, "order");
  target.sourceEvidence = target.sourceEvidence.filter(item => !item.rel.endsWith(".java"));
  f.write(rel, target);
  assert.equal(catalog.checkModuleFreshness(f.root, "order").ok, false);
  const report = planner.recordContextPlan(f.root, { module: "order", task: "抽取业务文档", runId: "edited" });
  assert.equal(report.receipt.validationStatus, "failed");
  assert.equal(report.businessSources, undefined);
  f.refresh("order");
  assert.equal(catalog.checkModuleFreshness(f.root, "order").ok, true);
  f.write("contracts/upstream/upstream.json", { changed: true });
  const stale = planner.recordContextPlan(f.root, { module: "order", keywords: ["upstream"], runId: "changed-contract" });
  assert.equal(stale.receipt.validationStatus, "failed");
  assert.equal(stale.reason, "linked-contract-stale");
  assert.equal(stale.refreshCommand, "wl-skills-bd catalog plan --module upstream");
  assert.equal(stale.receipt.checkedFiles.some(item => item.path.startsWith("src/upstream/")), false);
  assert.equal(planner.buildContextPlan(f.root, { module: "order", maxHops: 0 }).ok, true);
  const contract = { module: "order", contractId: "order-record" };
  assert.equal(catalog.preflightContract(f.root, contract).ok, true, "unrelated contracts do not block generation");
  const dependent = catalog.preflightContract(f.root, { ...contract, relations: [{ detailContractId: "upstream-record" }] });
  assert.equal(dependent.ok, false);
  assert.equal(dependent.errors[0].path, "contracts/upstream/upstream.json");
});

test("bounded business locations include other files even when a single class fills the budget", t => {
  const f = fixture(t);
  const methods = Array.from({ length: 30 }, (_, i) => " public void submit" + i + "() {}").join("\n");
  f.write("src/order/Demo.java", "class Demo {\n" + methods + "\n}");
  f.write("src/order/orders.xml", '<mapper namespace="Order">\n<select id="getOrders">SELECT 1</select>\n</mapper>');
  f.write("src/order/pom.xml", "<project><select id='notMapper'/></project>");
  f.refresh("order");
  const output = planner.buildContextPlan(f.root, { module: "order", task: "抽取业务文档" }).businessSources;
  assert.equal(output.anchors.length, 24);
  assert.equal(output.status, "partial");
  assert.equal(output.omitted, 8);
  assert(output.anchors.some(item => item.file === "src/order/orders.xml" && item.name === "getOrders" && item.line === 2));
  assert(!output.anchors.some(item => item.name === "notMapper"));
});

test("small MCP replies preserve real symbol locations and distinguish the boundary from business review", t => {
  const f = fixture(t);
  const runId = "compact-context";
  const task = "提取 order 模块业务文档";
  runtime.task(f.root, task, { runId });
  const frame = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "wls_be_context", arguments: {
    module: "order", runId, response: { maxBytes: 4096, maxItems: 1 },
  } } };
  const child = spawnSync(process.execPath, [path.join(packageRoot, "mcp/server.js")], { cwd: f.root, env: { ...process.env, WL_PROJECT_ROOT: f.root }, input: JSON.stringify(frame) + "\n", encoding: "utf8", timeout: 15000 });
  const response = JSON.parse(child.stdout.trim()).result;
  assert.notEqual(response.isError, true, child.stdout);
  const body = response.structuredContent;
  assert.equal(body.validationStatus, "partial");
  assert.equal(body.boundaryStatus, "passed");
  assert.equal(body.businessSources.semanticReview, "unverified");
  assert.deepEqual(body.businessSources.anchors[0], { file: "src/order/Demo.java", line: 2, kind: "class", name: "Demo" });
  assert.ok(body.response.returnedBytes <= 4096 && body.response.nextCursor);
  assert.match(response.content[0].text, /边界验证=passed/);
  assert.doesNotMatch(response.content[0].text, /边界验证=partial/);
});

test("a named module absent from a single-module project is not silently redirected", t => {
  const f = fixture(t);
  const route = runtime.task(f.root, "提取 billing 模块业务文档", { persist: false });
  assert.equal(route.decision.status, "needs-context");
  assert.equal(route.ready, false);
  assert.equal(route.decision.contextModule, undefined);
  const mixed = runtime.task(f.root, "整理业务文档并修改接口", { persist: false });
  assert.equal(mixed.decision.status, "ambiguous");
  assert.equal(mixed.ready, false);
  f.write(catalog.DEFAULT_CONFIG_REL, "null");
  const invalid = runtime.task(f.root, "整理业务文档", { persist: false });
  assert.equal(invalid.decision.status, "needs-context");
  assert.equal(invalid.ready, false);
  assert.match(invalid.notice.reason, /JSON 对象/);
});
