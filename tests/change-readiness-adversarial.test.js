"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { hashFile } = require("../lib/manifest");
const { inspectChangeReadiness, EVIDENCE } = require("../lib/change-readiness");
const { buildFilePlan, applyFilePlan } = require("../lib/file-transaction");
const { jar: fixtureJar, mavenConsole, releaseNote } = require("./fixtures/change-readiness-evidence");

const roots = [];
let scenarios = 0;
function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}
function json(root, rel, value) { return write(root, rel, JSON.stringify(value)); }
function hash(root, rel) { return hashFile(path.join(root, rel)); }
function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.strictEqual(result.status, 0, result.stderr || `git ${args.join(" ")}`);
  return result.stdout.trim();
}
function commit(root) {
  git(root, "add", ".");
  git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture snapshot");
}
function fixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wl-readiness-${name}-`));
  roots.push(root);
  git(root, "init", "-q");
  write(root, "README.md", "# Isolated readiness fixture\n");
  commit(root);
  return root;
}
function hasFinding(result, rule) { return result.findings.some(finding => finding.rule === rule); }
function caseOf(work) { work(); scenarios += 1; }

// These records deliberately model local input/report consistency. They do not
// claim that Maven, a remote repository, Spring or a database ran in this test.
function buildEvidence(root, artifact = "other:helper:4.0") {
  const [group, name, version] = artifact.split(":");
  const jar = `repo/${group.replace(/\./g, "/")}/${name}/${version}/${name}-${version}.jar`;
  write(root, jar, fixtureJar);
  const report = "target/surefire-reports/TEST-demo.MathTest.xml";
  write(root, report, '<testsuite><testcase classname="demo.MathTest" name="adds"/></testsuite>');
  write(root, "target/build.log", mavenConsole("demo", "service", jar.slice(5)));
  const inputs = { "pom.xml": hash(root, "pom.xml") };
  json(root, "target/execution.json", {
    schemaVersion: 1, kind: "test-execution", bindingId: "change-readiness",
    executedAt: new Date().toISOString(), command: "mvn -Dmaven.repo.local=repo verify",
    argv: ["mvn", "-Dmaven.repo.local=repo", "verify"], exitCode: 0, inputs,
    tests: { total: 1, failures: 0, errors: 0, skipped: 0 },
    reports: [{ path: report, sha256: hash(root, report) }],
    scenarios: { "dependency-clean-build": "demo.MathTest#adds" },
    artifacts: { console: { path: "target/build.log", sha256: hash(root, "target/build.log") } },
  });
  json(root, EVIDENCE, { schemaVersion: 1, inputs, "dependency-clean-build": {
    executionRef: "target/execution.json", consumerPomRef: "pom.xml",
    requiredArtifacts: [{ coordinate: artifact, path: jar, sha256: hash(root, jar) }],
  } });
}
function dependencyPom(apiVersion) {
  return `<project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>service</artifactId><version>1.0</version><dependencies>
