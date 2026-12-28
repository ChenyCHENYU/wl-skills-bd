"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { validateContract, resolveProfile } = require("../lib/contract");
const { runBeRules, loadConfig } = require("../lib/be-rules");
const { checkGovernance } = require("../lib/doctor");
const { renderOracleMigration } = require("../lib/codegen");
const { descriptorFromContract } = require("../lib/db-spec");
const { applyResultBudget } = require("../mcp/result-budget");
const sample = require("../files/.github/templates/examples/feature-category.contract.json");
const softDelete = { column: "REMOVED_FLAG", activeValue: 0, deletedValue: 4 };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-effective-policy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, value) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify({ schemaVersion: 1, ...value }));
  };
  return { root, put };
}

function externalAudit(t, id = "robot-boot3-audit") {
  const { root, put } = fixture(t);
  const profile = { id, status: "audit-only", codegenEnabled: false, java: 17, springBootMajor: 3,
    response: { successCode: 0, pageRecordsPath: "data.list", pageTotalPath: "data.total" } };
  put("package.json", { devDependencies: { "@agile-team/wl-skills-bd": "*" }, scripts: { "check:bd": "node scripts/check_backend_rules.mjs" } });
  put(".wl-skills-bd/config.json", { defaultProfile: id });
  put(`.wl-skills-bd/profiles/${id}.json`, profile);
  const coords = "<groupId>demo</groupId><artifactId>platform</artifactId><version>1</version>";
  put("pom.xml", `<project><modelVersion>4.0.0</modelVersion><parent>${coords}<relativePath>bom</relativePath></parent><artifactId>api</artifactId></project>`);
  put("bom/pom.xml", `<project><modelVersion>4.0.0</modelVersion>
    <parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>4.1.1</version><relativePath/></parent>
    ${coords}<properties><java.version>17</java.version></properties>
    <!-- <properties><java.version>8</java.version></properties> -->
    <profiles><profile><properties><java.version>20</java.version></properties></profile></profiles></project>`);
  put("contracts/system/api.json", { routes: [{ method: "GET", path: "/api" }], envelope: { successCode: 0, pageFields: ["list", "total", "page", "pageSize"] } });
  put("scripts/check_backend_rules.mjs", "throw Error('project script must not run')");
  put("scripts/tooling/robot_policy.mjs", "throw Error('project policy must not run')");
  const route = (type, options = {}) => require("../lib/task-runtime").task(root, "", { type, persist: false, ...options });
  return { root, put, route, profile };
}

test("external task routes keep raw checks and bind project policy without generating or claiming authorization", t => {
  const { root, put, route } = externalAudit(t);
  const runtime = require("../lib/task-runtime");
  const task = route("new-service", { persist: true, runId: "external-project" });
  const { audit } = task.decision;
  assert.equal(task.ready, true);
  assert.equal(task.mode, "readonly");
  assert.equal(task.requiresContract, false);
  assert.ok(task.decision.requiredChecks.includes("B1"));
  assert.ok(task.decision.requiredChecks.includes("RBD_AUTHORIZATION"));
  assert.ok(task.decision.requiredChecks.includes("RBD_HTTP_CONTRACTS"));
  assert.deepEqual(task.skills, ["convention-audit-be"]);
  assert.deepEqual(task.javaGates, []);
  assert.equal(task.pipeline.nodes.some(node => node.id === "apply"), false);
  assert.doesNotMatch(task.steps.join(" "), /wl-contract|wl-quality|codegen/);
  assert.equal(audit.facts.java.status, "consistent");
  assert.deepEqual(audit.facts.springBoot, { declared: 3, observed: "4.1.1", status: "drift" });
  assert.equal(audit.envelope.status, "consistent");
  assert.equal(audit.authorization, "unverified");
  assert.equal(audit.gate.status, "unverified");
  assert.match(task.notice.reason, /成功码 0.*data.list.*Sa-Token/);
  const compact = applyResultBudget("wls_be_task", { maxBytes: 4096 }, { text: "计划", structuredContent: task });
  assert.match(compact.structuredContent.decision.reason, /成功码 0.*data.list/);
  assert.throws(() => resolveProfile(sample.profile, root), /不允许代码生成/);
  assert.equal(validateContract(sample, { projectRoot: root }).ok, false);
  const diagnosis = require("../lib/doctor").runDoctorSingle(root);
  assert.ok(diagnosis.checks.some(c => c.id === "audit-springBoot" && !c.ok && /4\.1\.1/.test(c.detail)));
  assert.ok(diagnosis.checks.some(c => c.id === "audit-contract" && c.status === "unverified"));
  assert.equal(runtime.status(root, { runId: task.runId }).tools.length, 0);
  assert.ok(task.configSnapshot.files.some(file => file.path === "contracts/system/api.json"));
  put("contracts/system/api.json", { envelope: { successCode: 2000, pageFields: ["records", "total"] } });
  assert.deepEqual(route("add-api").decision.audit.envelope.conflicts, ["contracts/system/api.json"]);
  put("contracts/system/api.json", "{");
  assert.equal(route("audit").decision.audit.envelope.status, "unverified");
  put("scripts/check_backend_rules.mjs", "");
  put("package.json", { devDependencies: { "@agile-team/wl-skills-bd": "*" }, scripts: { "check:bd": "custom" } });
  assert.equal(route("audit").decision.audit.gate, undefined);
});

