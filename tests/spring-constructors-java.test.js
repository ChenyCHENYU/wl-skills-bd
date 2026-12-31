"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { springConstructorRisks } = require("../lib/spring-constructors");
const { collectExecutionEvidence, parseJUnit, verifyExecutionEvidence } = require("../lib/execution-evidence");
const { inspectChangeReadiness, EVIDENCE } = require("../lib/change-readiness");
const { hashFile } = require("../lib/manifest");

test("B34 agrees with real isolated Spring contexts; direct new succeeds while ambiguous bean registration fails", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-spring-constructors-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, "src/test/java/example");
  fs.mkdirSync(sourceRoot, { recursive: true });
  fs.writeFileSync(path.join(root, "pom.xml"), `<project><modelVersion>4.0.0</modelVersion><groupId>example</groupId><artifactId>bean-assembly-fixture</artifactId><version>1</version>
<properties><maven.compiler.source>8</maven.compiler.source><maven.compiler.target>8</maven.compiler.target><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
<dependencies><dependency><groupId>org.springframework</groupId><artifactId>spring-context</artifactId><version>5.3.8</version></dependency><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.10.5</version><scope>test</scope></dependency></dependencies>
<build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId><version>3.5.4</version></plugin></plugins></build></project>`);
  fs.writeFileSync(path.join(root, ".gitignore"), "target/\n");
  for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline"]]) {
    const git = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(git.status, 0, git.stderr);
  }
  const beanRef = "src/main/java/example/EvidenceClient.java";
  const beanFile = path.join(root, beanRef);
  fs.mkdirSync(path.dirname(beanFile), { recursive: true });
  fs.writeFileSync(beanFile, "package example; import org.springframework.stereotype.Component; @Component public class EvidenceClient {}\n");
  const source = `package example;
import org.springframework.stereotype.Component;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.beans.factory.BeanCreationException;
import org.springframework.beans.factory.NoSuchBeanDefinitionException;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

public class BeanAssemblyTest {
  static class Dep { }
  @Component static class Broken {
    final Dep dep;
    public Broken(Dep dep) { this.dep = dep; }
    Broken(Dep dep, int testTimeout) { this.dep = dep; }
  }
  @Component static class Fixed {
    final Dep dep;
    @Autowired public Fixed(Dep dep) { this.dep = dep; }
    Fixed(Dep dep, int testTimeout) { this.dep = dep; }
  }
  @Component static class DefaultFallback {
    final Dep dep;
    DefaultFallback() { dep = null; }
    DefaultFallback(Dep dep) { this.dep = dep; }
  }
  @Component static class Single {
    final Dep dep;
    Single(Dep dep) { this.dep = dep; }
  }
  @Test void directConstructionDoesNotExerciseContainerSelection() {
    Dep mockDependency = new Dep();
    assertSame(mockDependency, new Broken(mockDependency).dep);
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext()) {
      context.register(Dep.class, Broken.class);
      assertThrows(BeanCreationException.class, context::refresh);
    }
  }
  @Test void explicitProductionConstructorResolvesRegisteredDependency() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(Dep.class, Fixed.class)) {
      assertSame(context.getBean(Dep.class), context.getBean(Fixed.class).dep);
    }
  }
  @Test void defaultConstructorIsALegalFallback() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(Dep.class, DefaultFallback.class)) {
      assertNull(context.getBean(DefaultFallback.class).dep);
    }
  }
  @Test void singleConstructorNeedsNoAnnotation() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(Dep.class, Single.class)) {
      assertSame(context.getBean(Dep.class), context.getBean(Single.class).dep);
    }
  }
  @Test void missingComponentIsExpected() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext()) {
      context.refresh();
      assertThrows(NoSuchBeanDefinitionException.class, () -> context.getBean(EvidenceClient.class));
    }
  }
  @Test void componentIsReady() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(EvidenceClient.class)) {
      EvidenceClient component = context.getBean(EvidenceClient.class);
      assertNotNull(component);
    }
  }
}`;
  const fakeSource = `package example;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import static org.junit.jupiter.api.Assertions.*;
public class SameNameContextTest {
  static class AnnotationConfigApplicationContext {
    EvidenceClient getBean(Class<EvidenceClient> ignored) { return new EvidenceClient(); }
  }
  @Test void sameNameContextIsNotSpring() {
    AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext();
    assertNotNull(context.getBean(EvidenceClient.class));
  }
  @Test void unrelatedGreen() { assertTrue(true); }
  @Test void comparesStateToItself() {
    FakeProvider provider = new FakeProvider();
    String actual = provider.state();
    String expected = actual;
    assertEquals(expected, actual);
  }
  @ParameterizedTest
  @CsvSource({"valid, CONFIRMED", "rejected, REJECTED"})
  void checksDeliveredState(String request, String expected) {
    FakeProvider provider = new FakeProvider();
    provider.post(request);
    assertEquals(expected, provider.state());
  }
  @ParameterizedTest
  @org.junit.jupiter.params.provider.ValueSource(strings = {"expected to post", "expected to reject"})
  void labelsOnly(String scenarioLabel) {
    FakeProvider provider = new FakeProvider();
    provider.post("valid");
    assertEquals("CONFIRMED", provider.state(), scenarioLabel);
  }
  @Test void repeatedOperationDoesNotDoublePost() {
    FakeProvider provider = new FakeProvider();
    provider.post("valid");
    provider.post("valid");
    assertEquals(1, provider.posts());
  }
  @Test void retriesAfterLostAckWithoutRepeatingWrite() {
    FakeProvider provider = new FakeProvider();
    assertThrows(IllegalStateException.class, () -> provider.postAndLoseAck("valid"));
    provider.post("valid");
    assertEquals(1, provider.posts());
  }
  static class FakeProvider {
    private String state;
    private final java.util.Set<String> operations = new java.util.HashSet<>();
    void post(String request) {
      if ("valid".equals(request)) {
        operations.add(request);
        state = "CONFIRMED";
      } else state = "REJECTED";
    }
    void postAndLoseAck(String request) {
      post(request);
      throw new IllegalStateException("lost acknowledgement");
    }
    String state() { return state; }
    int posts() { return operations.size(); }
  }
}`;
  const fakeTestRef = "src/test/java/example/SameNameContextTest.java";
  fs.writeFileSync(path.join(root, fakeTestRef), fakeSource);
  const shadowTestRef = "src/test/java/example/ShadowedAssertTest.java";
  fs.writeFileSync(path.join(root, shadowTestRef), `package example;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
public class ShadowedAssertTest {
  static void assertNotNull(Object ignored) {}
  @Test void emptyAssertionAgainstRealBean() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(EvidenceClient.class)) {
      assertNotNull(context.getBean(EvidenceClient.class));
    }
  }
  static void assertEquals(Object expected, Object observed) {}
  static String observedProviderState() { return "CONFIRMED"; }
  @Test void expectedRejectionIsNotChecked() {
    assertEquals("REJECTED", observedProviderState());
  }
}`);
  const testRef = "src/test/java/example/BeanAssemblyTest.java";
  fs.writeFileSync(path.join(root, testRef), source);
  assert.deepEqual(springConstructorRisks(source).map(risk => risk.className), ["Broken"]);
  const args = [...(process.env.WL_MAVEN_OFFLINE === "1" ? ["-o"] : []), "-B", "-Dstyle.color=never",
    "-Dmaven.compiler.source=1.8", "-Dmaven.compiler.target=1.8", "-Dmaven.compiler.compilerVersion=1.8", "test"];
  const inputHashes = Object.fromEntries([beanRef, testRef, fakeTestRef, shadowTestRef].map(ref => [ref, hashFile(path.join(root, ref))]));
  const startedAt = Date.now();
  const result = spawnSync(process.platform === "win32" ? "mvn.cmd" : "mvn", args, {
    cwd: root, encoding: "utf8", timeout: 90000, maxBuffer: 2 * 1024 * 1024,
    ...(process.platform === "win32" ? { shell: true } : {}),
  });
  const finishedAt = Date.now();
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const reportRef = "target/surefire-reports/TEST-example.BeanAssemblyTest.xml";
  const fakeReportRef = "target/surefire-reports/TEST-example.SameNameContextTest.xml";
  const shadowReportRef = "target/surefire-reports/TEST-example.ShadowedAssertTest.xml";
  const report = fs.readFileSync(path.join(root, reportRef), "utf8");
  assert.match(report, /tests="6"/);
  assert.match(report, /failures="0"/);
  assert.match(report, /errors="0"/);
  const evidenceRef = "target/context-execution.json";
  fs.mkdirSync(path.dirname(path.join(root, EVIDENCE)), { recursive: true });
  fs.writeFileSync(path.join(root, EVIDENCE), JSON.stringify({ schemaVersion: 1, inputs: { [beanRef]: inputHashes[beanRef] },
    "spring-context": { executionRef: evidenceRef, testRefs: [testRef, fakeTestRef, shadowTestRef] } }));
  const readiness = (method, className = "BeanAssemblyTest") => {
    const evidence = collectExecutionEvidence(root, {
      bindingId: "change-readiness", execution: { command: `mvn ${args.join(" ")}`, argv: args, exitCode: result.status, startedAt, finishedAt },
      inputHashes, reportRefs: [reportRef, fakeReportRef, shadowReportRef], scenarios: { "spring-context": `example.${className}#${method}` },
    });
    fs.writeFileSync(path.join(root, evidenceRef), JSON.stringify(evidence));
    return inspectChangeReadiness(root);
  };
  const negative = readiness("missingComponentIsExpected");
  assert.equal(negative.checks[0]?.status, "unverified");
  assert.match(negative.findings[0]?.message, /EvidenceClient.*正向实例断言/);
  const positive = readiness("componentIsReady");
  assert.equal(positive.checks[0]?.status, "pass", JSON.stringify(positive.findings));
  assert.equal(positive.state, "evidence-consistent");
  const standIn = readiness("sameNameContextIsNotSpring", "SameNameContextTest");
  assert.equal(standIn.checks[0]?.status, "unverified");
  assert.match(standIn.findings[0]?.message, /EvidenceClient.*正向实例断言/);
  const shadowed = readiness("emptyAssertionAgainstRealBean", "ShadowedAssertTest");
  assert.equal(shadowed.checks[0]?.status, "unverified");
  assert.match(shadowed.findings[0]?.message, /EvidenceClient.*正向实例断言/);
  console.log("Spring/JUnit 实际证据对照：预期缺失、同名上下文和空断言均为未验证，真实 Bean 的正向断言通过。");
  const cases = parseJUnit(fs.readFileSync(path.join(root, fakeReportRef), "utf8")).cases;
  const parameterized = cases.filter(item => item.id.includes("#checksDeliveredState")).map(item => item.id);
  const labelsOnly = cases.filter(item => item.id.includes("#labelsOnly")).map(item => item.id);
  const unconditional = cases.find(item => item.id.endsWith("#unrelatedGreen")).id;
  assert.equal(parameterized.length, 2);
  const integrationReadiness = scenarios => {
    const proof = collectExecutionEvidence(root, { bindingId: "delivery-fixture",
      execution: { command: `mvn ${args.join(" ")}`, argv: args, exitCode: result.status, startedAt, finishedAt },
      inputHashes, reportRefs: [fakeReportRef, shadowReportRef], scenarios });
    fs.writeFileSync(path.join(root, evidenceRef), JSON.stringify(proof));
    return verifyExecutionEvidence(root, [evidenceRef], { bindingId: "delivery-fixture", testSourceRefs: [fakeTestRef, shadowTestRef],
      requiredScenarios: Object.keys(scenarios) });
  };
  assert.match(integrationReadiness({ "remote-state": unconditional, "provider-rejection": unconditional }).errors[0].message, /复用了同一 JUnit 用例/);
  assert.match(integrationReadiness({ "remote-state": unconditional }).errors[0].message, /缺少可核对的测试源码与行为断言/);
  assert.match(integrationReadiness({ "provider-rejection": "example.ShadowedAssertTest#expectedRejectionIsNotChecked" }).errors[0].message, /缺少可核对的测试源码与行为断言/);
  assert.match(integrationReadiness({ "remote-state": "example.SameNameContextTest#comparesStateToItself" }).errors[0].message, /缺少可核对的测试源码与行为断言/);
  assert.equal(labelsOnly.length, 2);
  assert.match(integrationReadiness({ "remote-state": labelsOnly[0], "provider-rejection": labelsOnly[1] }).errors[0].message, /缺少可核对的测试源码与行为断言/);
  const actual = integrationReadiness({ "remote-state": parameterized[0], "provider-rejection": parameterized[1],
    "duplicate": "example.SameNameContextTest#repeatedOperationDoesNotDoublePost",
    "unknown-result": "example.SameNameContextTest#retriesAfterLostAckWithoutRepeatingWrite" });
  assert.equal(actual.status, "verified", JSON.stringify({ parameterized, errors: actual.errors }));
  console.log("集成执行证据对照：拒绝无条件用例、同名断言空实现和仅改变消息的参数用例。两条参数化状态验证及实际重试用例通过。");
});
