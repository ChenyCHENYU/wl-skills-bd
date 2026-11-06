"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { buildSourceIndex, clearSourceIndexMemoryCache } = require("../lib/source-index");
const { loadSourceDocuments } = require("../lib/source-documents");
const { runBeRules } = require("../lib/be-rules");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-document-roles-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, value) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), JSON.stringify(value)); }
  write("contracts/db/order.json", { entity: { table: "orders" }, fields: [{ column: "id" }] });
  write("contracts/db/ledger.json", { fields: [{ table: "orders", column: "id" }], counts: { tables: 1 } });
  write("contracts/db/history.json", { entity: { table: "old_orders" }, fields: [{ column: "old_id" }] });
  write("contracts/db/oms.json", { entity: { table: "source_table" }, omsFields: [["id", "BIGINT"]], transport: "project-owned" });
  const documents = [
    { path: "contracts/db/ledger.json", kind: "ledger", status: "current", owner: "project", sourceRef: "field-decisions" },
    { path: "contracts/db/history.json", kind: "snapshot", status: "superseded", owner: "project", sourceRef: "history", currentRef: "contracts/db/order.json" },
    { path: "contracts/db/oms.json", kind: "integration-contract", status: "current", owner: "project", sourceRef: "external-contract" },
  ];
  function policy() { write(".wl-skills-bd/source-documents.json", { schemaVersion: 1, documents }); }
  return { root, write, documents, policy };
}

test("显式类型区分台账、历史快照和OMS协议，当前单表事实不混合", t => {
  const f = fixture(t);
  assert.ok(buildSourceIndex(f.root, { cache: false }).diagnostics.length);
  f.policy();
  let result = buildSourceIndex(f.root);
  assert.equal(result.diagnostics.length, 0);
  assert.deepEqual(result.contracts.map(item => item.table), ["orders"]);
  assert.equal(result.documents.length, 3);
  const scan = runBeRules(f.root, { rules: ["B31"], workspace: false });
  assert.ok(scan.execution.checkedFiles.includes("contracts/db/order.json"));
  assert.ok(scan.execution.checkedFiles.includes("contracts/db/ledger.json"));
  clearSourceIndexMemoryCache();
  result = buildSourceIndex(f.root);
  assert.equal(result.cache.level, "persistent");
  assert.equal(result.documents.length, 3);
});

test("类型政策漂移使缓存失效，不能把真实单表实体藏成元数据", t => {
  const f = fixture(t); f.policy(); buildSourceIndex(f.root);
  f.documents.push({ path: "contracts/db/order.json", kind: "ledger", status: "current", owner: "project", sourceRef: "wrong" });
  f.policy();
  const result = buildSourceIndex(f.root);
  assert.equal(result.cache.hit, false);
  assert.ok(result.diagnostics.some(item => /单表实体契约/.test(item.message)));
});

test("未知、损坏、无来源或越界声明继续阻断，历史引用不能循环", t => {
  const f = fixture(t); f.policy();
  f.write("contracts/db/broken.json", { entity: { table: "broken" }, fields: [] });
  assert.ok(buildSourceIndex(f.root).diagnostics.some(item => item.file.endsWith("broken.json")));
  f.documents[0].path = "../outside.json"; f.policy();
  assert.ok(loadSourceDocuments(f.root).diagnostics.length);
  f.documents[0].path = "contracts/db/ledger.json";
  f.documents[1].currentRef = "contracts/db/history.json"; f.policy();
  assert.ok(loadSourceDocuments(f.root).diagnostics.length);
  f.documents[1].currentRef = "contracts/db/order.json";
  delete f.documents[0].owner; f.policy();
  assert.ok(loadSourceDocuments(f.root).diagnostics.length);
});

test("多模块审查使用同一项目的显式类型注册，不跨模块猜事实源", t => {
  const f = fixture(t);
  f.write("module-one/protocols/current.json", { entity: { table: "module_one" }, fields: [{ column: "id" }] });
  f.write("module-one/protocols/ledger.json", { counts: { fields: 1 } });
  f.documents.push({ path: "module-one/protocols/ledger.json", kind: "ledger", status: "current", owner: "project", sourceRef: "approved" });
  f.policy();
  const result = buildSourceIndex(path.join(f.root, "module-one"), { sourcePolicyRoot: f.root, contractRoots: ["protocols"], cache: false });
  assert.equal(result.diagnostics.length, 0);
  assert.deepEqual(result.contracts.map(item => item.table), ["module_one"]);
  assert.equal(result.documents[0].path, "protocols/ledger.json");
});