test("project authorization applies to a targeted API fix and stays out of unrelated diagnostics", t => {
  const { root } = externalAudit(t);
  const task = input => require("../lib/task-runtime").task(root, input, { persist: false });
  for (const input of ["修复登录接口权限", "修复接口分页", "修复翻页后数据未更新"]) {
    const result = task(input);
    assert.equal(result.mode, "readonly");
    assert.ok(result.decision.requiredChecks.includes("RBD_AUTHORIZATION"));
    assert.match(result.steps.join(" "), /check:bd/);
    assert.equal(result.steps.join(" ").includes("contract.validateHttpExchange"), /分页|翻页/.test(input));
  }
  for (const input of ["只修复空指针，不检查权限", "排查 Spring 构造器", "排查后台日志"]) {
    const result = task(input);
    assert.ok(result.taskId);
    assert.ok(!result.decision.requiredChecks.some(id => id.startsWith("RBD_")));
    assert.equal(result.decision.audit?.gate, undefined);
    assert.doesNotMatch(result.decision.reason || "", /check:bd/);
  }
});

test("unrelated audit profiles and malformed POMs do not infer Robot, JH or unsupported build versions", t => {
  const { root, put, route } = externalAudit(t, "other-audit");
  const initial = route("add-api");
  assert.equal(initial.decision.audit.gate, undefined);
  assert.doesNotMatch(JSON.stringify(initial.steps), /Robot|check:bd|Sa-Token/);
  put("bom/pom.xml", "<project><artifactId>unrelated</artifactId><properties><java.version>9</java.version></properties></project>");
  assert.equal(route("audit").decision.audit.facts.java.status, "unverified");
  put("pom.xml", "<!DOCTYPE project><project/>");
  assert.equal(route("audit").decision.audit.facts.springBoot.status, "unverified");
  put(".wl-skills-bd/config.json", "{");
  assert.equal(route("add-api").decision.status, "gap");
  put(".wl-skills-bd/config.json", { defaultProfile: sample.profile });
  assert.equal(route("add-api").decision.audit, undefined);
  assert.ok(route("add-api").tools.includes("codegen"));
  assert.ok(resolveProfile(sample.profile, root).profile);
});

test("config diagnostics identify the actual source without relaxing governance", t => {
  const { root, put } = fixture(t);
  const id = "custom-audit";
  const config = ".wl-skills-bd/config.json";
  const profile = `.wl-skills-bd/profiles/${id}.json`;
  const local = ".wl-skills-bd/profile.local.json";
  const issues = () => runBeRules(root, { rules: ["B17"] }).issues.filter(item => item.rule === "WLS_CONFIG");
  put(config, { defaultProfile: id });
  assert.equal(issues()[0].file, config);
  put(profile, "{");
  assert.equal(issues()[0].file, profile);
  put(profile, { id, softDelete: { column: "delete_flag" } });
  assert.equal(issues()[0].file, profile);
  assert.match(issues()[0].message, /softDelete.column.*大写/);
  put(local, { profileId: id, softDelete: { activeValue: 1, deletedValue: 0 } });
  assert.equal(issues()[0].file, profile);
  put(profile, { id, softDelete: { column: "DELETE_FLAG" } });
  assert.equal(issues().length, 0);
  put(local, { profileId: id, softDelete: { column: "delete_flag" } });
  assert.equal(issues()[0].file, local);
  put(config, "{");
  assert.equal(issues()[0].file, config);
});

