"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { hashFile } = require("../lib/manifest");
const { parseJUnit } = require("../lib/execution-evidence");
const { inspectIntegrationAdapters, validateAdapterConfig } = require("../lib/integration-adapter");
const { evaluateQualityGate, loadQualityGate } = require("../lib/quality-gate");
const { runReview, buildReviewBaselinePlan } = require("../lib/review");
const { validateIntegrationBehavior } = require("../lib/integration-behavior");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-integration-governance-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRef = "src/main/java/com/acme/BridgeService.java";
  const testRef = "src/test/java/com/acme/BridgeTest.java";
  const policyRef = ".wl-skills-bd/quality-gate.json";
  const configRef = ".wl-skills-bd/integration-adapters.json";
  const decisionRef = "docs/integration-policy.md";
  const kinds = ["happy-path", "precondition-failure", "unknown-result", "duplicate", "remote-state", "provider-rejection"];
  const behavior = { sourceRef: decisionRef,
    steps: [{ id: "copy", operation: "copy", after: [], effect: "write", idempotency: "unknown", onUnknown: "reconcile",
      preconditions: ["required request fields"], successEvidence: ["provider result and remote state"] }],
    delivery: { mode: "direct", decisionRef, completion: "remote-confirmed" }, activation: { mode: "always-on" },
    scenarios: kinds.map(kind => ({ id: kind, kind, description: `state verified for ${kind}` })) };
  const config = { schemaVersion: 1,
    adapters: [{ id: "shared-feign", provider: "project", displayName: "Shared interface", contractTransports: ["http"],
      detector: { producerAnyOf: ["remote.copy("], testAnyOf: ["BridgeTest"] },
      qualityGate: { inbound: { requiredStages: [] }, outbound: { requiredStages: ["declared", "wired", "tested"] } } }],
    bindings: [{ id: "material-copy", module: "pl", adapterId: "shared-feign", direction: "outbound", contractRef: "contract.json", integrationId: "COPY",
      sourceRefs: [sourceRef], testRefs: [testRef], callSites: [{ file: sourceRef, method: "copy", call: "remote.copy",
        forbiddenLiteralArguments: [{ call: "item.setMachineTypeCode", index: 0 }, { call: "machine.put", index: 1 }] }],
      verification: { reportRefs: ["target/proof.json"] } }] };
  const policy = { schemaVersion: 1, baselineMode: "all", requiredIntegrationBindings: ["material-copy"] };
  function write(rel, value) {
    const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value);
  }
  function save() {
    write(policyRef, JSON.stringify(policy)); write(configRef, JSON.stringify(config));
    write("contract.json", JSON.stringify({ integrations: [{ id: "COPY", direction: "outbound", transport: "http", behavior }] }));
  }
  function source(body) {
    write(sourceRef, `package com.acme;\n/** Shared integration adapter. */\npublic class BridgeService {\nprivate RemoteApi remote;\n/** Submit one material request. */\npublic Object copy(Request request) { ${body} }\n}`);
  }
  function proof(extraRefs = [], testBody = "assertEquals(expected, provider.state());") {
    const names = behavior.scenarios.map(item => [item.id, item.id.replace(/-/g, "_")]);
    const scenarios = Object.fromEntries(names.map(([id, name]) => [id, `com.acme.BridgeTest#${name}`]));
    write(testRef, `package com.acme; import org.junit.jupiter.api.Test; import static org.junit.jupiter.api.Assertions.*;
      class BridgeTest { ${names.map(([, name]) => `@Test void ${name}() { ${testBody} }`).join("\n")} }`);
    const xml = `<testsuite>${names.map(([, name]) => `<testcase classname="com.acme.BridgeTest" name="${name}"/>`).join("")}</testsuite>`;
    write("target/junit.xml", xml);
    const refs = [policyRef, configRef, "contract.json", sourceRef, testRef, decisionRef, ...extraRefs];
    write("target/proof.json", JSON.stringify({ schemaVersion: 1, kind: "test-execution", bindingId: "material-copy", command: "fixture-runner", exitCode: 0,
      executedAt: new Date().toISOString(), inputs: Object.fromEntries(refs.map(rel => [rel, hashFile(path.join(root, rel))])),
      tests: parseJUnit(xml).tests, reports: [{ path: "target/junit.xml", sha256: hashFile(path.join(root, "target/junit.xml")) }], scenarios }));
  }
  write(decisionRef, "Use the shared interface directly; the provider owns routing decisions.");
  source("Object result = remote.copy(request); return result;"); save(); proof();
  return { root, config, policy, behavior, sourceRef, decisionRef, source, write, save, proof, inspect: options => inspectIntegrationAdapters(root, options) };
}

test("关键同步写复用已有接口即可通过，无需开关、outbox或额外锁", t => {
  const f = fixture(t);
  const result = f.inspect();
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  assert.equal(result.evidenceLevel, "verified-tests");
  assert.equal(result.bindings[0].governance.required, true);
  assert.ok(result.checkedFiles.includes(f.decisionRef));
});

