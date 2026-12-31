"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadCatalogConfig } = require("../lib/project-catalog");
const { parseSnapshot } = require("../lib/db-drift");

test("表或列的大小写重复和残缺输入不可作为发布证据", () => {
  const row = { table: "order", columns: ["id"] };
  for (const rows of [[null], [row, { ...row, table: "ORDER" }], [{ ...row, columns: ["id", { name: "ID" }] }], [{ ...row, columns: [null] }]]) {
    const result = parseSnapshot({ tables: rows });
    assert.equal(result.ok, false);
    assert.match(result.errors[0], /tables/);
  }
  assert.equal(parseSnapshot([row]).ok, true);
});

test("目录配置列表中的非法值报告到字段而不抛排序异常", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-read-config-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = { schemaVersion: 1, docsRoot: 12, project: { id: "ab1", name: "A" },
    modules: { test: { owners: ["A", null], contractRoots: ["root", 12], displayName: "测试" } }, commit: { types: ["fix", false] } };
  fs.writeFileSync(path.join(root, "catalog.json"), JSON.stringify(config));
  const result = loadCatalogConfig(root, "catalog.json");
  assert.equal(result.ok, false);
  for (const key of ["$.modules.test.owners", "$.modules.test.contractRoots", "$.docsRoot", "$.commit.types"]) {
    assert.ok(result.errors.some(value => value.path === key), key);
  }
});