test("audit-only policy normalizes lowercase SQL keys without enabling codegen or rewriting policy files", t => {
  const { root, put } = fixture(t);
  const id = "custom-cloud";
  const file = `.wl-skills-bd/profiles/${id}.json`;
  const audit = { id, status: "audit-only", codegenEnabled: false, java: 17, softDelete: { column: "delete_flag" } };
  put(".wl-skills-bd/config.json", { defaultProfile: id });
  put(file, audit);
  put("mapper/OrderMapper.xml", '<mapper><delete id="remove">DELETE FROM item WHERE id = 1</delete></mapper>');
  assert.equal(loadConfig(root).softDelete.column, "DELETE_FLAG");
  const result = runBeRules(root, { rules: ["B17"] });
  assert.deepEqual(result.issues.map(row => row.rule), ["B17"]);
  assert.throws(() => resolveProfile(id, root), /不允许代码生成/);
  const diagnosis = require("../lib/doctor").runDoctorSingle(root);
  assert.equal(diagnosis.auditOnly, true);
  assert.equal(diagnosis.ok, false);
  assert.ok(diagnosis.checks.some(c => c.id === "tenant"));
  assert.ok(diagnosis.checks.some(c => c.id === "optimistic-write"));
  put("DemoController.java", "class DemoController {\n@GetMapping\n@SaCheckPermission(\"read\")\npublic void read() {}\n}");
  const auth = runBeRules(root, { rules: ["B1"] }).issues;
  assert.equal(auth.length, 1);
  assert.equal(auth[0].rule, "B1");
  assert.match(auth[0].message, /未核实其他授权机制/);
  assert.match(diagnosis.checks.find(c => c.id === "profile").detail, /custom-cloud.*audit-only/);
  assert.match(diagnosis.checks.find(c => c.id === "java").fix, /Java 17/);
  assert.doesNotMatch(JSON.stringify(diagnosis), /codegen apply|quality-profile.xml|profile 缺失或损坏/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, file), "utf8")).softDelete.column, "delete_flag");
  put(".wl-skills-bd/profile.local.json", { profileId: id, softDelete: { column: "removed_flag" } });
  assert.equal(loadConfig(root).softDelete.column, "REMOVED_FLAG");
  for (const column of ["company_id", "is_deleted", "bad-name", "mixed_Case", "a".repeat(64), "aß"]) {
    put(".wl-skills-bd/profile.local.json", { profileId: id, softDelete: { column } });
    assert.ok(loadConfig(root).diagnostics.length > 0, column);
  }
  put(file, { ...audit, codegenEnabled: true });
  put(".wl-skills-bd/profile.local.json", { profileId: id, softDelete: { column: "delete_flag" } });
  assert.ok(loadConfig(root).diagnostics.length > 0);
});

test("profile-only soft delete governs Java and XML findings, SQL order, indexes and doctor", t => {
  const { root, put } = fixture(t);
  put(".wl-skills-bd/profile.local.json", { profileId: sample.profile, softDelete });
  put("Svc.java", "class Svc { void remove(){ mapper.deleteById(1); } }");
  put("mapper/OrderMapper.xml", '<mapper><delete id="remove">DELETE FROM ITEM WHERE id = 1</delete></mapper>');
  const result = runBeRules(root, { rules: ["B17"] });
  const calls = result.issues.filter(item => item.rule === "B17");
  assert.equal(calls.length, 2);
  assert(calls.every(item => item.message.includes("REMOVED_FLAG=4")));
  const indexed = { ...sample, indexes: [{ name: "IDX_REMOVED", columns: ["COMPANY_ID", "REMOVED_FLAG"] }] };
  const validated = validateContract(indexed, { projectRoot: root });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  const { contract, profile } = validated;
  assert.deepEqual(result.execution.policy.softDelete, profile.softDelete);
  const descriptor = descriptorFromContract(contract, "test.json", profile);
  const sql = renderOracleMigration(contract, profile, { fields: [...descriptor.platformFields, ...descriptor.fields] });
  assert(sql.includes("REMOVED_FLAG NUMBER(1) DEFAULT 0"));
  assert(sql.indexOf("REMOVED_FLAG NUMBER") < sql.indexOf(contract.fields[0].column + " "));
  assert(!sql.includes("DELETE_FLAG"));
  const checks = [];
  checkGovernance(root, profile, (id, ok) => checks.push({ id, ok }));
  assert(checks.every(check => check.ok));
  indexed.indexes[0].unique = true;
  assert(validateContract(indexed, { projectRoot: root }).errors.some(e => e.message.includes("唯一索引禁止包含 REMOVED_FLAG")));
  const collision = structuredClone(sample);
  collision.fields[0].column = "REMOVED_FLAG";
  assert.equal(validateContract(collision, { projectRoot: root }).ok, false);
});

test("legacy values apply to generation too, conflicting settings cannot be hidden", t => {
  const { root, put } = fixture(t);
  put(".wl-skills-bd/rules.local.json", { softDelete: { activeValue: 0, deletedValue: 4 } });
  assert.equal(resolveProfile(sample.profile, root).profile.softDelete.deletedValue, 4);
  put(".wl-skills-bd/profile.local.json", { profileId: sample.profile, softDelete: { activeValue: 1, deletedValue: 0 } });
  assert.throws(() => resolveProfile(sample.profile, root), /不一致/);
  const scan = runBeRules(root);
  assert(scan.issues.some(issue => issue.rule === "WLS_CONFIG" && issue.message.includes("不一致")));
  put(".wl-skills-bd/profile.local.json", { profileId: sample.profile, softDelete: { column: "REVISION" } });
  assert.throws(() => resolveProfile(sample.profile, root), /重复/);
});

