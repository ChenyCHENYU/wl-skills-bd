"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { hashFile } = require("../lib/manifest");
const { collectExecutionEvidence, parseJUnit, verifyExecutionEvidence } = require("../lib/execution-evidence");
const { checkScenarioTest, prepareTestSource } = require("../lib/integration-test-evidence");
const { inspectIntegrationAdapters } = require("../lib/integration-adapter");
const { runReview } = require("../lib/review");
const runtime = require("../lib/task-runtime");

function fixture(t, xml = '<testsuite><testcase classname="OrderTest" name="unknownResult"/></testsuite>') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-execution-proof-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, value) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), value); }
  write("Order.java", "class Order { void dispatch() {} }");
  write("result.xml", xml);
  const proof = { schemaVersion: 1, kind: "test-execution", bindingId: "order-in", command: "mvn test", exitCode: 0,
    executedAt: new Date().toISOString(), inputs: { "Order.java": hashFile(path.join(root, "Order.java")) },
    tests: parseJUnit(xml).tests, reports: [{ path: "result.xml", sha256: hashFile(path.join(root, "result.xml")) }],
    scenarios: { "unknown-result": "OrderTest#unknownResult" } };
  function verify(overrides = {}) { write("proof.json", JSON.stringify(proof)); return verifyExecutionEvidence(root, ["proof.json"], { bindingId: "order-in", inputRefs: ["Order.java"], requiredScenarios: ["unknown-result"], ...overrides }); }
  return { root, proof, write, verify };
}

test("通过证据绑定当前输入、真实 testcase 和必需失败场景", t => {
  const f = fixture(t);
  assert.equal(f.verify().status, "verified");
  f.write("Order.java", "class Order { void changed() {} }");
  assert.match(f.verify().errors[0].message, /输入指纹不一致/);
});

test("执行摘要、报告指纹、场景映射均不能自报通过", t => {
  const f = fixture(t);
  f.proof.tests.total = 99;
  assert.match(f.verify().errors[0].message, /摘要/);
  f.proof.tests.total = 1;
  f.proof.scenarios["unknown-result"] = "Missing#case";
  assert.match(f.verify().errors[0].message, /唯一成功用例/);
  f.proof.scenarios = {};
  assert.match(f.verify().errors[0].message, /缺少已执行场景/);
  f.write("result.xml", "<testsuite/>");
  assert.match(f.verify().errors[0].message, /报告指纹/);
});

test("同一个已执行用例不能在同一份或多份回执中为不同场景背书", t => {
  const f = fixture(t);
  const options = { bindingId: "order-in", requiredScenarios: ["unknown-result", "remote-state"] };
  f.proof.scenarios["remote-state"] = f.proof.scenarios["unknown-result"];
  assert.match(f.verify(options).errors[0].message, /复用了同一 JUnit 用例/);
  delete f.proof.scenarios["remote-state"];
  f.write("proof.json", JSON.stringify(f.proof));
  f.write("another.json", JSON.stringify({ ...f.proof, scenarios: { "remote-state": f.proof.scenarios["unknown-result"] } }));
  assert.match(verifyExecutionEvidence(f.root, ["proof.json", "another.json"], options).errors[0].message, /复用了同一 JUnit 用例/);
});

test("合法 AssertJ 参数化断言只检查比较对象和预期值，比较后的描述不能冒充行为参数", () => {
  const source = prepareTestSource(`package fixture;
  import org.junit.jupiter.params.ParameterizedTest;
  import static org.assertj.core.api.Assertions.assertThat;
  class StateTest {
    @ParameterizedTest void matches(String expected) { assertThat(provider.state()).isEqualTo(expected); }
    @ParameterizedTest void descriptionOnly(String label) { assertThat(provider.state()).isEqualTo("accepted").as(label); }
  }`);
  assert.equal(checkScenarioTest([source], "fixture.StateTest#matches(String)[1]"), true);
  assert.equal(checkScenarioTest([source], "fixture.StateTest#descriptionOnly(String)[1]"), false);
});

