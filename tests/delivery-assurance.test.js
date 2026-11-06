"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { inspectDeliveryAssurance, snapshotInputs } = require("../lib/delivery-assurance");
const { hashFile } = require("../lib/manifest");
const { parseJUnit } = require("../lib/execution-evidence");
const { evaluateQualityGate, loadQualityGate } = require("../lib/quality-gate");
const { buildReviewBaselinePlan, runReview } = require("../lib/review");
const { version } = require("../package.json");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-delivery-assurance-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, value) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), value); }
  const policy = { schemaVersion: 1, owner: "project", sourceRef: "approved-ci", javaMajor: 8, requiredProfiles: ["wl-quality"],
    requiredGoals: ["maven-surefire-plugin:test", "jacoco-maven-plugin:check"], requiredPolicies: [], inputRoots: ["src"], inputRefs: [], executionRef: "target/proof.json" };
  write("pom.xml", "<project/>");
  write("src/Order.java", "class Order {}");
  const artifacts = {
    console: '[INFO] --- surefire:3.5.4:test (test) @ fixture ---\n[INFO] --- jacoco:0.8.15:check (check) @ fixture ---\n[INFO] BUILD SUCCESS\n',
    toolchain: "Apache Maven 3.9.16\nJava version: 1.8.0_472, vendor: Eclipse Adoptium\nJava home: fixture/java8\n",
    effectivePom: "<project><build><plugins><plugin><artifactId>maven-compiler-plugin</artifactId><configuration><source>1.8</source><target>1.8</target></configuration></plugin></plugins></build></project>",
    activeProfiles: "[INFO] The following profiles are active:\n - wl-quality (source: com.example:fixture:1)\n",
  };
  const proof = { schemaVersion: 1, kind: "test-execution", bindingId: "delivery", checkerVersion: version, executedAt: new Date().toISOString(), command: "mvn verify -Pwl-quality", exitCode: 0, tests: { total: 1, failures: 0, errors: 0, skipped: 0 }, reports: [], artifacts: {} };
  function capture() {
    write(".wl-skills-bd/delivery-policy.json", JSON.stringify(policy));
    write("target/tests.xml", '<testsuite><testcase classname="OrderTest" name="success"/></testsuite>');
    proof.tests = parseJUnit(fs.readFileSync(path.join(root, "target/tests.xml"), "utf8")).tests;
    proof.reports = [{ path: "target/tests.xml", sha256: hashFile(path.join(root, "target/tests.xml")) }];
    for (const [key, content] of Object.entries(artifacts)) {
      const rel = `target/${key}.${key === "effectivePom" ? "xml" : "log"}`;
      write(rel, content); proof.artifacts[key] = { path: rel, sha256: hashFile(path.join(root, rel)) };
    }
    proof.inputs = snapshotInputs(root, policy);
    write("target/proof.json", JSON.stringify(proof));
  }
  capture();
  return { root, policy, proof, artifacts, write, capture, inspect: () => inspectDeliveryAssurance(root) };
}