test("module can tighten effective ceiling, explicit tenant mode replaces interceptor and stale evidence", t => {
  const { root, put } = fixture(t);
  put("Tenant.java", "class Tenant { TenantLineInnerInterceptor interceptor; }");
  put(".wl-skills-bd/rules.local.json", { tenant: { mode: "interceptor", evidence: "Tenant.java" }, thresholds: { methodLines: 30 } });
  const parent = loadConfig(root);
  assert.equal(parent.tenant.mode, "interceptor");
  const child = path.join(root, "orders");
  put("orders/.wl-skills-bd/rules.local.json", { tenant: { mode: "explicit" }, thresholds: { methodLines: 70 } });
  const config = loadConfig(child, parent);
  assert.deepEqual(config.tenant, { mode: "explicit" });
  assert.equal(config.thresholds.methodLines, 30);
  assert(config.diagnostics.some(issue => issue.message.includes("30")));
  put("orders/.wl-skills-bd/rules.local.json", { thresholds: { methodLines: 20 } });
  assert.equal(loadConfig(child, parent).thresholds.methodLines, 20);
  put("Tenant.java", "// TenantLineInnerInterceptor");
  assert.equal(loadConfig(root).tenant.mode, "explicit");
});

test("4 KiB task status keeps early failed evidence and ignores previous revisions", () => {
  const taskSteps = Array.from({ length: 11 }, (_, i) => ({
    task: "test" + i, stepId: "step" + i, planEventId: "plan" + i,
    targets: ["Order.java"], validationStatus: i === 0 ? "failed" : "passed",
  }));
  const tools = taskSteps.map(step => ({ ...step, kind: "tool-finished", tool: "validator",
    checks: [{ id: "B17", status: step.validationStatus, reason: "REMOVED_FLAG=4" }] }));
  tools.push({ ...tools[0], planEventId: "gone", tool: "legacy" });
  const payload = { text: "已完成".repeat(500), structuredContent: {
    validationStatus: "failed", runId: "status", records: ["x".repeat(9999)], taskSteps, tools, decision: {},
  } };
  const data = applyResultBudget("wls_be_task", { maxBytes: 4096, maxItems: 1 }, payload);
  assert(Buffer.byteLength(JSON.stringify(data)) <= 4096);
  assert.equal(data.structuredContent.openStepCount, 1);
  assert.equal(data.structuredContent.attention.tool, "validator");
  assert.equal(data.structuredContent.attention.reason, "REMOVED_FLAG=4");
  assert.equal(data.structuredContent.attention.target, "Order.java");
  assert.equal(data.structuredContent.validationStatus, "failed");
});

test("doctor respects inherited and explicit legacy values, ignores comments and surfaces contradictory environment evidence", t => {
  const { root, put } = fixture(t);
  put(".wl-skills-bd/rules.local.json", { softDelete: { activeValue: 0, deletedValue: 4 } });
  put("orders/.wl-skills-bd/profile.local.json", { profileId: sample.profile, auditTime: { mysqlType: "DATETIME(3)" } });
  put("orders/.wl-skills-bd/rules.local.json", { softDelete: { activeValue: 0, deletedValue: 9 } });
  put("orders/application.yml", "# logic-delete-value: 8\nlogic-not-delete-value: 0\nlogic-delete-value: 9");
  const run = () => {
    const checks = [];
    checkGovernance(path.join(root, "orders"), resolveProfile(sample.profile, root).profile,
      (id, ok, detail) => checks.push({ id, ok, detail }), root);
    return checks;
  };
  assert(run().every(check => check.ok));
  put("orders/application-sit.properties", "mybatis-plus.global-config.db-config.logic-delete-value=4");
  assert(run().some(check => !check.ok && check.detail.includes("冲突") && check.detail.includes("application-sit.properties:1")));
  put("orders/application-sit.properties", "logic-delete-value=${DELETE_VALUE}");
  assert(run().some(check => !check.ok && check.detail.includes("无法从本地静态确认") && !check.detail.includes("DELETE_VALUE")));
  put(".wl-skills-bd/profile.local.json", { profileId: sample.profile, softDelete });
  assert(run().some(check => !check.ok && check.id === "governance-rules"));
});

