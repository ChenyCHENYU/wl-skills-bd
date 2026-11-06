"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { render } = require("../lib/template-engine");
const { parseJUnit } = require("../lib/execution-evidence");
const { collectExecutionEvidence } = require("../lib/execution-evidence");
const { inspectDeliveryAssurance, snapshotInputs } = require("../lib/delivery-assurance");

test("协议模板在Java8真实JUnit运行，并能抓住未知结果后重复发送的错误适配器", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-protocol-java-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, "src/test/java/example");
  fs.mkdirSync(sourceRoot, { recursive: true });
  const template = fs.readFileSync(path.join(__dirname, "../files/.github/templates/IntegrationProtocolContractTest.java.tmpl"), "utf8");
  fs.writeFileSync(path.join(sourceRoot, "ProtocolContractTest.java"), render(template, { variables: { packageName: "example", className: "ProtocolContractTest" } }));
  fs.writeFileSync(path.join(root, "pom.xml"), `<project><modelVersion>4.0.0</modelVersion><groupId>example</groupId><artifactId>protocol-fixture</artifactId><version>1</version>
<properties><maven.compiler.source>8</maven.compiler.source><maven.compiler.target>8</maven.compiler.target><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
<dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.10.5</version><scope>test</scope></dependency></dependencies>
<build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId><version>3.5.4</version></plugin></plugins></build></project>`);
  const policy = { schemaVersion: 1, owner: "fixture", sourceRef: "Java8-protocol-fixture", javaMajor: 8,
    requiredProfiles: [], requiredGoals: ["maven-surefire-plugin:test", "maven-compiler-plugin:testCompile"], requiredPolicies: [],
    inputRoots: ["src"], inputRefs: ["pom.xml"], executionRef: "target/delivery/execution.json" };
  fs.mkdirSync(path.join(root, ".wl-skills-bd"));
  fs.writeFileSync(path.join(root, ".wl-skills-bd/delivery-policy.json"), JSON.stringify(policy));
  function implementation(broken) {
    return `package example;
import java.math.BigDecimal;
public class AdapterTest extends ProtocolContractTest {
  protected Harness newHarness() { return new StatefulAdapter(); }
  private static final class StatefulAdapter implements Harness {
    private Fault fault = Fault.NONE;
    private Outcome outcome;
    private int reservations;
    private int effects;
    private BigDecimal applied = BigDecimal.ZERO;
    public void fault(Fault value) { fault = value; }
    public Outcome invokeSameRequest() {
      ${broken ? "" : "if (outcome != null) return outcome;"}
      reservations++;
      if (fault == Fault.PRECONDITION_REJECTED) return outcome = Outcome.REJECTED;
      if (fault == Fault.PRECONDITION_RECEIPT_LOST) return outcome = Outcome.UNKNOWN;
      effects++;
      applied = applied.add(requestedQuantity());
      return outcome = fault == Fault.EFFECT_RECEIPT_LOST ? Outcome.UNKNOWN : Outcome.DONE;
    }
    public Outcome invokeOtherOwner() { return Outcome.REJECTED; }
    public int prerequisiteCalls() { return reservations; }
    public int effectCalls() { return effects; }
    public BigDecimal requestedQuantity() { return new BigDecimal("0.010"); }
    public BigDecimal appliedQuantity() { return applied; }
  }
}`;
  }
  function mavenArgs(args) {
    return [...(process.env.WL_MAVEN_OFFLINE === "1" ? ["-o"] : []), "-B", "-Dstyle.color=never",
      "-Dmaven.compiler.source=1.8", "-Dmaven.compiler.target=1.8", "-Dmaven.compiler.compilerVersion=1.8", ...args];
  }
  function maven(args) {
    return spawnSync(process.platform === "win32" ? "mvn.cmd" : "mvn", mavenArgs(args), {
      cwd: root, encoding: "utf8", timeout: 90000, maxBuffer: 2 * 1024 * 1024,
      ...(process.platform === "win32" ? { shell: true } : {}),
    });
  }
  fs.writeFileSync(path.join(sourceRoot, "AdapterTest.java"), implementation(false));
  const inputHashes = snapshotInputs(root, policy);
  const startedAt = Date.now();
  const valid = maven(["test"]);
  const finishedAt = Date.now();
  assert.equal(valid.status, 0, `${valid.stdout}\n${valid.stderr}`);
  const report = path.join(root, "target/surefire-reports/TEST-example.AdapterTest.xml");
  assert.equal(parseJUnit(fs.readFileSync(report, "utf8")).tests.total, 5);
  fs.mkdirSync(path.join(root, "target/delivery"), { recursive: true });
  const effective = maven(["org.apache.maven.plugins:maven-help-plugin:3.5.2:effective-pom", "-Doutput=target/delivery/effective.xml"]);
  assert.equal(effective.status, 0, effective.stdout + effective.stderr);
  const profiles = maven(["org.apache.maven.plugins:maven-help-plugin:3.5.2:active-profiles"]);
  assert.equal(profiles.status, 0, profiles.stdout + profiles.stderr);
  const toolchain = maven(["-version"]);
  assert.equal(toolchain.status, 0, toolchain.stdout + toolchain.stderr);
  fs.writeFileSync(path.join(root, "target/delivery/build.log"), valid.stdout + valid.stderr);
  fs.writeFileSync(path.join(root, "target/delivery/profiles.log"), profiles.stdout + profiles.stderr);
  fs.writeFileSync(path.join(root, "target/delivery/toolchain.log"), toolchain.stdout + toolchain.stderr);
  const proof = collectExecutionEvidence(root, { bindingId: "delivery", execution: { command: ["mvn", ...mavenArgs(["test"])].join(" "), argv: mavenArgs(["test"]), exitCode: valid.status, startedAt, finishedAt },
    inputHashes, reportRefs: ["target/surefire-reports/TEST-example.AdapterTest.xml"],
    artifactRefs: { console: "target/delivery/build.log", effectivePom: "target/delivery/effective.xml", activeProfiles: "target/delivery/profiles.log", toolchain: "target/delivery/toolchain.log" } });
  fs.writeFileSync(path.join(root, policy.executionRef), JSON.stringify(proof));
  const inspected = inspectDeliveryAssurance(root);
  const compilerFacts = [...fs.readFileSync(path.join(root, "target/delivery/effective.xml"), "utf8")
    .matchAll(/<(source|target|release|maven\.compiler\.[\w.]+)>\s*([^<]+)<\//g)].map(match => `${match[1]}=${match[2]}`);
  assert.equal(inspected.ok, true, JSON.stringify({ findings: inspected.findings, compilerFacts,
    compilerLog: valid.stdout.split("\n").filter(line => /javac|Compiling/.test(line)) }));
  fs.writeFileSync(path.join(sourceRoot, "AdapterTest.java"), implementation(true));
  const broken = maven(["test"]);
  assert.notEqual(broken.status, 0, "模板必须能检出重复副作用，不能只断言非空");
  assert.match(fs.readFileSync(report, "utf8"), /failures="[1-9]/);
});