test("严格集成执行拒绝空断言、重复观测和条件藏起的行为断言", t => {
  const f = fixture(t);
  for (const body of ["assertTrue(true);", "assertEquals(provider.state(), provider.state());",
    "if (false) { assertEquals(expected, provider.state()); }", "assertEquals(expected, expected);"]) {
    f.proof([], body);
    const result = f.inspect();
    assert.equal(result.bindings[0].verification.status, "unverified");
    assert.ok(result.findings.some(item => item.rule === "MQ_ADAPTER_EXECUTION" && /缺少可核对的测试源码与行为断言/.test(item.message)), body);
  }
});

test("分发的采用示例同时满足适配、治理及质量策略契约", t => {
  const example = require("../files/.wl-skills-bd/integration-governance.example.json");
  assert.equal(validateAdapterConfig(example.adapterConfig).ok, true);
  assert.deepEqual(validateIntegrationBehavior(example.integration.behavior, "$.behavior", example.integration), []);
  const f = fixture(t); f.write(".wl-skills-bd/quality-gate.json", JSON.stringify(example.qualityGate));
  assert.equal(loadQualityGate(f.root).ok, true);
});

test("关键绑定缺配置、被删除或契约降级时不能默认为未配置通过", t => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.root, ".wl-skills-bd/integration-adapters.json"));
  assert.equal(f.inspect().ok, false);
  assert.ok(f.inspect().findings.some(item => item.rule === "MQ_ADAPTER_REQUIRED"));
  f.config.bindings = []; f.save();
  assert.equal(f.inspect().ok, false);
  f.policy.requiredIntegrationBindings = []; f.save();
  assert.equal(f.inspect().ok, true, "未采用关键策略的存量配置兼容");
});

test("关键绑定必须有治理、调用点、远端状态及拒绝场景和执行证据", t => {
  const f = fixture(t);
  delete f.behavior.delivery; delete f.behavior.activation;
  f.config.bindings[0].callSites = []; f.behavior.scenarios = f.behavior.scenarios.filter(item => !["remote-state", "provider-rejection"].includes(item.kind));
  delete f.config.bindings[0].verification; f.save();
  const r = f.inspect();
  assert.equal(r.ok, false);
  assert.ok(r.findings.filter(item => item.rule === "MQ_ADAPTER_GOVERNANCE").length >= 4);
  assert.ok(r.findings.some(item => item.rule === "MQ_ADAPTER_EXECUTION"));
});

test("损坏治理数组保持结构化阻断，不抛出TypeError", t => {
  for (const [field, value] of [["steps", "invalid"], ["scenarios", {}], ["guards", "invalid"], ["guards", [null]]]) {
    const f = fixture(t); f.behavior[field] = value; f.save();
    const result = f.inspect();
    assert.equal(result.ok, false);
    assert.ok(result.findings.some(item => item.rule === "MQ_ADAPTER_GOVERNANCE"));
  }
});

test("默认开关静默跳过与固定成功返回被真实源码检查拒绝", t => {
  const f = fixture(t);
  f.source("if (!enabled) return null; return remote.copy(request);"); f.proof();
  assert.ok(f.inspect().findings.some(item => item.rule === "MQ_ADAPTER_CALLSITE" && item.reason === "early-success-return"));
  f.source('/* remote.copy(request); */ String example = "remote.copy(request)"; return 1;'); f.proof();
  assert.ok(f.inspect().findings.some(item => item.reason === "required-call-missing"));
  f.source("if (enabled) { return remote.copy(request); } return 1;"); f.proof();
  assert.ok(f.inspect().findings.some(item => item.reason === "conditional-call-unverified"));
  for (const source of ["return enabled && remote.copy(request);", "if (enabled) return remote.copy(request); return true;", "return enabled ? remote.copy(request) : null;"]) {
    f.source(source); f.proof();
    assert.ok(f.inspect().findings.some(item => item.reason === "conditional-call-unverified"), source);
  }
});

test("合法try与普通代码块不被当作可跳过远端调用的条件分支", t => {
  const f = fixture(t);
  for (const source of ["try { return remote.copy(request); } catch (RuntimeException error) { throw error; }", "{ return remote.copy(request); }", "if (request.valid()) { audit(); } return remote.copy(request);"]) {
    f.source(source); f.proof();
    assert.equal(f.inspect().ok, true, JSON.stringify(f.inspect().findings));
  }
});

test("经明确批准的无调用分支需要对应执行场景和决策文件指纹", t => {
  const f = fixture(t);
  f.source("if (request.empty()) return null; return remote.copy(request);");
  f.config.bindings[0].callSites[0].allowNoCallRef = "docs/empty-batch.md";
  f.write("docs/empty-batch.md", "Empty batch is an explicit no-op, never a completed remote write."); f.save();
  assert.ok(f.inspect().findings.some(item => item.rule === "MQ_ADAPTER_GOVERNANCE"));
  f.behavior.scenarios.push({ id: "empty-batch", kind: "no-call-approved", description: "empty input invokes remote zero times" });
  f.save(); f.proof(["docs/empty-batch.md"]);
  assert.equal(f.inspect().ok, true, JSON.stringify(f.inspect().findings));
  f.write("docs/empty-batch.md", "Changed decision");
  assert.equal(f.inspect().ok, false);
});