test("B18 checks generated CAS semantics in each method and SQL statement without imposing them on audit profiles", t => {
  const { root, put } = fixture(t);
  const plan = require("../lib/codegen").buildPlan(path.resolve(__dirname,
    "../files/.github/templates/examples/feature-category.contract.json"), { projectRoot: root });
  const xml = plan.outputs.find(o => o.rel.endsWith("Mapper.xml"));
  const java = plan.outputs.find(o => o.rel.endsWith("Service.java"));
  const scan = (source = xml.content, service = java.content) => {
    put(xml.rel, source);
    put(java.rel, service);
    return runBeRules(root, { rules: ["B18"] }).issues;
  };
  assert.deepEqual(scan(), []);
  for (const [search, substitute, message] of [
    ["REVISION = REVISION + 1", "REVISION = REVISION /* REVISION = REVISION + 1 */", /自增/],
    ["REVISION = REVISION + 1", "REVISION = REVISION + 11", /自增/],
    ["AND REVISION = #{expectedRevision}", "<if test=\"x\">AND REVISION = #{expectedRevision}</if>", /提交版本/],
    ["AND REVISION = #{expectedRevision}", "AND REVISION = #{entity.revision}", /提交版本/],
    ["AND REVISION = #{expectedRevision}", "AND REVISION = #{expectedRevision} OR 1=1", /OR/],
    ["WHERE ID = #{entity.id}", "WHERE ID IS NOT NULL", /主键/],
    ["DELETE_FLAG = 1\n          AND REVISION = #{expectedRevision}", "DELETE_FLAG = 0\n          AND REVISION = #{expectedRevision}", /有效记录/],
  ]) {
    const issues = scan(xml.content.replace(search, substitute));
    assert.equal(issues.length, 1, JSON.stringify({ search, substitute, issues }));
    assert.match(issues[0].message, message);
  }
  for (const [search, substitute, message] of [
    ["updated == 1", "updated >= 0 /* updated == 1 */", /影响行数/],
    ["int updated =", "", /影响行数/],
    [", expectedRevision);", ", entity.getRevision());", /提交原版本/],
    ["dto.getRevision();", "entity.getRevision();", /提交原版本/],
  ]) {
    const issues = scan(undefined, java.content.replace(search, substitute));
    assert.equal(issues.length, 1, JSON.stringify({ search, substitute, issues }));
    assert.match(issues[0].message, message);
  }
  assert.deepEqual(scan(undefined, java.content.replace("expectedRevision);", "dto.getRevision());")), []);
  const other = externalAudit(t);
  other.put(java.rel, java.content.replace("updated == 1", "updated >= 0"));
  other.put(xml.rel, xml.content.replace("REVISION = REVISION + 1", "REVISION = REVISION"));
  assert.deepEqual(runBeRules(other.root, { rules: ["B18"] }).issues, []);
});

test("B18 isolates adjacent mapper calls, final arguments, variables and nested predicates", t => {
  const { root, put } = fixture(t);
  const base = 'new LambdaUpdateWrapper<Item>().eq(Item::getId, id).eq(Item::getCompanyId, co).eq(Item::getRevision, rev)';
  const complete = base + ".eq(Item::getDeleteFlag, 1)";
  const scan = (...lines) => {
    put("Svc.java", ["class Svc { void write() {", ...lines, "} }"].join("\n"));
    return runBeRules(root, { rules: ["B18"] }).issues;
  };
  const first = `mapper.update(row, ${base}.set(Item::getDeleteFlag, 0));`;
  const second = `assertOne(other.update(row, ${base}));`;
  assert.deepEqual(scan(first, second).map(i => i.line), [2, 3]);
  assert.deepEqual(scan(`mapper.update(row, ${complete});`, second).map(i => i.line), [3]);
  assert.deepEqual(scan(first, `other.update(row, ${complete});`).map(i => i.line), [2]);
  assert.deepEqual(scan(`this.update(${complete});`, `var w = ${base};`, "w.eq(Item::getDeleteFlag, 1);", "mapper.update(row, w);"), []);
  assert.deepEqual(scan(`var w = ${base};`, "unrelated.update(row);", "inspect(w);"), []);
  assert.equal(scan(`mapper.update(row, ${base}.set(Item::getName, other.eq(Item::getDeleteFlag, 1))); `).length, 1);
  assert.equal(scan(`var w = ${base};`, "if (ok) { w.eq(Item::getDeleteFlag, 1); }", "mapper.update(row, w);").length, 1);
  assert.equal(scan(`var w = ${base};`, "other.eq(Item::getDeleteFlag, 1);", "mapper.update(null, w);").length, 1);
  assert.deepEqual(scan(`var w = ${base};`, `w = ${complete};`, "mapper.update(null, w);"), []);
  assert.deepEqual(scan(`// ${first}`, `/* ${second} */`, 'String text = "lambdaUpdate().update()";'), []);
});

test("B18 checks actual predicates and configured soft-delete literal, including string and lambda wrappers", t => {
  const { root, put } = fixture(t);
  put(".wl-skills-bd/profile.local.json", { profileId: sample.profile, softDelete });
  const scan = (code) => {
    put("Svc.java", `class Svc { public void update(){ ${code}; } }`);
    return runBeRules(root, { rules: ["B18"] }).issues;
  };
  const chain = 'new UpdateWrapper<>().eq("ID", id).eq("COMPANY_ID", company).eq("REVISION", version)';
  assert.deepEqual(scan(chain + '.eq("REMOVED_FLAG", 0).update()'), []);
  assert.deepEqual(scan("lambdaUpdate().eq(D::getId, id).eq(D::getCompanyId, cid).eq(D::getRevision, rev).eq(D::getDeleteFlag, 0).update()"), []);
  for (const predicate of ['.eq("DELETE_FLAG", 0)', '.eq("REMOVED_FLAG", 4)', '.eq("REMOVED_FLAG", "4")', '.eq(false, "REMOVED_FLAG", 0)', '.set(D::getDeleteFlag, 0)', '/* .eq(D::getDeleteFlag, 0) */']) {
    assert.match(scan(chain + predicate + ".update()")[0].message, /REMOVED_FLAG=0/);
  }
});

