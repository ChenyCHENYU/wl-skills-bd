"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const Ajv2020 = require("ajv/dist/2020");
const { validateAdapterConfig } = require("../lib/integration-adapter");

const base = path.resolve(__dirname, "../files/.wl-skills-bd");
const json = rel => JSON.parse(fs.readFileSync(path.join(base, rel), "utf8"));

test("新增配置Schema可严格编译，分发示例符合实际结构", () => {
  for (const name of ["integration-behavior", "delivery-policy", "source-documents"]) {
    const validate = new Ajv2020({ strict: true, allErrors: true }).compile(json(`schemas/${name}.schema.json`));
    assert.equal(validate(json(`${name}.example.json`)), true, JSON.stringify(validate.errors));
    assert.equal(validate({ invalid: true }), false);
  }
});

test("严格适配配置的执行策略在Schema与运行时中一致，非法值均拒绝", () => {
  const validate = new Ajv2020({ strict: true, allErrors: true }).compile(json("schemas/integration-adapters.schema.json"));
  const value = json("integration-adapters.example.json");
  value.adapters[0].qualityGate.inbound.requireExecution = true;
  value.bindings = [{ id: "example-binding", module: "example", adapterId: value.adapters[0].id, direction: "inbound", contractRef: "contracts/example.json", integrationId: "EXAMPLE",
    verification: { reportRefs: ["target/proof.json"], requiredScenarios: ["receipt-lost"], maxAgeHours: 24 } }];
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
  assert.equal(validateAdapterConfig(value).ok, true);
  for (const edit of [v => v.bindings[0].verification.maxAgeHours = 0, v => v.bindings[0].verification.reportRefs = ["../outside.json"],
    v => v.bindings[0].verification.reportRefs = ["C:\\outside.json"], v => v.adapters[0].qualityGate.inbound.requireExecution = "yes"]) {
    const bad = structuredClone(value); edit(bad);
    assert.equal(validate(bad), false);
    assert.equal(validateAdapterConfig(bad).ok, false);
  }
});
