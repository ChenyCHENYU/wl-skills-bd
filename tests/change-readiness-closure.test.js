"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { discoverChanges, inspectChangeReadiness, EVIDENCE } = require("../lib/change-readiness");
const { hashFile } = require("../lib/manifest");
const { jar, mavenConsole } = require("./fixtures/change-readiness-evidence");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-closure-review-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, value) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value)); };
  const git = (...args) => { const r = spawnSync("git", args, { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const commit = () => { git("add", "."); git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"); };
  git("init", "-q"); write("README.md", "Isolated source/evidence fixture"); commit();
  return { root, write, git, commit, hash: rel => hashFile(path.join(root, rel)) };
}
const pom = (artifact = "service", deps = "", parent = "") => `<project>${parent}<groupId>demo</groupId><artifactId>${artifact}</artifactId><version>1.0</version>${deps}</project>`;
const dependency = (version, type = "jar") => `<dependency><groupId>demo</groupId><artifactId>platform</artifactId><version>${version}</version><type>${type}</type></dependency>`;
function artifactEvidence(f, coordinate = "demo:platform:2.0", type = "pom") {
  const [group, artifact, version] = coordinate.split(":");
  const downloaded = `${group.replace(/\./g, "/")}/${artifact}/${version}/${artifact}-${version}.${type}`;
  const artifactRef = `target/isolated-repo/${downloaded}`;
  f.write(artifactRef, type === "pom" ? `<project><groupId>${group}</groupId><artifactId>${artifact}</artifactId><version>${version}</version></project>` : jar);
  f.write("target/console.log", mavenConsole("demo", "service", downloaded));
  const report = "target/surefire-reports/result.xml";
  f.write(report, '<testsuite><testcase classname="FixtureTest" name="verify"/></testsuite>');
  const inputs = { "pom.xml": f.hash("pom.xml") };
  f.write("target/execution.json", { schemaVersion: 1, kind: "test-execution", bindingId: "change-readiness", executedAt: new Date().toISOString(), command: "mvn verify", argv: ["verify", "-Dmaven.repo.local=target/isolated-repo"], exitCode: 0, inputs,
    tests: { total: 1, failures: 0, errors: 0, skipped: 0 }, reports: [{ path: report, sha256: f.hash(report) }], scenarios: { "dependency-clean-build": "FixtureTest#verify" }, artifacts: { console: { path: "target/console.log", sha256: f.hash("target/console.log") } } });
  f.write(EVIDENCE, { schemaVersion: 1, inputs, "dependency-clean-build": { consumerPomRef: "pom.xml", executionRef: "target/execution.json", requiredArtifacts: [{ coordinate, type, path: artifactRef, sha256: f.hash(artifactRef) }] } });
  return artifactRef;
}

test("普通方法实现、注释不强迫新增Spring启动证据；构造器/注入变化仍要求", t => {
  const f = fixture(t), ref = "src/main/java/demo/Bean.java";
  const source = "import org.springframework.stereotype.Service; @Service public class Bean { Bean(String input) {} public int count(){return 1;} }";
  f.write(ref, source); f.commit();
  f.write(ref, source.replace("return 1", "return 2") + "// updated explanation\n");
  assert.equal(inspectChangeReadiness(f.root).state, "not-affected");
  f.write(ref, source.replace("Bean(String input) {}", "Bean(String input) {} Bean(int count) {}"));
  assert.ok(inspectChangeReadiness(f.root).checks.some(check => check.id === "spring-context" && check.status === "unverified"));
});
test("隐式public接口方法变化不能漏掉同release变更", t => {
  const f = fixture(t), ref = "src/main/java/demo/api/Contract.java";
  f.write("pom.xml", pom("demo-api")); f.write(ref, "package demo.api; public interface Contract { String id(); }"); f.commit();
  f.write(ref, "package demo.api; public interface Contract { String id(); String prodTaskNo(); }");
  assert.ok(inspectChangeReadiness(f.root).findings.some(finding => finding.rule === "CHANGE_API_RELEASE_VERSION"));
});
test("按模块的 Maven 坐标识别公共契约，目录名和 package 结构不应漏掉 API 或误伤普通工程", t => {
  const f = fixture(t), ref = "library/src/main/java/demo/payload/Order.java";
  f.write("library/pom.xml", pom("demo-api"));
  f.write(ref, "package demo.payload; public class Order { public String getId(){ return id; } }");
  f.commit();
  f.write(ref, "package demo.payload; public class Order { public String getId(){ return id; } public String getProdTaskNo(){ return number; } }");
  const result = inspectChangeReadiness(f.root);
  assert.ok(result.findings.some(item => item.rule === "CHANGE_API_RELEASE_VERSION"));
  assert.ok(result.checks.some(item => item.id === "dependency-clean-build"));
  f.write("library/pom.xml", pom("ordinary-service"));
  f.write("library/src/main/java/demo/dto/Message.java", "public class Message { private String name; }");
  f.write("gradle/src/main/java/demo/api/Contract.java", "public interface Contract { int amount(); }");
  assert.equal(inspectChangeReadiness(f.root).state, "not-affected");
});

test("迁移按可执行语句识别，忽略 SQL 注释和普通字符串，识别可执行注释、语句间注释与重命名", t => {
  const f = fixture(t);
  const migration = "db/schema.sql";
  for (const sql of [
    "/*!80000 ALTER TABLE orders ADD COLUMN product_id BIGINT */;",
    "ALTER/**/TABLE orders ADD COLUMN product_id BIGINT;",
    "RENAME TABLE orders TO orders_v2;",
    "TRUNCATE TABLE orders;",
  ]) {
    f.write(migration, sql);
    const result = inspectChangeReadiness(f.root);
    assert.ok(result.checks.some(item => item.id === "environment-ddl"), sql);
  }
  f.write(migration, "SELECT 'ALTER TABLE items ADD product_id INT'; -- DROP TABLE items");
  assert.equal(inspectChangeReadiness(f.root).state, "not-affected");
});

test("装配注解字符串中的空格具有含义，不能当排版忽略", t => {
  const f = fixture(t), ref = "src/main/java/demo/Bean.java";
  f.write(ref, 'import org.springframework.stereotype.Service; @Service("bean one") public class Bean {}'); f.commit();
  f.write(ref, 'import org.springframework.stereotype.Service; @Service("beanone") public class Bean {}');
  assert.ok(inspectChangeReadiness(f.root).checks.some(check => check.id === "spring-context"));
});
test("API的私有辅助方法实现/签名变更不误判公共接口发布", t => {
  const f = fixture(t), ref = "src/main/java/demo/api/Contract.java";
  f.write("pom.xml", pom("demo-api")); f.write(ref, "package demo.api; public class Contract { public String id(){ return helper(); } private String helper(){return null;} }"); f.commit();
  f.write(ref, "package demo.api; public class Contract { public String id(){ return helper(1); } private String helper(int count){return null;} }");
  assert.equal(inspectChangeReadiness(f.root).state, "not-affected");
});
test("BOM和dependencyManagement版本变化不能当不受影响，正确POM制品证据可闭环", t => {
  const f = fixture(t);
  const managed = version => `<dependencyManagement><dependencies>${dependency(version, "pom").replace("</dependency>", "<scope>import</scope></dependency>")}</dependencies></dependencyManagement>`;
  f.write("pom.xml", pom("service", managed("1.0"))); f.commit();
  f.write("pom.xml", pom("service", managed("2.0")));
  assert.equal(inspectChangeReadiness(f.root).ok, false);
  const artifactRef = artifactEvidence(f);
  const verified = inspectChangeReadiness(f.root);
  assert.equal(verified.state, "evidence-consistent", JSON.stringify(verified.findings));
  f.write(artifactRef, "changed cached artifact");
  assert.equal(inspectChangeReadiness(f.root).ok, false);
});
test("父POM变化沿用同一制品证据，不新增第二种登记；未知属性版本保持未验证", t => {
  const f = fixture(t);
  const parent = version => `<parent><groupId>demo</groupId><artifactId>platform</artifactId><version>${version}</version></parent>`;
  f.write("pom.xml", pom("service", "", parent("1.0"))); f.commit();
  f.write("pom.xml", pom("service", "", parent("2.0")));
  assert.equal(inspectChangeReadiness(f.root).ok, false);
  artifactEvidence(f);
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
  f.write("pom.xml", pom("service", `<dependencies>${dependency("${unknownVersion}")}</dependencies>`));
  assert.equal(inspectChangeReadiness(f.root).state, "unverified");
});
test("删除高风险Java/DDL不能跳过检查，改名展开删除+新增", t => {
  const f = fixture(t), bean = "src/main/java/demo/Bean.java", ddl = "db/V1.sql";
  f.write(bean, "@Component public class Bean {}"); f.write(ddl, "ALTER TABLE equipment ADD code VARCHAR(32);"); f.commit();
  fs.renameSync(path.join(f.root, bean), path.join(f.root, "src/main/java/demo/Renamed.java")); fs.unlinkSync(path.join(f.root, ddl));
  const discovery = discoverChanges(f.root), result = inspectChangeReadiness(f.root, { changeSet: discovery });
  assert.deepEqual(discovery.deletedFiles.sort(), [ddl, bean].sort());
  assert.equal(result.ok, false);
  assert.ok(result.findings.filter(finding => finding.rule === "CHANGE_DELETED_SOURCE").length >= 2);
  assert.equal(result.checkedFiles.some(ref => [bean, ddl].includes(ref)), false);
});
test("删除配置的授权可验证，但不伪造已读取不存在文件的回执", t => {
  const f = fixture(t), ref = "bootstrap.yml";
  f.write(ref, "server:\n  port: 8080\n"); f.commit(); fs.unlinkSync(path.join(f.root, ref));
  f.write("AUTH.md", "Fixture operations authorizes removing this bootstrap.");
  f.write(EVIDENCE, { schemaVersion: 1, inputs: { [ref]: null, "AUTH.md": f.hash("AUTH.md") }, configuration: [{ file: ref, owner: "fixture-operations", authorizationRef: "AUTH.md" }] });
  const result = inspectChangeReadiness(f.root);
  assert.equal(result.state, "evidence-consistent"); assert.ok(result.deletedFiles.includes(ref)); assert.ok(!result.checkedFiles.includes(ref));
  for (const checked of result.checkedFiles) assert.ok(fs.statSync(path.join(f.root, checked)).isFile());
});
test("分支审查与旧源码使用相同merge-base，不能拿另一分支尖端当旧版本", t => {
  const f = fixture(t), ref = "src/main/java/demo/api/Contract.java";
  f.write("pom.xml", pom("demo-api")); f.write(ref, "package demo.api; public interface Contract { String id(); }"); f.commit();
  const common = f.git("rev-parse", "HEAD"); f.git("checkout", "-qb", "target-base");
  f.write(ref, "package demo.api; public interface Contract { String id(); String prodTaskNo(); }"); f.commit();
  f.git("checkout", "-qb", "feature", common); f.write(ref, "package demo.api; public interface Contract { String id(); String prodTaskNo(); }"); f.write("feature.md", "Independent branch history"); f.commit();
  const discovery = discoverChanges(f.root, { base: "target-base" });
  assert.equal(discovery.previousRef, common);
  const result = inspectChangeReadiness(f.root, { base: "target-base", changeSet: discovery });
  assert.ok(result.findings.some(finding => finding.rule === "CHANGE_API_RELEASE_VERSION"));
});
test("显式文件清单不制造Git基线存在的假象", t => {
  const f = fixture(t); fs.rmSync(path.join(f.root, ".git"), { recursive: true });
  f.write("src/main/java/Plain.java", "class Plain {}");
  const discovery = discoverChanges(f.root, { changedFiles: ["src/main/java/Plain.java"] });
  assert.equal(discovery.observed, false); assert.equal(discovery.mode, "explicit");
  assert.equal(inspectChangeReadiness(f.root, { changedFiles: discovery.files, changeSet: discovery }).state, "unverified");
});