function projectEvidence(t) {
  const { root, put } = externalAudit(t);
  const runtime = require("../lib/task-runtime");
  const source = "src/main/java/demo/Repo.java";
  put(source, "class Repo {}");
  for (const file of ["verify.sh", "verification_summary.py", "check_java_quality.py"]) put("scripts/" + file, "must never be executed");
  const plan = () => runtime.task(root, "修复登录接口权限", { runId: "audit-flow", targets: [source] });
  const status = () => runtime.status(root, { runId: "audit-flow" });
  const run = (task, { fail, skip, endpointCount = 3, stop = false, extraInputs = [] } = {}) => {
    const targets = ["pom.xml", "bom/pom.xml", source, "contracts/system/api.json", ...extraInputs];
    for (const semantic of [true, false]) {
      const tool = semantic ? "robot-bd-semantic-review" : "robot-bd-static-adapter";
      const handle = runtime.observation.beginExecution(runtime.options(root, { tool, runId: task.runId, targets, readOnlyVerification: true }));
      if (stop && !semantic) break;
      const checks = task.decision.audit.gate.checks.filter(check => check !== skip && (check === "RBD_EXACT_NATIVE_SEMANTIC_REVIEW") === semantic)
        .map(id => ({ id, status: id === fail ? "fail" : "pass" }));
      const ok = !checks.some(row => row.status === "fail");
      runtime.observation.finishExecution(handle, { exitCode: ok ? 0 : 1, validationStatus: ok ? "passed" : "failed",
        summary: semantic ? { projectSemanticGate: ok ? "passed" : "failed" } : { inputStable: fail !== "RBD_INPUT_SCOPE", endpointCount },
        checkedFiles: targets, checks });
    }
  };
  return { root, put, plan, run, status, source };
}

test("current Robot receipts separate permission, contracts and raw checks across retry, stale inventory and plan changes", t => {
  const { put, plan, run, status } = projectEvidence(t);
  put("scripts/tooling/robot_policy.mjs", "export function inputInventory(root){ return ['.wl-skills-bd/runs'] }");
  const task = plan();
  assert.match(task.notice.reason, /inputInventory.*\.wl-skills\/state\/bd\/runs/);
  assert.match(task.steps.join(" "), /scripts\/verify\.sh/);
  assert.equal(status().projectAudit.gate, "unverified");
  run(task, { fail: "RBD_INPUT_SCOPE" });
  assert.equal(status().projectAudit.scope, "failed");
  assert.equal(status().projectAudit.permissions, "unverified");
  run(task, { fail: "RBD_AUTHORIZATION" });
  const blocked = status();
  assert.equal(blocked.projectAudit.gate, "failed");
  assert.equal(blocked.projectAudit.permissions, "failed");
  assert.equal(blocked.projectAudit.contracts, "passed");
  run(task, { skip: "RBD_HTTP_CONTRACTS" });
  assert.equal(status().projectAudit.contracts, "unverified");
  run(task, { endpointCount: 0 });
  assert.equal(status().projectAudit.gate, "unverified");
  run(task);
  const passed = status();
  assert.equal(passed.projectAudit.gate, "passed");
  assert.equal(passed.projectAudit.runtimeAuthorization, "unverified");
  assert.notEqual(passed.validationStatus, "passed");
  assert.equal(passed.projectAudit.buildReports, "unverified");
  assert.match(passed.notice.summary, /项目静态检查通过/);
  const compact = applyResultBudget("wls_be_task", { maxBytes: 4096 }, { text: passed.notice.summary, structuredContent: passed });
  assert.equal(compact.structuredContent.projectAudit.gate, "passed");
  run(task, { stop: true });
  assert.equal(status().projectAudit.gate, "unverified");
  put("scripts/tooling/robot_policy.mjs", "export function inputInventory(root){return ['.wl-skills-bd/runs','.wl-skills/state/bd/runs']}");
  const retry = plan();
  assert.equal(retry.decision.audit.gate.inventoryHint, undefined);
  assert.equal(status().projectAudit.permissions, "unverified");
  run(retry);
  put("contracts/system/new-routes.json", { routes: [] });
  assert.equal(status().projectAudit.contracts, "stale");
  assert.equal(status().validationStatus, "stale");
});