test("已验证Maven目标直接形成J门回执，surefire成功不能冒充ArchUnit", t => {
  const f = fixture(t);
  f.policy.requiredGoals.push("maven-checkstyle-plugin:check", "maven-pmd-plugin:check", "spotbugs-maven-plugin:check", "spotless-maven-plugin:check");
  f.artifacts.console += ["checkstyle", "pmd", "spotbugs", "spotless"].map(goal => `[INFO] --- ${goal}:1.0:check (quality) @ fixture ---`).join("\n");
  f.capture();
  const delivery = f.inspect();
  assert.equal(delivery.ok, true, JSON.stringify(delivery.findings));
  assert.deepEqual(delivery.checks.map(check => check.id), ["J2", "J3", "J4", "J5", "J8"]);
  const result = runReview(f.root);
  const handle = require("../lib/task-runtime").observation.beginExecution({ ...require("../lib/task-runtime").options(f.root, { runId: "quality-bridge" }), tool: "backend-change-review" });
  const receipt = require("../lib/task-runtime").reviewFinish(handle, result);
  assert.deepEqual(receipt.checks.filter(check => /^J\d+$/.test(check.id)).map(check => check.id), ["J2", "J3", "J4", "J5", "J8"]);
  f.write("src/Order.java", "class Order { int drift; }");
  assert.deepEqual(f.inspect().checks, []);
});
test("证据完备的真实任务可由review收口，不能永久硬编码partial", t => {
  const f = fixture(t), runtime = require("../lib/task-runtime");
  f.write("package.json", JSON.stringify({ name: "fixture", private: true, devDependencies: { "@agile-team/wl-skills-bd": version } }));
  f.write(".gitignore", "target/\n.wl-skills/state/\n");
  for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline"]]) {
    const r = spawnSync("git", args, { cwd: f.root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr);
  }
  const selected = runtime.task(f.root, "生成单元测试", { type: "generate-tests", runId: "can-complete" });
  assert.equal(selected.runId, "can-complete");
  const review = runReview(f.root); assert.equal(review.ok, true, JSON.stringify(review.blockers));
  const handle = runtime.observation.beginExecution({ ...runtime.executionOptions(f.root, { targets: runtime.checkTargets(f.root) }), tool: "backend-change-review", readOnlyVerification: true });
  const receipt = runtime.reviewFinish(handle, review);
  assert.equal(receipt.validationStatus, "passed");
  const status = runtime.status(f.root, { runId: "can-complete" });
  assert.deepEqual(status.pendingChecks, []);
  assert.equal(status.validationStatus, "passed", JSON.stringify({ decision: status.decision, pending: status.pendingChecks, runId: status.runId, tools: status.tools.length, stale: status.stale }));
});

test("按项目策略核对目标Java、激活profile、实际目标、JUnit和完整输入", t => {
  const f = fixture(t);
  assert.equal(f.inspect().state, "evidence-consistent", JSON.stringify(f.inspect().findings));
  f.write("src/Added.java", "class Added {}");
  assert.equal(f.inspect().ok, false);
  assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_INPUTS"));
  fs.unlinkSync(path.join(f.root, "src/Added.java"));
  f.write("src/Order.java", "class Order { int changed; }");
  assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_EXECUTION"));
});

test("Maven退出0但profile不存在、目标未执行或跳过测试时仍阻断", t => {
  const f = fixture(t);
  f.artifacts.console += '[WARNING] The requested profile "wl-quality" could not be activated because it does not exist.\n';
  f.capture(); assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_MAVEN"));
  f.artifacts.console = "[INFO] BUILD SUCCESS\n";
  f.capture(); assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_GOAL"));
  f.artifacts.activeProfiles = " - another (source: fixture)";
  f.capture(); assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_PROFILE"));
  f.proof.command += " -DskipTests";
  f.capture(); assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_SKIPPED"));
});

test("Java21运行或不同编译target不能被Java8声明掩盖，独立模块可明确选17", t => {
  const f = fixture(t);
  f.artifacts.toolchain = "Java version: 21.0.12, vendor: Example";
  f.capture(); assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_JAVA"));
  f.artifacts.toolchain = "Java version: 1.8.0_472, vendor: Example";
  f.artifacts.effectivePom = "<project><properties><maven.compiler.release>17</maven.compiler.release></properties></project>";
  f.capture(); assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_TARGET"));
  f.artifacts.toolchain = "Java version: 17.0.12, vendor: Example";
  f.policy.javaMajor = 17;
  f.capture(); assert.equal(f.inspect().ok, true);
});