test("零测试、失败、跳过和过期报告不作为已验证", t => {
  for (const xml of ['<testsuite/>', '<testsuite><testcase name="failure"><failure/></testcase></testsuite>', '<testsuite><testcase name="error"><error/></testcase></testsuite>', '<testsuite><testcase name="skip"><skipped/></testcase></testsuite>']) {
    assert.equal(fixture(t, xml).verify({ requiredScenarios: [] }).status, "unverified");
  }
  const f = fixture(t);
  f.proof.executedAt = new Date(Date.now() - 25 * 3600000).toISOString();
  assert.match(f.verify().errors[0].message, /过期/);
  f.proof.executedAt = new Date(Date.now() + 120000).toISOString();
  assert.match(f.verify().errors[0].message, /未来/);
  f.proof.executedAt = new Date().toISOString();
  f.proof.exitCode = 1;
  assert.equal(f.verify().status, "unverified");
});

test("JUnit 按实际用例计数，忽略日志里的伪标签并拒绝损坏XML和实体", () => {
  assert.equal(parseJUnit('<testsuites><testsuite tests="999"><testcase classname="Order" name="ok"><system-out><![CDATA[<failure/>]]></system-out><!-- <error/> --></testcase></testsuite></testsuites>').tests.total, 1);
  assert.equal(parseJUnit('<testsuite><testcase name="ok"><system-out><![CDATA[<failure/>]]></system-out></testcase></testsuite>').tests.failures, 0);
  for (const xml of ['<!DOCTYPE testsuite [<!ENTITY x SYSTEM "file:///secret">]><testsuite/>', '<testsuite><testcase name="x"></testsuite>', '<testsuite/><testsuite/>', '<testsuite><testcase/></testsuite>', '<testsuite a="1" a="2"/>', '<testsuite><!BROKEN></testsuite>']) assert.throws(() => parseJUnit(xml));
});

test("JUnit 失败后重跑通过和非用例节点内的记录均不能作为稳定成功证据", t => {
  for (const tag of ["flakyFailure", "flakyError", "rerunFailure", "rerunError"]) {
    const f = fixture(t, `<testsuite><testcase classname="OrderTest" name="unknownResult"><${tag}/></testcase></testsuite>`);
    assert.equal(f.verify().status, "unverified", tag);
  }
  assert.throws(() => parseJUnit('<testsuite><system-out><testcase name="log"/></system-out></testsuite>'));
});

test("跨服务测试断言不可用同一结果的别名、重复调用或被改写的结果为自己背书", () => {
  const check = body => checkScenarioTest([prepareTestSource(`import org.junit.jupiter.api.Test;
    import static org.junit.jupiter.api.Assertions.*;
    import static org.assertj.core.api.Assertions.assertThat;
    class OrderTest { @Test void verify() { ${body} } }`)], "OrderTest#verify");
  for (const body of [
    "State result = provider.state(); State mirror = result; assertEquals(result, mirror);",
    "State result = provider.state(); assertThat(result).isEqualTo(result);",
    "assertThat(provider.state()).isEqualTo(provider.state());",
    "State result = provider.state(); if (retry) { result = expected; } assertEquals(expected, result);",
  ]) assert.equal(check(body), false, body);
  assert.equal(check("State result = provider.state(); State mirror = result; assertEquals(expected, mirror);"), true);
  assert.equal(check("State before = provider.state(); provider.post(); State after = provider.state(); assertNotEquals(before, after);"), true);
});

test("路径越界、重复报告、证据缺失保持未验证", t => {
  const f = fixture(t);
  f.proof.reports[0].path = "../outside.xml";
  assert.equal(f.verify().status, "unverified");
  f.proof.reports[0].path = "result.xml";
  f.proof.reports.push({ ...f.proof.reports[0] });
  assert.match(f.verify().errors[0].message, /重复引用/);
  assert.equal(verifyExecutionEvidence(f.root, [], {}).status, "unverified");
});

