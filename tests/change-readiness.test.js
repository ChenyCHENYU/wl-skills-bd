"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { hashFile } = require("../lib/manifest");
const { inspectChangeReadiness, checkOwnership, EVIDENCE } = require("../lib/change-readiness");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-change-readiness-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, text) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), typeof text === "string" ? text : JSON.stringify(text)); }
  function git(...args) { const r = spawnSync("git", args, { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; }
  write("pom.xml", "<project><modelVersion>4.0.0</modelVersion><groupId>test</groupId><artifactId>sample</artifactId><version>1.0.0</version></project>");
  git("init", "-q"); git("add", "."); git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline");
  const proof = { schemaVersion: 1, inputs: {} };
  const hash = rel => hashFile(path.join(root, rel));
  function save(refs = []) { for (const rel of refs) proof.inputs[rel] = fs.existsSync(path.join(root, rel)) ? hash(rel) : null; write(EVIDENCE, proof); }
  function execution(id, refs, extra = {}) {
    const report = `target/${id}.xml`;
    write(report, '<testsuite><testcase classname="ContextTest" name="verify"/></testsuite>');
    const record = { schemaVersion: 1, kind: "test-execution", bindingId: "change-readiness", executedAt: new Date().toISOString(), command: "mvn test", exitCode: 0,
      inputs: Object.fromEntries(refs.map(rel => [rel, hash(rel)])), tests: { total: 1, failures: 0, errors: 0, skipped: 0 }, reports: [{ path: report, sha256: hash(report) }], scenarios: { [id]: "ContextTest#verify" }, ...extra };
    write(`target/${id}.json`, record);
    return `target/${id}.json`;
  }
  return { root, write, git, hash, proof, save, execution };
}
test("变更无关时不强迫加证据；无Git只说明变更未验证", t => {
  const f = fixture(t); f.write("docs/readme.md", "documentation");
  assert.equal(inspectChangeReadiness(f.root).state, "not-affected");
  fs.rmSync(path.join(f.root, ".git"), { recursive: true });
  assert.equal(inspectChangeReadiness(f.root).state, "unverified");
});
test("新增真实Bean缺上下文证据时阻断，mock成功不能消项", t => {
  const f = fixture(t); const bean = "src/main/java/demo/TagPrintClient.java";
  f.write(bean, "@Component class TagPrintClient { TagPrintClient(String a) {} TagPrintClient(int b) {} }");
  let result = inspectChangeReadiness(f.root);
  assert.ok(result.findings.some(item => item.rule === "CHANGE_SPRING_CONTEXT"));
  const source = "src/test/java/demo/ContextTest.java";
  f.write(source, "class ContextTest { @Mock TagPrintClient client; }");
  f.proof["spring-context"] = { executionRef: f.execution("spring-context", [bean, source]), testRefs: [source] };
  f.save([bean]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /mock/);
  f.write(source, "@SpringBootTest class ContextTest { @Test public void verify() { assertNotNull(context.getBean(TagPrintClient.class)); } }");
  f.proof["spring-context"].executionRef = f.execution("spring-context", [bean, source]); f.save([bean]);
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
  f.write(bean, "@Component class TagPrintClient { TagPrintClient() {} }");
  assert.equal(inspectChangeReadiness(f.root).ok, false);
});
test("上下文中被MockBean替换的对象、失败或过期报告不能证明装配", t => {
  const f = fixture(t); const bean = "src/main/java/demo/Client.java", source = "src/test/java/demo/ContextTest.java";
  f.write(bean, "@Service class Client {}"); f.write(source, "@SpringBootTest class ContextTest { @MockBean Client client; }");
  f.proof["spring-context"] = { executionRef: f.execution("spring-context", [bean, source]), testRefs: [source] }; f.save([bean]);
  assert.equal(inspectChangeReadiness(f.root).ok, false);
  f.write(source, "@SpringBootTest class ContextTest { @Test public void verify() { assertNotNull(context.getBean(Client.class)); } }");
  f.execution("spring-context", [bean, source], { executedAt: "2020-01-01T00:00:00Z" });
  assert.equal(inspectChangeReadiness(f.root).ok, false);
});
test("独立仓库构建证据要求实际下载，不接受仅本地install", t => {
  const f = fixture(t); const api = "src/main/java/demo/api/Request.java";
  f.write(api, "class Request { private String prodTaskNo; }");
  f.write("pom.xml", "<project><groupId>test</groupId><artifactId>sample</artifactId><version>1.1.0</version><dependencies><dependency><groupId>demo</groupId><artifactId>api</artifactId><version>1.1.0</version></dependency></dependencies></project>");
  f.write("target/api.jar", "PK synthetic fixture artifact");
  const log = "target/build.log"; f.write(log, "Downloaded from releases: https://repo.invalid/demo/api/1.1.0/api-1.1.0.jar (100 bytes)\nBUILD SUCCESS");
  f.proof["dependency-clean-build"] = { consumerPomRef: "pom.xml", requiredArtifacts: [{ coordinate: "demo:api:1.1.0", path: "target/api.jar", sha256: f.hash("target/api.jar") }], executionRef: f.execution("dependency-clean-build", [api, "pom.xml"], { argv: ["verify", "-Dmaven.repo.local=target/isolated-repo"], artifacts: { console: { path: log, sha256: f.hash(log) } } }) }; f.save([api, "pom.xml"]);
  assert.equal(inspectChangeReadiness(f.root).ok, true);
  f.execution("dependency-clean-build", [api, "pom.xml"], { argv: ["install", "-Dmaven.repo.local=target/isolated-repo"] });
  assert.equal(inspectChangeReadiness(f.root).ok, false);
});
function ddlFixture(t) {
  const f = fixture(t), sql = "db/migration/V2__equipment.sql";
  f.write(sql, "ALTER TABLE equipment ADD equipment_code VARCHAR(32);");
  f.write("AGENTS.md", "SIT手动执行DDL\n<!-- wl-ddl-environments: dev,sit -->");
  f.write("docs/release.md", `dev sit manual: ${sql}`);
  f.proof.ddl = { sourceRef: "AGENTS.md", releaseNoteRef: "docs/release.md", migrationRefs: [sql], environments: [] };
  function env(name, columns = ["id", "equipment_code"]) {
    const ref = `evidence/${name}.json`; f.write(ref, { environment: name, exportedAt: new Date().toISOString(), tables: [{ name: "equipment", columns: columns.map(name => ({ name, dbType: name === "equipment_code" ? "VARCHAR(32)" : "BIGINT", nullable: true })) }] });
    f.proof.ddl.environments.push({ name, mode: "manual", snapshotRef: ref }); f.save([sql, ref, "AGENTS.md", "docs/release.md"]);
  }
  return { ...f, sql, env };
}
test("Flyway文件与DEV通过不能代替SIT结构证据", t => {
  const f = ddlFixture(t); f.env("dev");
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /缺少任一环境/);
  f.env("sit", ["id"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /环境sit缺少equipment.equipment_code/);
});
test("逐环境快照、环境模式和发布DDL清单核对；结构漂移重新阻断", t => {
  const f = ddlFixture(t); f.env("dev"); f.env("sit");
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
  f.write("evidence/sit.json", { environment: "dev", exportedAt: new Date().toISOString(), tables: [{ name: "equipment", columns: ["equipment_code"] }] }); f.save(["evidence/sit.json"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /环境不匹配/);
});
test("运维文件默认只读，授权来源和原文件指纹必须明确且未漂移", t => {
  const f = fixture(t), config = "src/main/resources/bootstrap.yml";
  f.write(config, "server:\n  port: 8080\n");
  assert.equal(checkOwnership(f.root, [config]).ok, false);
  f.write("docs/authorization.md", "运维负责人确认本次bootstrap调整");
  f.proof.configuration = [{ file: config, owner: "operations", authorizationRef: "docs/authorization.md" }];
  f.save([config, "docs/authorization.md"]);
  assert.equal(checkOwnership(f.root, [config]).ok, true);
  const planEngine = require("../lib/file-transaction");
  const plan = planEngine.buildFilePlan(f.root, config, "server:\n  port: 8081\n");
  f.proof.configuration[0].owner = "other"; f.save();
  assert.equal(planEngine.applyFilePlan(plan, { confirm: true, planHash: plan.planHash }).reason, "ownership-changed-replan-required");
  assert.match(fs.readFileSync(path.join(f.root, config), "utf8"), /8080/);
});
test("配置修复公开apply默认不能写未确认归属的bootstrap", t => {
  const f = fixture(t), config = "src/main/resources/bootstrap.yml";
  f.write(config, "spring:\n  datasource:\n    password: fixture-secret\n");
  const engine = require("../lib/config-fix"); const plan = engine.buildFixPlan(f.root);
  assert.ok(plan.actions.length);
  const result = engine.applyFixPlan(plan, { confirm: true, planHash: plan.planHash });
  assert.equal(result.reason, "configuration-ownership-unverified");
  assert.match(fs.readFileSync(path.join(f.root, config), "utf8"), /fixture-secret/);
});
test("公开CLI validate与同runId状态真实记录交付缺口", t => {
  const f = ddlFixture(t);
  const bin = path.resolve(__dirname, "../bin/wl-skills-bd.js");
  const result = spawnSync(process.execPath, [bin, "validate", "--target", f.root, "--rules", "B34", "--json", "--run-id", "change-fixture"], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.ok(output.issues.some(item => item.rule === "CHANGE_ENVIRONMENT_DDL"));
  const state = require("../lib/task-runtime").status(f.root, { runId: "change-fixture" });
  assert.notEqual(state.validationStatus, "passed");
});