test("命令行覆盖POM必须有实际编译输出，不能只凭声明绕过target检查", t => {
  const f = fixture(t);
  f.artifacts.effectivePom = "<project><properties><maven.compiler.source>21</maven.compiler.source><maven.compiler.target>21</maven.compiler.target></properties></project>";
  f.proof.argv = ["-Dmaven.compiler.source=1.8", "-Dmaven.compiler.target=1.8", "test"];
  f.capture(); assert.equal(f.inspect().ok, false);
  f.artifacts.console += "[INFO] Compiling 2 source files with javac [debug target 1.8] to target/classes\n";
  f.capture(); assert.equal(f.inspect().ok, true);
  f.artifacts.console += "[INFO] Compiling 2 source files with javac [debug target 17] to target/test-classes\n";
  f.capture(); assert.equal(f.inspect().ok, false);
});

test("项目策略必须实际启用，回执版本、附件和构建产物均核对指纹", t => {
  const f = fixture(t);
  f.proof.checkerVersion = "0.0.0"; f.capture();
  assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_VERSION"));
  f.proof.checkerVersion = version;
  f.policy.requiredPolicies = ["integration-adapters"];
  f.write(".wl-skills-bd/integration-adapters.json", JSON.stringify({ schemaVersion: 1, adapters: [], bindings: [] }));
  f.capture(); assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_POLICY"));
  f.policy.requiredPolicies = []; f.policy.requireArtifact = true;
  f.capture(); assert.equal(f.inspect().ok, false);
  f.write("target/application.jar", "fixture artifact bytes");
  f.proof.artifacts.application = { path: "target/application.jar", sha256: hashFile(path.join(f.root, "target/application.jar")) };
  f.capture(); assert.equal(f.inspect().ok, true);
  f.write("target/console.log", "changed");
  assert.ok(f.inspect().findings.some(item => /附件指纹不一致/.test(item.message)));
});

test("交付检查不执行构建或部署，未启用及非法策略如实返回", t => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.root, ".wl-skills-bd/delivery-policy.json"));
  assert.equal(f.inspect().state, "not-configured");
  f.write(".wl-skills-bd/delivery-policy.json", "{invalid");
  assert.equal(f.inspect().ok, false);
  f.write(".wl-skills-bd/delivery-policy.json", JSON.stringify({ ...f.policy, requiredGoals: "jacoco:check" }));
  const invalidGoals = f.inspect();
  assert.equal(invalidGoals.state, "unverified");
  assert.ok(invalidGoals.findings.some(item => item.rule === "DELIVERY_EVIDENCE"));
  assert.deepEqual(invalidGoals.checks, []);
  f.policy.inputRefs = ["../outside"]; f.write(".wl-skills-bd/delivery-policy.json", JSON.stringify(f.policy));
  assert.equal(f.inspect().ok, false);
});

test("完整交付清单可要求已纳入Git，新增漏交文件不能通过", t => {
  const f = fixture(t);
  f.policy.requireTrackedInputs = true; f.capture();
  assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_TRACKED"));
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: f.root }).status, 0);
  assert.equal(spawnSync("git", ["add", "."], { cwd: f.root }).status, 0);
  assert.equal(f.inspect().ok, true);
  f.write("src/NewFile.java", "class NewFile {}"); f.capture();
  assert.ok(f.inspect().findings.some(item => item.rule === "DELIVERY_TRACKED"));
});

test("交付/执行证据缺口不能由历史基线或豁免冒充通过", t => {
  const f = fixture(t);
  f.artifacts.activeProfiles = ""; f.capture();
  const review = runReview(f.root);
  assert.equal(review.ok, false);
  assert.equal(review.evidence.delivery.configured, true);
  assert.equal(buildReviewBaselinePlan(f.root).reason, "baseline-infrastructure-invalid");
  const config = loadQualityGate(f.root).config;
  config.blockSeverities = ["warn"];
  config.exemptions = [{ fingerprint: "evidence", expiresAt: "2099-01-01", owner: "test", reason: "test", approvalRef: "test" }];
  const gate = evaluateQualityGate({ config, findings: [{ rule: "DELIVERY_EXECUTION", severity: "error", fingerprint: "evidence" }], baseline: { fingerprints: new Set(["evidence"]) } });
  assert.equal(gate.ok, false);
  assert.equal(gate.blockers.length, 1);
});
