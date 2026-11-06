"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { validateContract } = require("../lib/contract");
const { requiredIntegrationScenarioKinds, validateIntegrationBehavior } = require("../lib/integration-behavior");

const example = require("../files/.wl-skills-bd/integration-behavior.example.json");
function check(change, integration = { retry: { maxAttempts: 0 } }) {
  const behavior = structuredClone(example);
  change(behavior);
  return validateIntegrationBehavior(behavior, "$.behavior", integration);
}

test("多步骤、载荷、时间、归属和失败场景声明可用于真实契约", () => {
  assert.deepEqual(check(() => {}), []);
  const root = path.resolve(__dirname, "..");
  const contract = JSON.parse(fs.readFileSync(path.join(root, "files/.github/templates/examples/feature-category.contract.json")));
  contract.logicalIds = [{ id: "ORDER_ID", field: contract.fields[0].name, strategy: "business-key", sourceFields: [contract.fields[0].name], delimiter: ":", maxLength: 32,
    algorithmVersion: "v1", canonicalization: { trim: true, case: "preserve", nullToken: "~", charset: "UTF-8" } }];
  contract.errors = [{ code: "ORDER_PENDING", httpStatus: 409, message: "等待核验", owner: "project", retryable: false, operations: ["create"] }];
  contract.integrations = [{ id: "ORDER_OUT", direction: "outbound", producer: "project", consumer: "external", transport: "http", payloadVersion: "v1", contractRef: "docs/external.json",
    identityId: "ORDER_ID", orderingKey: contract.fields[0].name, retry: { maxAttempts: 0, backoff: "fixed", initialDelayMs: 0, maxDelayMs: 0 }, acknowledgement: "sync",
    deadLetter: true, replay: false, operations: ["create"], errorCodes: ["ORDER_PENDING"], behavior: structuredClone(example) }];
  const result = validateContract(contract, { projectRoot: root });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.contract.integrations[0].behavior, example);
  contract.integrations[0].behavior.steps[1].after = ["missing"];
  assert.equal(validateContract(contract, { projectRoot: root }).ok, false);
  contract.integrations[0].behavior = structuredClone(example);
  direct(contract.integrations[0].behavior);
  const governed = validateContract(contract, { projectRoot: root });
  assert.equal(governed.ok, true, JSON.stringify(governed.errors));
  assert.deepEqual(governed.contract.integrations[0].behavior.delivery, contract.integrations[0].behavior.delivery);
  assert.deepEqual(governed.contract.integrations[0].behavior.activation, { mode: "always-on" });
  contract.integrations[0].behavior.delivery.mode = "outbox";
  assert.equal(validateContract(contract, { projectRoot: root }).ok, false);
});

test("调用顺序、非幂等重试、未知结果和空前提不能混过去", () => {
  for (const change of [b => b.steps[0].after.push("consume"), b => b.steps[1].after.push("consume"), b => b.steps[1].id = "reserve",
    b => b.steps[1].onUnknown = "retry", b => b.steps[0].preconditions = []]) assert.ok(check(change).length);
  assert.ok(check(() => {}, { retry: { maxAttempts: 1 } }).some(item => /整体重试/.test(item.message)));
});

test("字节和字符容量分别判定，时区与默认业务归属必须明确", () => {
  for (const change of [b => b.payload.storageMaxBytes = 64, b => b.fields[0].maxChars = 101, b => b.time.timezone = "unknown/site",
    b => b.mappings[0].unknown = "approved-default", b => b.mappings[0].defaultValue = "invented", b => b.quantities.push({ ...b.quantities[0] })]) assert.ok(check(change).length);
  assert.deepEqual(check(b => { b.mappings[0].unknown = "approved-default"; b.mappings[0].defaultValue = "APPROVED"; b.mappings[0].approvalRef = "DECISION-123"; }), []);
});

test("场景声明缺失不能当作完整集成；旧契约不被强加新协议", () => {
  assert.deepEqual(validateIntegrationBehavior(undefined, "$.behavior"), []);
  for (const kind of ["happy-path", "precondition-failure", "unknown-result", "duplicate", "boundary", "isolation"]) {
    assert.ok(check(b => b.scenarios = b.scenarios.filter(item => item.kind !== kind)).some(item => item.message.includes(kind)));
  }
  assert.ok(check(b => b.scenarios.push({ ...b.scenarios[0] })).some(item => /场景ID重复/.test(item.message)));
  assert.ok(check(b => b.payload.unknown = true).length);
  assert.ok(validateIntegrationBehavior(null, "$.behavior").length);
});

function addScenario(behavior, kind) {
  behavior.scenarios.push({ id: `scenario-${kind}`, kind, description: `执行并核验 ${kind}` });
}

function direct(behavior) {
  behavior.delivery = { mode: "direct", decisionRef: "docs/routing-contract.md", completion: "remote-confirmed" };
  behavior.activation = { mode: "always-on" };
}

