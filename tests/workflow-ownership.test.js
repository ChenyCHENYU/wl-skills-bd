"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const pkg = require("../package.json");
const cli = path.resolve(__dirname, "../bin/wl-skills-bd.js");
const cases = [
  ["前端已经写好api.md，请评审字段、方法、路径和权限，整理成后端契约", "matched", ["api-design-be"]],
  ["请 review 前端 api.md，重点核对分页字段和鉴权", "matched", ["api-design-be"]],
  ["给入库接口设计请求DTO和返回结构，暂不落代码", "matched", ["api-design-be"]],
  ["检查当前Java改动的规范、潜在空指针和租户风险，给出可定位的问题", "matched", ["convention-audit-be"]],
  ["请审查本次Java代码质量，不用生成单元测试", "matched", ["convention-audit-be"]],
  ["为这个订单服务补单元测试，重点覆盖租户隔离和失败分支", "matched", ["unit-test-gen"]],
  ["补一组拒绝重复提交的单元测试，数据写失败只是预期分支", "matched", ["unit-test-gen"]],
  ["采购成功后需要通过现有平台MQ封装发事件，请检查并补齐接线", "matched", ["integration-adapter-be"]],
  ["开始改采购模块前，先建立服务、接口、表和一跳依赖的目录快照", "matched", ["project-context-governance"]],
  ["这个表再加一个审批时间字段，还要写迁移脚本", "matched", ["entity-codegen", "mapper-xml-gen", "db-migration"]],
  ["这个批量删除接口不能误删全表，还需要限流和幂等，请做数据安全审计", "matched", ["data-safety"]],
  ["按订单契约输出 Entity 与 VO", "needs-context", ["entity-codegen"]],
  ["采购分页需要动态筛选和批量ID查询，请生成对应MyBatis XML与接口", "needs-context", ["mapper-xml-gen"]],
  ["为已确认的采购契约准备建表和升级DDL，只预览不要连接生产库", "needs-context", ["db-migration"]],
  ["按确认的采购契约生成控制器和服务，不要额外加空接口层", "needs-context", ["service-codegen"]],
  ["新增用户接口并补充单元测试", "ambiguous", []],
  ["评审接口并修复空指针问题", "ambiguous", []],
  ["现有XML缺少批量查询，生成Mapper XML并补单测", "ambiguous", []],
];
for (const [task, status, selected] of cases) test(`职责对象优先于输入中症状或泛动作：${task}`, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-be-workflow-"));
  try {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ private: true, devDependencies: { [pkg.name]: pkg.version } }));
    fs.mkdirSync(path.join(root, "src/main/java"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/main/java/OrderService.java"), "class OrderService {}\n");
    const input = path.join(root, "request.json");
    fs.writeFileSync(input, JSON.stringify({ operation: "route", projectRoot: root, task, targets: ["src/main/java/OrderService.java"] }));
    const result = spawnSync(process.execPath, [cli, "protocol", "request", "--input-file", input, "--json"], { cwd: root, encoding: "utf8", timeout: 30000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const envelope = JSON.parse(result.stdout);
    const decision = envelope.result.decision;
    assert.equal(decision.status, status, JSON.stringify(decision.candidates));
    assert.deepEqual(decision.selectedSkills, selected);
    assert.deepEqual(decision.skillDetails.map(item => item.id), selected);
    assert.ok(decision.skillDetails.every(item => /[\u3400-\u9fff]/u.test(item.name)));
    assert.equal(decision.action.businessWritesAuthorized, false);
    assert.equal(envelope.result.executionStatus, "not-executed");
    if (status === "needs-context") assert.ok(decision.missingInputs.includes("wl-contract.json"));
    assert.equal(fs.existsSync(path.join(root, ".wl-skills/state/bd/runs")), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
