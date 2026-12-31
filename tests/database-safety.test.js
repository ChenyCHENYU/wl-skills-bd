"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { applyPlan, buildPlan, renderMigration } = require("../lib/codegen");
const { validateContract } = require("../lib/contract");

const ROOT = path.resolve(__dirname, "..");
const exampleFile = path.join(ROOT, "files", ".github", "templates", "examples", "feature-category.contract.json");
const example = JSON.parse(fs.readFileSync(exampleFile, "utf8"));

function validate(raw) {
  return validateContract(raw, { projectRoot: ROOT });
}

const unknownIndex = structuredClone(example);
unknownIndex.indexes = [{ name: "IDX_UNKNOWN", columns: ["COMPANY_ID", "MISSING_COLUMN"] }];
assert.strictEqual(validate(unknownIndex).ok, false, "索引不得引用不存在列");

const unsafeSoftDeleteUnique = structuredClone(example);
unsafeSoftDeleteUnique.indexes = [{ name: "UK_CATEGORY", columns: ["COMPANY_ID", "DELETE_FLAG", "CATEGORY_CODE"], unique: true }];
assert.strictEqual(validate(unsafeSoftDeleteUnique).ok, false, "唯一索引不得使用会在重复删除时冲突的 DELETE_FLAG");

const unsafeVerification = structuredClone(example);
unsafeVerification.migration.verificationSql = ["SELECT * FROM MDM_FEATURE_CATEGORY FOR UPDATE"];
assert.strictEqual(validate(unsafeVerification).ok, false, "验证 SQL 禁止加锁");

const wrongCluster = structuredClone(example);
wrongCluster.dbCluster = "cx";
assert.strictEqual(validate(wrongCluster).ok, false, "根包和团队数据库集群映射必须一致");

const alterFile = path.join(ROOT, "files", ".github", "templates", "examples", "sale-order-master-alter.contract.json");
const alter = JSON.parse(fs.readFileSync(alterFile, "utf8"));
const notNullAdd = structuredClone(alter);
notNullAdd.alter.operations[0].field.requiredOnCreate = true;
assert.strictEqual(validate(notNullAdd).ok, false, "expand 新增列必须先允许 NULL");

const forbiddenIsAdd = structuredClone(alter);
forbiddenIsAdd.alter.operations[0].field.name = "isEnabled";
forbiddenIsAdd.alter.operations[0].field.column = "IS_ENABLED";
const forbiddenIsAddResult = validate(forbiddenIsAdd);
assert.strictEqual(forbiddenIsAddResult.ok, false, "ALTER 新增字段禁止 is_/isXxx 命名");
assert.ok(forbiddenIsAddResult.errors.some((error) => /禁止 is_ 前缀/.test(error.message)));
assert.ok(forbiddenIsAddResult.errors.some((error) => /禁止 isXxx/.test(error.message)));

const mixedDrop = structuredClone(alter);
mixedDrop.alter.operations.push({ type: "drop", column: "LEGACY_FIELD" });
assert.strictEqual(validate(mixedDrop).ok, false, "expand 禁止混入 drop");

const contractWithoutApproval = structuredClone(alter);
contractWithoutApproval.alter.phase = "contract";
contractWithoutApproval.alter.operations = [{ type: "drop", column: "LEGACY_FIELD" }];
delete contractWithoutApproval.alter.approvalRef;
assert.strictEqual(validate(contractWithoutApproval).ok, false, "contract 删除列必须提供审批单");

const mysql = structuredClone(example);
mysql.database = "mysql";
mysql.entity.table = "mdm_feature_category_my";
for (const field of mysql.fields) field.column = field.column.toLowerCase();
mysql.fields[0].dbType = "VARCHAR(64)";
mysql.fields[1].dbType = "VARCHAR(200)";
mysql.fields[2].dbType = "INT";
mysql.indexes = [{ name: "uk_category_code", columns: ["company_id", "category_code"], unique: true }];
const mysqlLoaded = validate(mysql);
assert.strictEqual(mysqlLoaded.ok, true, JSON.stringify(mysqlLoaded.errors));
const mysqlSql = renderMigration(mysqlLoaded.contract);
assert.match(mysqlSql, /UNIQUE KEY uk_category_code \(company_id, category_code\) USING BTREE/);
assert.doesNotMatch(mysqlSql, /ENGINE=InnoDB/i, "OceanBase/MySQL 兼容 DDL 不应硬编码 InnoDB");
const mixedCaseMysql = structuredClone(mysql);
mixedCaseMysql.fields[0].column = "CATEGORY_CODE";
assert.strictEqual(validate(mixedCaseMysql).ok, false, "MySQL 物理列必须统一 lower_snake_case");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-db-safety-"));
try {
  const contractFile = path.join(tempRoot, "contract.json");
  fs.writeFileSync(contractFile, `${JSON.stringify(example, null, 2)}\n`, "utf8");
  const first = buildPlan(contractFile, { projectRoot: tempRoot });
  assert.strictEqual(first.ok, true, JSON.stringify(first.errors));
  assert.strictEqual(applyPlan(first, { confirm: true, planHash: first.planHash }).ok, true);
  assert.ok(first.actions.some((item) => item.rel.endsWith("-ddl-preview.md")), "必须生成 DDL 评审报告");

  const migration = first.actions.find((item) => item.rel.endsWith(".sql"));
  fs.appendFileSync(migration.destination, "-- forbidden rewrite\n", "utf8");
  const immutable = buildPlan(contractFile, { projectRoot: tempRoot });
  const migrationConflict = immutable.actions.find((item) => item.rel === migration.rel);
  assert.strictEqual(migrationConflict.action, "conflict");
  assert.match(migrationConflict.reason, /migration.*不可改写/i);
  const forcedMigration = applyPlan(immutable, { confirm: true, force: true, planHash: immutable.planHash });
  assert.strictEqual(forcedMigration.ok, false, "--force 不能覆盖已经存在的 Flyway 迁移");
  assert.strictEqual(forcedMigration.reason, "conflict");
  assert.match(fs.readFileSync(migration.destination, "utf8"), /forbidden rewrite/, "冲突时必须保留原迁移文件");

  fs.writeFileSync(migration.destination, migration.content, "utf8");
  const duplicate = path.join(tempRoot, example.output?.migration || "src/main/resources/db/migration", `V${example.migration.version}__other.sql`);
  fs.writeFileSync(duplicate, "-- duplicate version\n", "utf8");
  const duplicatePlan = buildPlan(contractFile, { projectRoot: tempRoot });
  assert.strictEqual(duplicatePlan.ok, false);
  assert.match(duplicatePlan.errors[0].message, /Flyway 版本/);
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

console.log("✅ database safety：索引、只读验证、Expand/Contract、MySQL UNIQUE、Flyway 不可变门通过");
