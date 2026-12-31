"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { hashFile } = require("../lib/manifest");
const { collectMavenChangeEvidence, inspectChangeReadiness, checkOwnership, EVIDENCE } = require("../lib/change-readiness");
const { jar, mavenConsole, releaseNote } = require("./fixtures/change-readiness-evidence");
const springImports = [
  "org.junit.jupiter.api.Test",
  "org.junit.jupiter.api.Assertions",
  "static org.junit.jupiter.api.Assertions.*",
  "static org.assertj.core.api.Assertions.assertThat",
  "org.springframework.boot.test.context.SpringBootTest",
  "org.springframework.beans.factory.annotation.Autowired",
  "org.springframework.context.ApplicationContext",
  "org.springframework.context.annotation.AnnotationConfigApplicationContext",
  "org.springframework.boot.test.context.runner.ApplicationContextRunner",
].map(type => `import ${type};`).join("\n");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-change-readiness-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, text) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), typeof text === "string" || Buffer.isBuffer(text) ? text : JSON.stringify(text)); }
  function git(...args) { const r = spawnSync("git", args, { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; }
  write("pom.xml", "<project><modelVersion>4.0.0</modelVersion><groupId>test</groupId><artifactId>sample</artifactId><version>1.0.0</version></project>");
  git("init", "-q"); git("add", "."); git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline");
  const proof = { schemaVersion: 1, inputs: {} };
  const hash = rel => hashFile(path.join(root, rel));
  function save(refs = []) { for (const rel of refs) proof.inputs[rel] = fs.existsSync(path.join(root, rel)) ? hash(rel) : null; write(EVIDENCE, proof); }
  function execution(id, refs, extra = {}) {
    const report = `target/surefire-reports/${id}.xml`;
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
  f.write(source, `${springImports} @SpringBootTest class ContextTest { @Autowired ApplicationContext context; @Test public void verify() { assertNotNull(context.getBean(TagPrintClient.class)); } }`);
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
  f.write(source, `${springImports} @SpringBootTest class ContextTest { @Autowired ApplicationContext context; @Test public void verify() { assertNotNull(context.getBean(Client.class)); } }`);
  f.execution("spring-context", [bean, source], { executedAt: "2020-01-01T00:00:00Z" });
  assert.equal(inspectChangeReadiness(f.root).ok, false);
});
test("Spring 回执同一执行用例须把正向断言绑定到受影响真实 Bean", t => {
  const f = fixture(t), bean = "src/main/java/demo/Client.java", source = "src/test/java/example/ContextTest.java";
  f.write(bean, "package demo; @Service class Client {}");
  const caseId = { scenarios: { "spring-context": "ContextTest#verify" } };
  const check = (body, imports = "import demo.Client;", fields = "@Autowired ApplicationContext context;", contextImports = springImports) => {
    f.write(source, `${contextImports} ${imports} @SpringBootTest class ContextTest { ${fields} @Test void verify() { ${body} } }`);
    f.proof["spring-context"] = { executionRef: f.execution("spring-context", [bean, source], caseId), testRefs: [source] };
    f.save([bean]);
    return inspectChangeReadiness(f.root);
  };
  for (const body of [
    "assertThrows(BeanCreationException.class, () -> context.getBean(Client.class));",
    "assertTrue(true); context.getBean(Client.class);",
    "assertNotNull(context.getBean(Other.class)); context.getBean(Client.class);",
    "assertNull(context.getBean(Client.class));",
    "if (false) { assertNotNull(context.getBean(Client.class)); }",
    "if (skip) return; assertNotNull(context.getBean(Client.class));",
    "if (flag) { attempt(); } else return; assertNotNull(context.getBean(Client.class));",
    "Runnable deferred = () -> { assertNotNull(context.getBean(Client.class)); };",
    "assertAll(() -> assertNotNull(context.getBean(Client.class)));",
    "Client client = context.getBean(Client.class); client = fallback; assertNotNull(client);",
    "context = Mockito.mock(ApplicationContext.class); assertNotNull(context.getBean(Client.class));",
    "try (AnnotationConfigApplicationContext ctx = new AnnotationConfigApplicationContext()) { assertNotNull(ctx.getBean(Client.class)); } catch (BeansException ignored) {}",
  ]) assert.match(check(body).findings[0]?.message, /Client.*正向实例断言/, body);
  assert.match(check("assertNotNull(context.getBean(Client.class));", "import wrong.Client;").findings[0]?.message, /正向实例断言/);
  assert.match(check("assertNotNull(context.getBean(Client.class));", undefined,
    "static class ApplicationContext {} @Autowired ApplicationContext context;").findings[0]?.message, /正向实例断言/);
  assert.match(check("assertNotNull(context.getBean(Client.class));", undefined, undefined,
    springImports.replace("org.springframework.boot.test.context.SpringBootTest", "demo.SpringBootTest")).findings[0]?.message, /正向实例断言/);
  assert.match(check("assertNotNull(context.getBean(Client.class));", undefined, "@MockBean Client mock; @Autowired ApplicationContext context;").findings[0]?.message, /mock替换/);
  assert.match(check("assertNotNull(context.getBean(Client.class));", undefined,
    "@Autowired ApplicationContext context; static void assertNotNull(Object ignored) {}").findings[0]?.message, /正向实例断言/);
  assert.match(check("assertNotNull(context.getBean(Client.class));", undefined, undefined,
    springImports.replace("org.junit.jupiter.api.Test", "demo.Test")).findings[0]?.message, /正向实例断言/);
  assert.match(check("demo.Assertions.assertNotNull(context.getBean(Client.class));").findings[0]?.message, /正向实例断言/);
  for (const body of [
    "Assertions.assertNotNull(this.context.getBean(Client.class));",
    'org.junit.Assert.assertNotNull("bean", context.getBean(Client.class));',
    "assertSame(expected, context.getBean(demo.Client.class));",
    "assertInstanceOf(Client.class, context.getBean(Client.class));",
    'assertThat(context.getBean(Client.class)).as("client").isNotNull();',
    "Client client = context.getBean(Client.class); assertThat(client).isInstanceOf(Client.class);",
    "try (AnnotationConfigApplicationContext ctx = new AnnotationConfigApplicationContext(Client.class)) { assertTrue(ctx.getBean(Client.class) != null); }",
    "new ApplicationContextRunner().withUserConfiguration(Config.class).run(ctx -> { assertNotNull(ctx.getBean(Client.class)); });",
    "new org.springframework.boot.test.context.runner.ApplicationContextRunner().run(ctx -> { assertNotNull(ctx.getBean(Client.class)); });",
  ]) assert.equal(check(body).state, "evidence-consistent", body);
});
test("独立仓库构建证据要求实际下载，不接受仅本地install", t => {
  const f = fixture(t); const api = "src/main/java/demo/api/Request.java";
  f.write(api, "class Request { private String prodTaskNo; }");
  f.write("pom.xml", "<project><groupId>test</groupId><artifactId>sample</artifactId><version>1.1.0</version><dependencies><dependency><groupId>demo</groupId><artifactId>api</artifactId><version>1.1.0</version></dependency></dependencies></project>");
  const downloaded = "demo/api/1.1.0/api-1.1.0.jar";
  const artifact = `target/isolated-repo/${downloaded}`; f.write(artifact, jar);
  const log = "target/build.log"; f.write(log, mavenConsole("test", "sample", downloaded));
  f.proof["dependency-clean-build"] = { consumerPomRef: "pom.xml", requiredArtifacts: [{ coordinate: "demo:api:1.1.0", path: artifact, sha256: f.hash(artifact) }], executionRef: f.execution("dependency-clean-build", [api, "pom.xml"], { argv: ["verify", "-Dmaven.repo.local=target/isolated-repo"], artifacts: { console: { path: log, sha256: f.hash(log) } } }) }; f.save([api, "pom.xml"]);
  assert.equal(inspectChangeReadiness(f.root).ok, true);
  f.execution("dependency-clean-build", [api, "pom.xml"], { argv: ["install", "-Dmaven.repo.local=target/isolated-repo"] });
  assert.equal(inspectChangeReadiness(f.root).ok, false);
});
test("消费端独立仓库证据必须包含自己的 Maven 阶段和实际 GAV 制品", t => {
  const f = fixture(t);
  const consumer = "apps/service/pom.xml";
  f.write(consumer, "<project><groupId>test</groupId><artifactId>service</artifactId><version>1</version><dependencies><dependency><groupId>demo</groupId><artifactId>api</artifactId><version>2</version></dependency></dependencies></project>");
  const gav = "demo/api/2/api-2.jar";
  const repo = "target/isolated-repo";
  const artifact = `${repo}/${gav}`;
  const consoleRef = "target/build.log";
  const report = "apps/service/target/surefire-reports/TEST-demo.ConsumerTest.xml";
  const ref = "target/dependency-build.json";
  f.write(artifact, jar);
  f.write(report, '<testsuite><testcase classname="demo.ConsumerTest" name="readsApi"/></testsuite>');
  f.proof["dependency-clean-build"] = { consumerPomRef: consumer, executionRef: ref,
    requiredArtifacts: [{ coordinate: "demo:api:2", path: artifact, sha256: f.hash(artifact) }] };
  function check({ modifyLog = log => log, pom = consumer, path = artifact, args = ["verify", `-Dmaven.repo.local=${repo}`], junit = report, downloaded = gav } = {}) {
    f.write(consoleRef, modifyLog(mavenConsole("test", "service", downloaded, pom)));
    f.write(ref, { schemaVersion: 1, kind: "test-execution", bindingId: "change-readiness", executedAt: new Date().toISOString(),
      command: `mvn ${args.join(" ")}`, argv: args, exitCode: 0, inputs: { [consumer]: f.hash(consumer) },
      tests: { total: 1, failures: 0, errors: 0, skipped: 0 }, reports: [{ path: junit, sha256: f.hash(junit) }],
      scenarios: { "dependency-clean-build": "demo.ConsumerTest#readsApi" },
      artifacts: { console: { path: consoleRef, sha256: f.hash(consoleRef) } } });
    f.proof["dependency-clean-build"].requiredArtifacts[0].path = path;
    f.proof["dependency-clean-build"].requiredArtifacts[0].sha256 = f.hash(path);
    f.save([consumer]);
    return inspectChangeReadiness(f.root);
  }
  assert.equal(check().state, "evidence-consistent");
  assert.equal(check({ pom: "pom.xml", args: ["-f", consumer, "verify", `-Dmaven.repo.local=${repo}`] }).state, "evidence-consistent");
  assert.match(check({ pom: "apps/other/pom.xml" }).findings[0].message, /未证明消费端/);
  assert.match(check({ args: ["-pl", "unrelated", "validate", `-Dmaven.repo.local=${repo}`] }).findings[0].message, /test\/package\/verify/);
  assert.match(check({ args: ["verify", "-Dmaven.repo.local=target/missing"] }).findings[0].message, /仓库不存在/);
  assert.match(check({ downloaded: gav + ".old" }).findings[0].message, /缺少实际坐标下载记录/);
  for (const modifyLog of [
    log => log.replace("https://repo.invalid/", "file:///tmp/stale-cache/"),
    log => log.replace("surefire:3.5.4:test", "failsafe:3.5.4:integration-test"),
    log => log.replace("[INFO] BUILD SUCCESS", "[INFO] No tests to run.\n[INFO] BUILD SUCCESS"),
  ]) assert.equal(check({ modifyLog }).state, "unverified");
  assert.equal(check({ args: ["-o", "verify", `-Dmaven.repo.local=${repo}`] }).state, "unverified");
  assert.equal(check({ modifyLog: log => log + "[INFO] --- surefire:3.5.4:test @ unrelated ---\n[INFO] No tests to run.\n" }).state, "evidence-consistent");
  const foreign = "apps/other/target/surefire-reports/result.xml";
  f.write(foreign, fs.readFileSync(path.join(f.root, report), "utf8"));
  assert.match(check({ junit: foreign }).findings[0].message, /JUnit 报告须来自消费端/);
  f.write("evidence/not-a-jar.txt", "legitimate checksum over the wrong file");
  assert.match(check({ path: "evidence/not-a-jar.txt" }).findings[0].message, /实际坐标位置/);
  f.write(artifact, "plain text matching recorded hash");
  assert.match(check().findings[0].message, /不是可核对的 JAR/);
});
test("Maven 采集器组装真实当前报告、仓库制品和现有变更记录，可交给严格验收", t => {
  const f = fixture(t);
  const consumer = "pom.xml";
  f.write(consumer, "<project><groupId>test</groupId><artifactId>sample</artifactId><version>1.0.0</version><dependencies><dependency><groupId>demo</groupId><artifactId>api</artifactId><version>1.1.0</version></dependency></dependencies></project>");
  const gav = "demo/api/1.1.0/api-1.1.0.jar", repo = "target/isolated-repo";
  const start = Date.now();
  const consoleRef = "target/build.log", reportRef = "target/surefire-reports/TEST-demo.ApiTest.xml";
  f.write(consoleRef, mavenConsole("test", "sample", gav));
  f.write(reportRef, '<testsuite><testcase classname="demo.ApiTest" name="readsApi"/></testsuite>');
  f.write(`${repo}/${gav}`, jar);
  f.proof.configuration = [{ owner: "project", file: "bootstrap.yml" }];
  f.save([consumer]);
  const request = { consumerPomRef: consumer, consoleRef, reportRefs: [reportRef], caseId: "demo.ApiTest#readsApi",
    executionRef: "target/review/execution.json", requiredArtifacts: [{ coordinate: "demo:api:1.1.0" }],
    inputHashes: { [consumer]: f.hash(consumer) },
    execution: { command: "mvn verify", argv: ["verify", `-Dmaven.repo.local=${repo}`], startedAt: start, finishedAt: Date.now(), exitCode: 0 },
  };
  const before = f.hash(EVIDENCE);
  const result = collectMavenChangeEvidence(f.root, request);
  assert.equal(f.hash(EVIDENCE), before);
  assert.deepEqual(result.changeEvidence.configuration, f.proof.configuration);
  assert.equal(fs.existsSync(path.join(f.root, result.executionRef)), false);
  assert.deepEqual(result.changeEvidence["dependency-clean-build"].requiredArtifacts, [
    { coordinate: "demo:api:1.1.0", type: "jar", path: `${repo}/${gav}`, sha256: f.hash(`${repo}/${gav}`) },
  ]);
  f.write(result.executionRef, result.executionEvidence);
  f.write(EVIDENCE, result.changeEvidence);
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
  assert.throws(() => collectMavenChangeEvidence(f.root, { ...request, caseId: "demo.OtherTest#verify" }), /用例未通过/);
  assert.throws(() => collectMavenChangeEvidence(f.root, { ...request, requiredArtifacts: [{ coordinate: "demo:api:1.2.0" }] }), /消费端POM未解析到目标依赖/);
  const stale = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(f.root, consoleRef), stale, stale);
  assert.throws(() => collectMavenChangeEvidence(f.root, request), /日志不是本轮生成/);
});
const DDL_TARGETS = "<!-- wl-ddl-environments: dev=flyway@fixture-dev,sit=manual@fixture-sit -->";
const TARGET_MODES = { dev: "flyway", sit: "manual" };
function ddlFixture(t) {
  const f = fixture(t), sql = "db/migration/V2__equipment.sql";
  f.write(sql, "ALTER TABLE equipment ADD equipment_code VARCHAR(32);");
  f.write("AGENTS.md", DDL_TARGETS);
  f.write("docs/release.md", releaseNote(sql, Object.entries(TARGET_MODES)));
  f.proof.ddl = { sourceRef: "AGENTS.md", releaseNoteRef: "docs/release.md", migrationRefs: [sql], environments: [] };
  function snapshot(name, columns = ["id", "equipment_code"], targetId = `fixture-${name}`, comment) {
    const ref = `evidence/${name}.json`;
    f.write(ref, { environment: name, targetId, exportedAt: new Date().toISOString(), tables: [{ name: "equipment", columns: columns.map(name => ({ name, dbType: name === "equipment_code" ? "VARCHAR(32)" : "BIGINT", nullable: true, ...(name === "equipment_code" ? { comment } : {}) })) }] });
    f.save([ref]);
  }
  function env(name, columns) {
    f.proof.ddl.environments.push({ name, mode: TARGET_MODES[name], snapshotRef: `evidence/${name}.json` });
    snapshot(name, columns); f.save([sql, "AGENTS.md", "docs/release.md"]);
  }
  return { ...f, sql, env, snapshot };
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
test("历史环境名清单不可证明迁移模式，交换模式或复用其他库快照均阻断", t => {
  const f = ddlFixture(t); f.env("dev"); f.env("sit");
  f.write("AGENTS.md", "SIT手动执行DDL\n<!-- wl-ddl-environments: dev,sit -->"); f.save(["AGENTS.md"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /迁移模式和数据库目标标识.*未验证/);
  f.write("AGENTS.md", DDL_TARGETS); f.save(["AGENTS.md"]);
  f.proof.ddl.environments[1].mode = "flyway"; f.save();
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /环境 sit.*迁移模式.*不一致/);
  f.proof.ddl.environments[1].mode = "manual";
  f.snapshot("sit", undefined, "fixture-dev");
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /环境 sit.*快照数据库目标标识.*不匹配/);
  f.snapshot("sit");
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
});
test("DDL 不能凭临时说明缩小基线环境，发布登记必须明确环境、模式、迁移和手动负责人", t => {
  const f = ddlFixture(t);
  f.git("add", "AGENTS.md");
  f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "official environment policy");
  f.env("dev"); f.env("sit");
  const saved = [...f.proof.ddl.environments];
  f.write("evidence/local-only.md", "<!-- wl-ddl-environments: dev=flyway@fixture-dev -->");
  f.proof.ddl.sourceRef = "evidence/local-only.md";
  f.proof.ddl.environments.pop();
  f.save(["evidence/local-only.md"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /正式声明：AGENTS.md/);
  f.proof.ddl.sourceRef = "AGENTS.md";
  f.write("AGENTS.md", "<!-- wl-ddl-environments: dev=flyway@fixture-dev -->"); f.save(["AGENTS.md"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /迁移目标与受审查基线不一致/);
  const modulePom = "db/pom.xml";
  f.write(modulePom, "<project><groupId>test</groupId><artifactId>db</artifactId><version>1</version></project>");
  f.write("AGENTS.md", DDL_TARGETS);
  f.write("db/README.md", "<!-- wl-ddl-environments: dev=flyway@fixture-dev -->");
  f.proof.ddl.sourceRef = "db/README.md"; f.save(["AGENTS.md", "db/README.md"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /迁移目标与受审查基线不一致/);
  f.write("db/README.md", "Database module inherits root environment policy");
  f.proof.ddl.sourceRef = "AGENTS.md"; f.proof.ddl.environments = saved;
  f.write("docs/release.md", `device position update: ${f.sql}`); f.save(["docs/release.md"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /发布说明缺少 dev/);
  const release = releaseNote(f.sql, Object.entries(TARGET_MODES));
  f.write("docs/release.md", release.replace(" owner=fixture-dba", "")); f.save(["docs/release.md"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /发布说明缺少 sit/);
  f.write("docs/release.md", release.replace("fixture-dba", "张三")); f.save(["docs/release.md"]);
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
});
test("db snapshot-format 直接将 MySQL 查询行和旧分组导出转换为验收可读的 JSON", t => {
  const f = ddlFixture(t);
  f.env("dev"); f.env("sit");
  const bin = path.resolve(__dirname, "../bin/wl-skills-bd.js");
  const pathArgs = ["--target", f.root];
  const format = (...args) => spawnSync(process.execPath, [bin, "db", "snapshot-format", ...pathArgs, ...args], { cwd: f.root, encoding: "utf8" });
  const exportedAt = new Date().toISOString();
  for (const env of f.proof.ddl.environments) {
    const source = `evidence/${env.name}-db-export.json`;
    const column = { name: "equipment_code", dbType: "VARCHAR(32)", nullable: env.name === "dev" ? 1 : "1", comment: "设备编码" };
    f.write(source, env.name === "dev" ? [{ table: "equipment", ...column }] : [{ table: "equipment", columns: [column] }]);
    const facts = ["--environment", env.name, "--target-id", `fixture-${env.name}`, "--exported-at", exportedAt];
    const formatted = format("--snapshot", source, ...facts, "--output", env.snapshotRef);
    assert.equal(formatted.status, 0, formatted.stderr);
    const data = JSON.parse(fs.readFileSync(path.join(f.root, env.snapshotRef)));
    assert.equal(data.tables[0].columns[0].nullable, true);
    assert.equal(data.tables[0].columns[0].comment, "设备编码");
    assert.equal(data.exportedAt, exportedAt);
    assert.match(format("--snapshot", env.snapshotRef, "--environment", "something-else").stderr, /不一致/);
    assert.match(format("--snapshot", source).stderr, /实际导出的/);
    assert.match(format("--snapshot", source, ...facts, "--output", source).stderr, /与原始导出路径不同/);
    f.save([env.snapshotRef]);
  }
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
});
test("实体字段新增需绑定同表同列，注释、带引号的列和同一迁移内多列可准确对账", t => {
  const f = ddlFixture(t);
  const entity = "src/main/java/demo/Equipment.java";
  f.write(entity, 'package demo; @TableName("different_equipment") class Equipment { @TableField("equipment_code") String equipmentCode; }');
  f.env("dev"); f.env("sit"); f.save([entity]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /different_equipment\.equipment_code.*同表同列/);
  f.write(entity, 'package demo; @TableName("equipment") class Equipment { @TableField("missing_code") String equipmentCode; }');
  f.save([entity]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /equipment\.missing_code.*同表同列/);
  f.write(entity, 'package demo; @TableName(value="equipment") class Equipment { @TableField("equipment_code") String equipmentCode; }');
  f.write(f.sql, "ALTER TABLE `equipment` ADD COLUMN IF NOT EXISTS `equipment_code` VARCHAR(32) NULL COMMENT '设备; ''编码''', ADD COLUMN `id` BIGINT NULL;");
  f.save([entity, f.sql]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /环境 dev.*列注释缺失/);
  f.snapshot("dev", undefined, undefined, "设备; '编码'");
  f.snapshot("sit", undefined, undefined, "错误注释");
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /环境 sit.*列注释.*不一致/);
  f.snapshot("sit", undefined, undefined, "设备; '编码'");
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
});

test("只改 Mapper 的 WHERE 也检查新增的源表字段，现有字段可用逐环境快照证明", t => {
  const f = fixture(t), mapper = "src/main/resources/mapper/EquipmentMapper.xml";
  const query = '<mapper namespace="demo.EquipmentMapper"><select id="one">SELECT e.id FROM equipment e WHERE e.id = #{id}</select></mapper>';
  f.write(mapper, query);
  f.git("add", mapper);
  f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "existing mapper query");
  f.write(mapper, query.replace("e.id = #{id}", "e.id = #{id} AND e.equipment_code = #{code}"));
  f.write("AGENTS.md", DDL_TARGETS);
  f.write("docs/release.md", releaseNote("none", Object.entries(TARGET_MODES)));
  f.proof.ddl = { sourceRef: "AGENTS.md", releaseNoteRef: "docs/release.md", migrationRefs: [], environments: [] };
  for (const name of ["dev", "sit"]) {
    const snapshotRef = `evidence/${name}.json`;
    f.write(snapshotRef, { environment: name, targetId: `fixture-${name}`, exportedAt: new Date().toISOString(), tables: [{ name: "equipment", columns: name === "dev" ? [{ name: "equipment_code", dbType: "VARCHAR(32)", nullable: true }] : [] }] });
    f.proof.ddl.environments.push({ name, mode: TARGET_MODES[name], snapshotRef });
  }
  f.save([mapper, "AGENTS.md", "docs/release.md", "evidence/dev.json", "evidence/sit.json"]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /环境sit缺少equipment\.equipment_code/);
  f.write("evidence/sit.json", { environment: "sit", targetId: "fixture-sit", exportedAt: new Date().toISOString(), tables: [{ name: "equipment", columns: [{ name: "equipment_code", dbType: "VARCHAR(32)", nullable: true }] }] });
  f.save(["evidence/sit.json"]);
  assert.equal(inspectChangeReadiness(f.root).state, "evidence-consistent");
});

test("扩列快照不能代替非空约束阶段或回填完成", t => {
  const f = ddlFixture(t);
  f.env("dev"); f.env("sit");
  f.write(f.sql, "ALTER TABLE equipment MODIFY COLUMN equipment_code VARCHAR(32) NOT NULL COMMENT '设备编码';");
  f.save([f.sql]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /equipment\.equipment_code类型\/可空性不一致/);
  f.write(f.sql, "UPDATE equipment SET equipment_code = 'new' WHERE equipment_code IS NULL;");
  f.save([f.sql]);
  assert.match(inspectChangeReadiness(f.root).findings[0].message, /未核验的DDL或其他阶段/);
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
