"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const pkg = require("../package.json");
const bin = path.resolve(__dirname, "../bin/wl-skills-bd.js");

const cases = [
  ["补充接口单元测试", "matched", ["unit-test-gen"]],
  ["编写接口测试用例", "not-applicable", []],
  ["生成接口测试用例", "not-applicable", []],
  ["为订单接口生成只读回归用例，先别执行", "not-applicable", []],
  ["Generate API regression tests", "not-applicable", []],
  ["为订单接口生成 JUnit 测试用例", "matched", ["unit-test-gen"]],
  ["仅审查 Mapper 更新行数，暂时不生成测试用例", "matched", ["convention-audit-be"], "inspect"],
  ["排查后端幂等性，保存按钮点两次会重复扣库存，再验证测试覆盖", "matched", ["convention-audit-be"], "inspect"],
  ["为接口和方法编写单元测试", "matched", ["unit-test-gen"]],
  ["写单测", "matched", ["unit-test-gen"]],
  ["新增用户接口", "matched", ["service-codegen"]],
  ["不要编写接口测试用例，只检查后端代码", "matched", ["convention-audit-be"], "inspect"],
  ["旧需求写过“编写接口测试用例”，本次只新增接口", "matched", ["service-codegen"]],
  ["只解释如何编写接口测试用例，不生成代码", "not-applicable", [], "explain"],
  ["只解释如何编写接口单元测试，不生成代码", "matched", ["unit-test-gen"], "explain"],
  ["先列一个补充接口单元测试的计划，不改代码", "matched", ["unit-test-gen"], "plan"],
  ["新增用户接口并补充单元测试", "ambiguous", []],
  ["新增用户接口和补充单元测试", "ambiguous", []],
  ["修复单元测试失败", "matched", ["code-fix-be", "convention-audit-be"]],
  ["写一首诗", "not-applicable", []],
];

for (const [task, status, skills, mode] of cases) test(`公开 CLI 与协议保持测试对象边界：${task}`, () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-natural-"));
  const project = path.join(temporary, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ private: true, devDependencies: { [pkg.name]: pkg.version } }));
  const run = (args, expectedExit = 0) => {
    const result = spawnSync(process.execPath, [bin, ...args], { cwd: project, encoding: "utf8", timeout: 30000 });
    assert.equal(result.status, expectedExit, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  try {
    const request = path.join(temporary, "request.json");
    fs.writeFileSync(request, JSON.stringify({ operation: "route", projectRoot: project, task }));
    const envelope = run(["protocol", "request", "--input-file", request, "--json"]);
    assert.equal(envelope.ok, true);
    const direct = run(["route", "--input", task, "--target", project, "--json"], ["gap", "ambiguous"].includes(status) ? 2 : 0);
    for (const result of [direct, envelope.result]) {
      const decision = result.decision || result;
      assert.equal(decision.status, status);
      assert.deepEqual(decision.selectedSkills, skills);
      assert.equal(decision.action.businessWritesAuthorized, false);
      if (status === "not-applicable") assert.equal(decision.action.checksAllowed, false);
      if (mode) assert.equal(decision.action.mode, mode);
      if (["explain", "plan"].includes(mode)) assert.equal(decision.action.checksAllowed, false);
    }
    assert.equal(envelope.result.integration.packageName, pkg.name);
    assert.equal(envelope.result.integration.runId, null);
    assert.equal(fs.existsSync(path.join(project, ".wl-skills/state/bd/runs")), false);
    assert.deepEqual(fs.readdirSync(project), ["package.json"]);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});