test("适配器严格策略真正消费执行证据，旧配置保留静态语义", t => {
  const f = fixture(t);
  const policy = { schemaVersion: 1, adapters: [{ id: "project-adapter", provider: "project", displayName: "Project adapter", contractTransports: ["http"],
    detector: { consumerAnyOf: ["Order"], testAnyOf: ["unknownResult"] },
    qualityGate: { inbound: { requiredStages: ["declared", "wired", "tested"], requireExecution: true }, outbound: { requiredStages: [] } } }],
    bindings: [{ id: "order-in", module: "order", adapterId: "project-adapter", direction: "inbound", contractRef: "contract.json", integrationId: "ORDER_IN",
      sourceRefs: ["Order.java"], testRefs: ["OrderTest.java"], verification: { reportRefs: ["proof.json"], requiredScenarios: ["unknown-result"] } }] };
  f.write("contract.json", JSON.stringify({ integrations: [{ id: "ORDER_IN", direction: "inbound", transport: "http" }] }));
  f.write("OrderTest.java", `import org.junit.jupiter.api.Test;
    import static org.junit.jupiter.api.Assertions.assertEquals;
    class OrderTest { @Test void unknownResult() { assertEquals(Status.PENDING, order.dispatch().status()); } }`);
  f.write(".wl-skills-bd/integration-adapters.json", JSON.stringify(policy));
  for (const rel of ["contract.json", "OrderTest.java", ".wl-skills-bd/integration-adapters.json"]) f.proof.inputs[rel] = hashFile(path.join(f.root, rel));
  f.write("proof.json", JSON.stringify(f.proof));
  let result = inspectIntegrationAdapters(f.root);
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  assert.equal(result.evidenceLevel, "verified-tests");
  const review = runReview(f.root);
  assert.ok(review._checkedFiles.includes("result.xml"));
  assert.ok(review._checkedFiles.includes("proof.json"));
  const handle = runtime.observation.beginExecution({ ...runtime.options(f.root, { runId: "proof-liveness" }), tool: "backend-change-review" });
  runtime.reviewFinish(handle, review);
  f.write("result.xml", '<testsuite><testcase name="changed"/></testsuite>');
  assert.equal(runtime.status(f.root, { runId: "proof-liveness" }).stale, true, "执行报告漂移必须使历史检查回执过期");
  f.proof.tests.total = 0;
  f.write("proof.json", JSON.stringify(f.proof));
  result = inspectIntegrationAdapters(f.root);
  assert.equal(result.ok, false);
  assert.equal(result.bindings[0].stages.tested, false);
  delete policy.bindings[0].verification;
  policy.adapters[0].qualityGate.inbound.requireExecution = false;
  f.write(".wl-skills-bd/integration-adapters.json", JSON.stringify(policy));
  result = inspectIntegrationAdapters(f.root);
  assert.equal(result.ok, true);
  assert.equal(result.evidenceLevel, "static-markers");
  assert.equal(result.bindings[0].verification.status, "not-requested");
  f.write("Order.java", "// Order");
  f.write("OrderTest.java", "// unknownResult");
  assert.equal(inspectIntegrationAdapters(f.root).ok, false);
});

test("采集器从本轮报告计算数量，过期文件与执行中漂移不能生成通过凭据", t => {
  const f = fixture(t);
  const options = { bindingId: "order-in", execution: { command: "fixture-runner", exitCode: 0, startedAt: Date.now() - 1000, finishedAt: Date.now() },
    inputHashes: { ...f.proof.inputs }, reportRefs: ["result.xml"], scenarios: f.proof.scenarios };
  const proof = collectExecutionEvidence(f.root, options);
  assert.equal(proof.tests.total, 1);
  f.write("collected.json", JSON.stringify(proof));
  assert.equal(verifyExecutionEvidence(f.root, ["collected.json"], { bindingId: "order-in", inputRefs: ["Order.java"] }).status, "verified");
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(f.root, "result.xml"), old, old);
  assert.throws(() => collectExecutionEvidence(f.root, options), /本轮生成/);
  f.write("Order.java", "class Changed {}");
  assert.throws(() => collectExecutionEvidence(f.root, options), /输入漂移/);
  assert.throws(() => collectExecutionEvidence(f.root, { ...options, execution: { ...options.execution, exitCode: null } }), /命令结果/);
});