<dependency><groupId>com.jhict</groupId><artifactId>wl-api-produce</artifactId><version>${apiVersion}</version></dependency>
<dependency><groupId>other</groupId><artifactId>helper</artifactId><version>4.0</version></dependency></dependencies></project>`;
}
function ddlEvidence(root, sql, type = "varchar(50)", nullable = true) {
  const migration = "db/new.sql";
  write(root, migration, sql);
  write(root, "AGENTS.md", "<!-- wl-ddl-environments: dev=manual@fixture-dev,sit=manual@fixture-sit -->\n");
  write(root, "RELEASE.md", releaseNote(migration, [["dev", "manual"], ["sit", "manual"]]));
  const environments = ["dev", "sit"].map(name => {
    const snapshotRef = `${name}-snapshot.json`;
    json(root, snapshotRef, { environment: name, targetId: `fixture-${name}`, exportedAt: new Date().toISOString(),
      tables: [{ name: "hx_cxdb1.pl_burden_rslt", columns: [{ name: "equipment_code", dbType: type, nullable }] }] });
    return { name, mode: "manual", snapshotRef };
  });
  const refs = [migration, "AGENTS.md", "RELEASE.md", ...environments.map(env => env.snapshotRef)];
  const proof = { schemaVersion: 1, inputs: Object.fromEntries(refs.map(ref => [ref, hash(root, ref)])),
    ddl: { sourceRef: "AGENTS.md", releaseNoteRef: "RELEASE.md", migrationRefs: [migration], environments } };
  json(root, EVIDENCE, proof);
  return proof;
}

try {
  caseOf(() => {
    const root = fixture("installed-env-template");
    write(root, ".wl-skills-bd/templates/config/.env.example.tmpl", "APP_PORT={{port}}\n");
    assert.strictEqual(inspectChangeReadiness(root).state, "not-affected");
    write(root, ".env.sit.example", "APP_PORT=9001\n");
    const result = inspectChangeReadiness(root);
    assert.strictEqual(result.ok, false);
    assert.deepStrictEqual(result.checks.find(check => check.id === "configuration-ownership").files, [".env.sit.example"]);
  });

  caseOf(() => {
    const root = fixture("nested");
    write(root, "service/src/main/java/demo/Plain.java", "package demo; public class Plain {}\n");
    write(root, "sibling/bootstrap.yml", "name: before\n");
    commit(root);
    write(root, "sibling/bootstrap.yml", "name: after\n");
    const projectRoot = path.join(root, "service");
    assert.strictEqual(inspectChangeReadiness(projectRoot).state, "not-affected", "兄弟项目配置不应成为本项目变更");
    write(projectRoot, "src/main/java/demo/Wired.java", "package demo; @org.springframework.stereotype.Component public class Wired {}\n");
    const result = inspectChangeReadiness(projectRoot);
    assert.strictEqual(result.ok, false);
    assert.deepStrictEqual(result.checks.find(check => check.id === "spring-context").files, ["src/main/java/demo/Wired.java"]);
    assert.strictEqual(result.checks.some(check => check.id === "configuration-ownership"), false);
  });

  caseOf(() => {
    for (const [rel, content] of [
      ["src/main/java/demo/Wired.java", "package demo; @org.springframework.stereotype.Component public class Wired {}\n"],
      ["db/new.sql", "ALTER TABLE thing ADD COLUMN added VARCHAR(50);\n"],
    ]) {
      const root = fixture("staged-deleted");
      write(root, rel, content);
      git(root, "add", rel);
      fs.unlinkSync(path.join(root, rel));
      const result = inspectChangeReadiness(root, { staged: true });
      assert.strictEqual(result.ok, false, "暂存新增文件在工作树缺失不能视为不受影响");
      assert.strictEqual(hasFinding(result, "CHANGE_EVIDENCE"), true);
    }
  });

  caseOf(() => {
    const root = fixture("staged-and-base-drift");
    const before = git(root, "rev-parse", "HEAD");
    const rel = "src/main/java/demo/Wired.java";
    const content = "package demo; @org.springframework.stereotype.Component public class Wired {}\n";
    write(root, rel, content);
    git(root, "add", rel);
    write(root, rel, content + "// unstaged change\n");
    assert.strictEqual(hasFinding(inspectChangeReadiness(root, { staged: true }), "CHANGE_EVIDENCE"), true);
    commit(root);
    write(root, rel, content + "// differs from reviewed HEAD\n");
    assert.strictEqual(hasFinding(inspectChangeReadiness(root, { base: before }), "CHANGE_EVIDENCE"), true);
  });

  caseOf(() => {
    const root = fixture("mapped-entity");
    const rel = "src/main/java/demo/Record.java";
    const source = 'package demo; public class Record { @TableField("equipment_code") private String code; public int size(){return 1;} }';
    write(root, rel, source);
    commit(root);
    write(root, rel, source.replace("return 1", "return 2"));
    const result = inspectChangeReadiness(root);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.checks.some(check => check.id === "environment-ddl"), false, "已有映射实体的方法变更不代表需要DDL");
  });

  caseOf(() => {
    const root = fixture("inherited-api");
    const pom = '<project><parent><groupId>demo</groupId><artifactId>apis</artifactId><version>1.0.0</version></parent><artifactId>demo-api</artifactId><dependencies><dependency><groupId>other</groupId><artifactId>helper</artifactId><version>2.2.22</version></dependency></dependencies></project>';
    const rel = "src/main/java/demo/api/Record.java";
    write(root, "pom.xml", pom);
    write(root, rel, "package demo.api; public class Record { private String id; }");
    commit(root);
    write(root, "pom.xml", pom.replace("2.2.22", "2.2.23"));
    write(root, rel, "package demo.api; public class Record { private String id; private String prodTaskNo; }");
    const result = inspectChangeReadiness(root);
    const version = result.findings.find(finding => finding.rule === "CHANGE_API_RELEASE_VERSION");
    assert.ok(version, "只升级无关依赖不能满足公共API版本变化要求");
    assert.ok(version.message.includes("1.0.0"), "应使用继承的项目版本");
  });

  caseOf(() => {
    const root = fixture("unrelated-artifact");
    write(root, "pom.xml", dependencyPom("1.0.0"));
    commit(root);
    write(root, "pom.xml", dependencyPom("1.1.0"));
    buildEvidence(root);
    const unrelated = inspectChangeReadiness(root);
    assert.strictEqual(unrelated.ok, false, "无关依赖的下载和JUnit不能顶替变更的API制品");
    assert.strictEqual(hasFinding(unrelated, "CHANGE_DEPENDENCY_CLEAN_BUILD"), true);
    buildEvidence(root, "com.jhict:wl-api-produce:1.1.0");
    const consistent = inspectChangeReadiness(root);
    assert.strictEqual(consistent.ok, true, "正确绑定变化坐标的本地证据应可被核对");
    assert.strictEqual(consistent.checks[0].evidenceLevel, "local-evidence-consistent");
  });

  caseOf(() => {
    const root = fixture("ddl-evidence");
    const sql = "ALTER TABLE hx_cxdb1.pl_burden_rslt ADD COLUMN equipment_code VARCHAR(50) NULL;";
    ddlEvidence(root, sql);
    const consistent = inspectChangeReadiness(root);
    assert.strictEqual(consistent.ok, true, "schema限定且逐环境结构一致的简单加列证据应通过本地核对");
    assert.strictEqual(consistent.checks[0].evidenceLevel, "local-evidence-consistent");
    ddlEvidence(root, sql, "int", false);
    assert.strictEqual(hasFinding(inspectChangeReadiness(root), "CHANGE_ENVIRONMENT_DDL"), true, "只有列名相同不代表结构已一致");
    const devOnly = ddlEvidence(root, sql);
    devOnly.ddl.environments = devOnly.ddl.environments.filter(env => env.name === "dev");
    json(root, EVIDENCE, devOnly);
    assert.strictEqual(hasFinding(inspectChangeReadiness(root), "CHANGE_ENVIRONMENT_DDL"), true, "DEV证据不能替代已声明的SIT目标环境");
    ddlEvidence(root, sql + "\nALTER TABLE important_table DROP COLUMN existing_column;");
    assert.strictEqual(hasFinding(inspectChangeReadiness(root), "CHANGE_ENVIRONMENT_DDL"), true, "一条可理解的ADD不能掩盖另一条未核对DDL");
  });

  caseOf(() => {
    const root = fixture("ownership");
    const rel = "deployment.yaml";
    const original = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: before\n";
    const changed = original.replace("before", "after");
    write(root, rel, original);
    const plan = buildFilePlan(root, rel, changed);
    assert.strictEqual(applyFilePlan(plan, { confirm: true, planHash: plan.planHash }).ok, false);
    assert.strictEqual(fs.readFileSync(path.join(root, rel), "utf8"), original, "归属未确认时预览和执行均不应改文件");
    write(root, "AUTHORIZATION.md", "Fixture owner approved this isolated deployment.yaml edit.\n");
    json(root, EVIDENCE, { schemaVersion: 1, inputs: { [rel]: hash(root, rel), "AUTHORIZATION.md": hash(root, "AUTHORIZATION.md") },
      configuration: [{ file: rel, owner: "fixture-owner", authorizationRef: "AUTHORIZATION.md" }] });
    assert.strictEqual(applyFilePlan(plan, { confirm: true, planHash: plan.planHash }).ok, false, "授权输入变化后旧计划不能复用");
    const fresh = buildFilePlan(root, rel, changed);
    assert.strictEqual(applyFilePlan(fresh, { confirm: true, planHash: fresh.planHash }).ok, true);
    assert.strictEqual(fs.readFileSync(path.join(root, rel), "utf8"), changed);
  });
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}

console.log(`✅ change-readiness adversarial：${scenarios}组隔离Git/证据/DDL/归属闭环；仅验证本地证据一致性，不证明远程发布。`);