test("build reports are independent, use current Maven log, project sources and real XML cases and never certify execution", t => {
  const { root, put, plan, run, status, source } = projectEvidence(t);
  const task = plan();
  run(task);
  const summary = "target/verification/summary.json";
  const quality = "target/verification/java-quality.json";
  const log = "target/verification/maven-verify.log";
  const xml = "target/surefire-reports/TEST-demo.xml";
  put(log, "[INFO] Scanning for projects...\n[INFO] BUILD FAILURE");
  const failed = status();
  assert.equal(failed.projectAudit.buildReports, "failed");
  assert.match(failed.notice.summary, /target\/verification/);
  put(log, "[INFO] Scanning for projects...\n[INFO] BUILD SUCCESS");
  put(quality, { ok: false });
  assert.equal(status().projectAudit.buildReports, "failed");
  const updateQuality = () => put(quality, { ok: true, gate: "robot-java17-quality-v1",
    evidence: ["pom.xml", "bom/pom.xml", log, source].map(file => ({ path: file, sha256: require("../lib/manifest").hashFile(path.join(root, file)) })) });
  put(summary, { actualXml: { suites: 1, tests: 1, skipped: 0, failures: 0, errors: 0 } });
  const clean = '<testsuite><testcase name="ok"/></testsuite>';
  put(xml, clean);
  put(log, "BUILD SUCCESS");
  updateQuality();
  assert.equal(status().projectAudit.buildReports, "inconsistent");
  put(log, "[INFO] Scanning for projects...\n[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS");
  updateQuality();
  put(summary, { actualXml: { suites: 1, tests: 1, skipped: 0, failures: 0, errors: 0 } });
  assert.equal(status().projectAudit.buildReports, "consistent");
  assert.equal(status().projectAudit.contractTests, "unverified");
  assert.equal(status().projectAudit.buildExecution, "unverified");
  put(xml, '<testsuite tests="1"><testcase name="ok"><skipped/></testcase></testsuite>');
  assert.equal(status().projectAudit.buildReports, "inconsistent");
  put(xml, clean);
  put(log, "BUILD SUCCESS\nBUILD FAILURE");
  assert.equal(status().projectAudit.buildReports, "inconsistent");
  updateQuality();
  assert.equal(status().projectAudit.buildReports, "inconsistent");
  put(log, "[INFO] Scanning for projects...\n[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS");
  updateQuality();
  put(quality, { ok: false });
  assert.equal(status().projectAudit.buildReports, "failed");
  updateQuality();
  fs.utimesSync(path.join(root, summary), new Date(0), new Date(0));
  assert.equal(status().projectAudit.buildReports, "stale");
  put(summary, "corrupt");
  assert.equal(status().projectAudit.buildReports, "unverified");
  put(source, "class Changed {}");
  assert.equal(status().projectAudit.buildReports, "stale");
});

test("Robot HTTP contracts bind copies, JUnit methods and Maven suites in the same module without certifying authorization", t => {
  const { root, put, plan, run, status, source } = projectEvidence(t);
  const contract = "contracts/system/api.json", other = "contracts/system/account.json";
  const meta = "contracts/system/navigation-seed.json";
  const testSource = "src/test/java/demo/ContractTest.java";
  put(other, { routes: { "Login.get": { method: ["GET"] } } });
  put(meta, { name: "not an HTTP contract" });
  put(testSource, `package demo;
    import org.junit.jupiter.api.Test;
    class ContractTest {
      @Test void api() { verifyContract(load("api")); }
      @Test void account() {
        for (String resource : List.of("account")) {
          var contract = json.readTree(getClass().getResourceAsStream("/contracts/system/" + resource + ".json"));
          assertEquals(contract.path("routes"), json.valueToTree(actualRoutes(contract)));
        }
      }
      @Test void unrelated() { /* verifyContract(load("api")); */ }
      private Object load(String key) { return getClass().getResourceAsStream("/contracts/system/" + key + ".json"); }
      private void verifyContract(JsonNode contract) {
        assertEquals(contract.path("routes"), json.valueToTree(actualRoutes(contract)));
      }
    }`);
  const task = plan();
  assert.deepEqual(task.decision.audit.envelope.httpFiles, [other, contract]);
  run(task, { extraInputs: [testSource, other, meta] });
  const log = "target/verification/maven-verify.log";
  const xml = "target/surefire-reports/TEST-demo.ContractTest.xml";
  const copy = file => put("target/test-classes/" + file, fs.readFileSync(path.join(root, file), "utf8"));
  const verify = ({ first = "api", suite = "demo.ContractTest", extra = [], count = 2 } = {}) => {
    put(xml, `<testsuite><testcase name="${first}" classname="demo.ContractTest"/><testcase name="account" classname="demo.ContractTest"/></testsuite>`);
    const totals = `[INFO] Tests run: ${count}, Failures: 0, Errors: 0, Skipped: 0`;
    put(log, `[INFO] Scanning for projects...\n${totals}, Time elapsed: 0.2 s -- in ${suite}\n${totals}\n[INFO] BUILD SUCCESS`);
    const evidence = ["pom.xml", "bom/pom.xml", log, source, testSource]
      .map(file => ({ path: file, sha256: require("../lib/manifest").hashFile(path.join(root, file)) }));
    put("target/verification/java-quality.json", { ok: true, gate: "robot-java17-quality-v1", evidence: [...evidence, ...extra] });
    put("target/verification/summary.json", { actualXml: { suites: 1, tests: 2, skipped: 0, failures: 0, errors: 0 } });
    return status();
  };
  copy(contract);
  const notPackaged = verify().projectAudit;
  assert.equal(notPackaged.contractTests, "unverified");
  assert.equal(notPackaged.contractIssue, other);
  copy(other);
  const valid = verify();
  assert.equal(valid.projectAudit.contractTests, "consistent");
  assert.equal(valid.projectAudit.matchedContracts, 2);
  assert.equal(valid.projectAudit.contractCount, 2);
  assert.equal(valid.projectAudit.runtimeAuthorization, "unverified");
  assert.equal(valid.projectAudit.buildExecution, "unverified");
  const unrelated = verify({ first: "unrelated" });
  assert.equal(unrelated.projectAudit.buildReports, "consistent");
  assert.equal(unrelated.projectAudit.contractTests, "unverified");
  assert.equal(unrelated.projectAudit.matchedContracts, 1);
  assert.equal(unrelated.projectAudit.contractIssue, contract);
  assert.match(unrelated.notice.summary, /api\.json/);
  const compact = applyResultBudget("wls_be_task", { maxBytes: 4096 }, { text: unrelated.notice.summary, structuredContent: unrelated });
  assert.equal(compact.structuredContent.projectAudit.contractIssue, contract);
  assert.equal(verify({ suite: "demo.Unrelated" }).projectAudit.contractTests, "unverified");
  assert.equal(verify({ count: 3 }).projectAudit.buildReports, "inconsistent");
  assert.equal(verify({ extra: [{ path: "src/test/java/demo/Gone.java", sha256: "e".repeat(64) }] }).projectAudit.buildReports, "stale");
  put("target/test-classes/" + contract, { routes: {} });
  const drift = verify().projectAudit;
  assert.equal(drift.buildReports, "consistent");
  assert.equal(drift.contractTests, "inconsistent");
  assert.equal(drift.contractIssue, contract);
  copy(contract);
  fs.utimesSync(path.join(root, "target/test-classes/" + contract), new Date(0), new Date(0));
  assert.equal(verify().projectAudit.contractTests, "stale");
  copy(contract);
  assert.equal(verify().projectAudit.contractTests, "consistent");
  put(testSource, "// stale");
  assert.equal(status().projectAudit.contractTests, "stale");
});

