"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { applyPlan, buildPlan } = require("../lib/codegen");
const { validateContract } = require("../lib/contract");
const { runBeRules } = require("../lib/be-rules");
const { descriptorFromContract } = require("../lib/db-spec");
const example = require("../files/.github/templates/examples/feature-category.contract.json");

function fixture(t) {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bd-data-policy-"));
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const file = path.join(projectRoot, "docs/contracts/db/wl-contract.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { projectRoot, file, write(value) {
    fs.writeFileSync(file, JSON.stringify(value));
    return buildPlan(file, { projectRoot });
  } };
}

function input(database, tenant, deletion) {
  const raw = JSON.parse(JSON.stringify(example));
  raw.dataPolicy = { tenant, deletion };
  raw.migration.verificationSql = raw.migration.verificationSql.slice(0, 1);
  if (database === "mysql") {
    raw.database = database;
    raw.entity.table = raw.entity.table.toLowerCase();
    raw.migration.verificationSql = ["SELECT COUNT(1) FROM " + raw.entity.table];
    for (const field of raw.fields) {
      field.column = field.column.toLowerCase();
      field.dbType = field.javaType === "String" ? "VARCHAR(" + field.maxLength + ")" : "INT";
    }
  }
  return raw;
}

test("未确认不落盘，字段、授权范围和删除口径冲突不接收", t => {
  const ctx = fixture(t);
  const raw = input("oracle", "none", "physical");
  delete raw.dataPolicy;
  const plan = ctx.write(raw);
  assert.ok(plan.openQuestions.some(q => q.id === "Q-DATA-POLICY" && q.blocking));
  assert.equal(applyPlan(plan, { confirm: true, planHash: plan.planHash }).reason, "questions-unreviewed");
  assert.ok(!fs.existsSync(path.join(ctx.projectRoot, "src")));
  const policy = { tenant: "none", deletion: "physical" };
  for (const dataPolicy of [{}, { tenant: "all", deletion: "soft" }, { ...policy, deletion: "auto" }, { ...policy, typo: "x" }]) {
    assert.equal(validateContract({ ...raw, dataPolicy }).ok, false);
  }
  for (const field of ["COMPANY_ID", "DELETE_FLAG"]) {
    assert.equal(validateContract({ ...raw, dataPolicy: policy, indexes: [{ columns: [field] }] }).ok, false);
  }
  assert.equal(validateContract({ ...example, dataPolicy: policy }).ok, false);
  const current = ctx.write({ ...raw, dataPolicy: policy });
  ctx.write({ ...raw, dataPolicy: { ...policy, tenant: "company" } });
  assert.equal(applyPlan(current, { confirm: true, planHash: current.planHash }).reason, "plan-changed");
});

for (const database of ["oracle", "mysql"]) {
  for (const tenant of ["company", "none"]) {
    for (const deletion of ["soft", "physical"]) {
      test([database, tenant, deletion].join(" / "), t => {
        const ctx = fixture(t);
        const raw = input(database, tenant, deletion);
        const plan = ctx.write(raw);
        assert.equal(plan.ok, true, JSON.stringify(plan.errors));
        const output = name => plan.outputs.find(x => x.template === name);
        const entity = output("Entity.java.tmpl").content;
        const sql = output("Migration.sql.tmpl").content;
        const mapper = output("Mapper.xml.tmpl");
        const service = output("Service.java.tmpl").content;
        const scoped = tenant === "company";
        const soft = deletion === "soft";
        const fields = descriptorFromContract(plan.contract).platformFields.map(x => x.key);
        assert.equal(fields.includes("company_id"), scoped);
        assert.equal(fields.includes("delete_flag"), soft);
        assert.equal(/company_id/i.test(sql), scoped);
        assert.equal(/delete_flag/i.test(sql), soft);
        assert.equal(/company_id/i.test(mapper.content), scoped);
        assert.equal(/delete_flag/i.test(mapper.content), soft);
        assert.equal(/@TableLogic/.test(entity), soft);
        assert.equal(/excludeProperty = \{"companyId"\}/.test(entity), !scoped);
        assert.equal(/AuthUtil.getLoginCompanyId/.test(service), scoped);
        assert.equal(/setCreatePropWithoutCo/.test(service), !scoped);
        assert.equal(/physicalDeleteAtomic/.test(service), !soft);
        assert.equal(/DELETE FROM/i.test(mapper.content), !soft);
        assert.match(mapper.content, /revision = #\{entity.revision\}/i);
        assert.match(service, /deleted == 1/);
        const applied = applyPlan(plan, { confirm: true, planHash: plan.planHash });
        assert.ok(applied.ok, JSON.stringify(applied.errors || applied.reason));
        const scan = () => runBeRules(ctx.projectRoot, { rules: ["B7", "B17", "B18"] }).issues;
        assert.deepEqual(scan(), []);
        const file = path.join(ctx.projectRoot, mapper.rel);
        fs.writeFileSync(file, mapper.content.replace(/AND revision = #\{entity.revision\}/i, "")
          .replace("</mapper>", '<select id="other">SELECT id FROM OTHER_TABLE</select><delete id="bad">DELETE FROM OTHER_TABLE</delete></mapper>'));
        const issues = scan();
        for (const rule of ["B7", "B17", "B18"]) assert.ok(issues.some(issue => issue.rule === rule));
        assert.ok(issues.some(issue => issue.rule === "B18" && issue.message.includes("版本")));
      });
    }
  }
}