test("既有同步接口无需开关或outbox，治理字段保持可选兼容", () => {
  assert.deepEqual(check(direct), []);
  assert.deepEqual(requiredIntegrationScenarioKinds(undefined), []);
  assert.deepEqual(requiredIntegrationScenarioKinds(null), []);
  const legacy = structuredClone(example);
  assert.deepEqual(requiredIntegrationScenarioKinds(legacy), ["happy-path", "precondition-failure", "unknown-result", "duplicate", "boundary", "isolation"]);
  for (const kind of ["remote-state", "provider-rejection", "no-call-approved"]) {
    assert.deepEqual(check(b => { direct(b); addScenario(b, kind); }), []);
  }
  for (const change of [b => delete b.delivery.decisionRef, b => b.delivery.decisionRef = " ",
    b => b.delivery.mode = "auto", b => b.delivery.completion = "queued",
    b => b.activation.defaultEnabled = true,
    b => b.delivery.outbox = { driverRef: "scheduler", recoveryRef: "lease", maxLagSeconds: 60 }]) {
    assert.ok(check(b => { direct(b); change(b); }).length);
  }
});

test("outbox声明需要真实驱动、恢复时限与无新业务积压等最低场景", () => {
  const outbox = b => {
    direct(b);
    b.delivery = { mode: "outbox", decisionRef: "docs/async-requirement.md", completion: "pending-visible",
      outbox: { driverRef: "src/Dispatcher.java", recoveryRef: "src/ClaimLease.java", maxLagSeconds: 60 } };
    for (const kind of ["restart-after-commit", "restart-after-claim", "backlog-without-new-business", "completion-writeback-failure"]) addScenario(b, kind);
  };
  assert.deepEqual(check(outbox), []);
  for (const key of ["outbox", "decisionRef"]) {
    assert.ok(check(b => { outbox(b); delete b.delivery[key]; }).length);
  }
  for (const key of ["driverRef", "recoveryRef", "maxLagSeconds"]) {
    assert.ok(check(b => { outbox(b); delete b.delivery.outbox[key]; }).length);
  }
  for (const lag of [0, -1, "60", 0.5]) assert.ok(check(b => { outbox(b); b.delivery.outbox.maxLagSeconds = lag; }).length);
  for (const kind of ["restart-after-commit", "restart-after-claim", "backlog-without-new-business", "completion-writeback-failure"]) {
    const b = structuredClone(example); outbox(b);
    assert.ok(requiredIntegrationScenarioKinds(b).includes(kind));
    b.scenarios = b.scenarios.filter(item => item.kind !== kind);
    assert.ok(validateIntegrationBehavior(b, "$.behavior").some(item => item.path === "$.behavior.scenarios"));
  }
});

test("开关必须说明真实关闭结果，拒绝静默成功与默认关闭的隐藏回退", () => {
  const controlled = b => {
    direct(b);
    b.activation = { mode: "controlled", defaultEnabled: false, disabledOutcome: "visible-pause", decisionRef: "docs/approved-pause.md" };
    addScenario(b, "disabled-visible");
  };
  assert.deepEqual(check(controlled), []);
  assert.deepEqual(check(b => { controlled(b); b.activation.defaultEnabled = true; b.activation.disabledOutcome = "fallback"; }), []);
  for (const enabled of [true, false]) {
    assert.ok(check(b => { controlled(b); b.activation.defaultEnabled = enabled; b.activation.disabledOutcome = "silent-success"; }).length);
  }
  assert.ok(check(b => { controlled(b); b.activation.disabledOutcome = "fallback"; }).length);
  for (const change of [b => delete b.activation.decisionRef, b => b.activation.decisionRef = " ",
    b => delete b.activation.defaultEnabled, b => b.activation.defaultEnabled = "false",
    b => b.scenarios = b.scenarios.filter(item => item.kind !== "disabled-visible")]) {
    assert.ok(check(b => { controlled(b); change(b); }).length);
  }
});

test("调用方与提供方前置条件按事实归属，补充信息缺失不阻断原始事实", () => {
  const guard = { id: "route-ready", owner: "provider", enforcedBy: "provider", purpose: "business", onMissing: "reject", sourceRef: "docs/provider-contract.md" };
  assert.deepEqual(check(b => { direct(b); b.guards = [guard]; }), []);
  assert.ok(check(b => { direct(b); b.guards = [{ ...guard, enforcedBy: "caller" }]; }).some(item => item.path.endsWith("delegationRef")));
  assert.ok(check(b => { direct(b); b.guards = [{ ...guard, enforcedBy: "caller", onMissing: "pending" }]; }).some(item => item.path.endsWith("delegationRef")));
  assert.deepEqual(check(b => { direct(b); b.guards = [{ ...guard, enforcedBy: "caller", onMissing: "continue" }]; }), []);
  assert.deepEqual(check(b => { direct(b); b.guards = [{ ...guard, enforcedBy: "caller", delegationRef: "docs/provider-delegation.md" }]; }), []);
  assert.deepEqual(check(b => { direct(b); b.guards = [{ ...guard, enforcedBy: "caller", purpose: "validation" }]; }), []);
  for (const onMissing of ["pending", "continue"]) {
    assert.deepEqual(check(b => { direct(b); b.guards = [{ ...guard, enforcedBy: "caller", purpose: "enrichment", onMissing }]; }), []);
  }
  assert.ok(check(b => { direct(b); b.guards = [{ ...guard, purpose: "enrichment" }]; }).some(item => item.path.endsWith("onMissing")));
  assert.ok(check(b => { direct(b); b.guards = [{ ...guard }, { ...guard }]; }).some(item => item.path === "$.behavior.guards"));
  for (const change of [g => g.owner = "guessed", g => g.sourceRef = " ", g => g.delegationRef = " ", g => delete g.enforcedBy]) {
    assert.ok(check(b => { direct(b); const g = { ...guard }; change(g); b.guards = [g]; }).length);
  }
});