test("an adapter receipt cannot erase a missing route declaration or response mismatch", t => {
  const { put, plan, run, status } = projectEvidence(t);
  for (const value of [
    { envelope: { successCode: 0, pageFields: ["list", "total"] } },
    { routes: [{ method: "GET" }], envelope: { successCode: 200, pageFields: ["list", "total"] } },
  ]) {
    put("contracts/system/api.json", value);
    run(plan());
    const result = status();
    assert.equal(result.projectAudit.contracts, "unverified");
    assert.equal(result.projectAudit.gate, "unverified");
  }
});

test("write/readback investigation preserves external auditing without advertising a company generator or replay", t => {
  const { root, put } = externalAudit(t);
  const task = input => require("../lib/task-runtime").task(root, input, { persist: false });
  for (const input of ["验证跨模块业务数据一致性", "修复后端提交后数据不同步", "检查保存后回读是否重复提交", "检查用户保存后，列表和关联模块是否同步", "查一下提交成功了，但是列表还是旧值", "检查后端原版本重放", "检查更新零行被当成成功"]) {
    const plan = task(input);
    assert.equal(plan.mode, "readonly");
    assert.equal(plan.decision.action.businessWritesAuthorized, false);
    assert.match(plan.steps.join(" "), /check:bd.+contract.validateWriteReadback.+不自动重发/);
    assert.doesNotMatch(plan.steps.join(" "), /wl-contract|codegen/);
  }
  assert.doesNotMatch(task("检查后端规范，不验证写后回读").steps.join(" "), /validateWriteReadback/);
  assert.equal(task("修复前端表单重复提交").decision.status, "not-applicable");
  assert.doesNotMatch((task("检查 Git 提交后分支同步").steps || []).join(" "), /validateWriteReadback/);
  assert.doesNotMatch((task("检查 Git 重复提交").steps || []).join(" "), /validateWriteReadback/);
  put("contracts/system/api.json", { routes: [{ method: "GET", path: "/api" }], envelope: { successCode: 2000, pageFields: ["records", "total"] } });
  assert.doesNotMatch(task("检查提交后数据不同步").steps.join(" "), /validateWriteReadback/);
  put(".wl-skills-bd/config.json", { defaultProfile: sample.profile });
  const plan = task("验证跨模块业务数据一致性");
  assert.ok(plan.rules.includes("B20"));
  assert.match(plan.steps.join(" "), /validateWriteReadback/);
  assert.doesNotMatch(plan.steps.join(" "), /Robot|Sa-Token|check:bd/);
});