test("协议源文件变更使关键绑定执行证据失效", t => {
  const f = fixture(t);
  f.behavior.sourceRef = "docs/provider-protocol.md"; f.write(f.behavior.sourceRef, "Current provider contract");
  f.save(); f.proof([f.behavior.sourceRef]);
  assert.equal(f.inspect().ok, true);
  f.write(f.behavior.sourceRef, "Changed provider contract");
  assert.equal(f.inspect().ok, false);
});

test("关键绑定的必需阶段和能力缺失不能吸收为历史基线", t => {
  const f = fixture(t);
  f.config.adapters[0].detector.producerAnyOf = ["UnwiredMarker"];
  f.config.adapters[0].detector.capabilityAnyOf = { reconciliation: ["ReconciliationStore"] };
  f.config.adapters[0].qualityGate.outbound.requiredCapabilities = ["reconciliation"];
  f.save(); f.proof();
  const r = f.inspect();
  assert.equal(r.bindings[0].verification.status, "verified");
  assert.ok(r.findings.filter(item => item.rule === "MQ_ADAPTER_REQUIRED").length >= 2);
  assert.equal(buildReviewBaselinePlan(f.root).reason, "baseline-infrastructure-invalid");
  const gate = loadQualityGate(f.root).config;
  const result = evaluateQualityGate({ findings: r.findings, config: gate,
    baseline: { fingerprints: new Set(r.findings.map(item => item.fingerprint)), diagnostics: [] }, ruleCoverage: { status: "complete" } });
  assert.equal(result.ok, false);
});

test("项目声明的数据来源参数拒绝固定机台和map常量覆盖，忽略注释字符串", t => {
  const f = fixture(t);
  for (const statement of ['item.setMachineTypeCode("FIXED");', 'machine.put("workstationCode", "FIXED");', "item.setMachineTypeCode(52);"]) {
    f.source(`${statement} return remote.copy(request);`); f.proof();
    assert.ok(f.inspect().findings.some(item => item.reason === "literal-override"), statement);
  }
  f.source('item.setMachineTypeCode(request.machine()); machine.put("workstationCode", request.station()); /* item.setMachineTypeCode("FIXED") */ return remote.copy(request);'); f.proof();
  assert.equal(f.inspect().ok, true, JSON.stringify(f.inspect().findings));
});

test("无法定位、重载、越界和未绑定源码都保持阻断", t => {
  const f = fixture(t);
  f.source("return remote.copy(request);");
  f.config.bindings[0].callSites[0].method = "missing"; f.save(); f.proof();
  assert.ok(f.inspect().findings.some(item => item.reason === "method-unresolved"));
  f.config.bindings[0].callSites[0].file = "../outside.java";
  assert.equal(validateAdapterConfig(f.config).ok, false);
  f.config.bindings[0].callSites[0].file = "unregistered.java";
  assert.equal(validateAdapterConfig(f.config).ok, false);
});

test("门禁不能用旧执行证据、增量过滤或基线豁免绕过关键绑定", t => {
  const f = fixture(t);
  f.source("return 1;");
  let r = f.inspect({ changedFiles: ["unrelated.java"] });
  assert.equal(r.bindings.length, 1);
  assert.equal(r.ok, false);
  const findings = r.findings.filter(item => item.rule === "MQ_ADAPTER_CALLSITE");
  const config = loadQualityGate(f.root).config;
  config.exemptions = findings.map(item => ({ fingerprint: item.fingerprint, owner: "team", reason: "legacy baseline", approvalRef: "approved", expiresAt: "2099-01-01T00:00:00.000Z" }));
  config.blockSeverities = ["warn"];
  r = evaluateQualityGate({ findings, config, baseline: { fingerprints: new Set(findings.map(item => item.fingerprint)), diagnostics: [] }, ruleCoverage: { status: "complete" } });
  assert.equal(r.ok, false);
  assert.ok(r.blockers.length);
  assert.equal(buildReviewBaselinePlan(f.root).reason, "baseline-infrastructure-invalid");
});

test("策略非法时fail closed，完整review保留治理及调用点阻断", t => {
  const f = fixture(t);
  f.policy.requiredIntegrationBindings = ["BAD ID"]; f.save();
  assert.equal(f.inspect().ok, false);
  f.policy.requiredIntegrationBindings = ["material-copy"]; f.save();
  f.source("return 1;"); f.proof();
  const r = runReview(f.root);
  assert.equal(r.ok, false);
  assert.ok(r._allFindings.some(item => item.rule === "MQ_ADAPTER_CALLSITE"));
});
