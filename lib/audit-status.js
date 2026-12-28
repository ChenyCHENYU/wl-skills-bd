"use strict";

// Read only the current project's original evidence. Neither a plan nor a
// successful static adapter attests to runtime authorization or a Java build.
const { buildEvidence } = require("./audit-build");

function attachProjectAudit(root, result) {
  const plan = result.records.findLast(record => record.kind === "task-decision");
  const { gate, build, envelope } = plan.decision.audit;
  const tools = result.tools.filter(tool => tool.planEventId === plan.eventId);
  // A subsequent attempt (even one interrupted before finish) supersedes
  // the old run. Never merge two attempts into one successful gate.
  const current = tool => {
    const start = result.records.findLast(record => record.kind === "tool-started" && record.planEventId === plan.eventId && record.tool === tool);
    return start && tools.find(record => record.executionId === start.eventId);
  };
  const adapter = current("robot-bd-static-adapter");
  const semantic = current("robot-bd-semantic-review");
  const state = id => {
    const record = id === "RBD_EXACT_NATIVE_SEMANTIC_REVIEW" ? semantic : adapter;
    if (!record) return "unverified";
    if (result.stale) return "stale";
    const checks = record.checks.filter(check => check.id === id);
    if (checks.length !== 1) return "unverified";
    if (checks[0].status === "failed") return "failed";
    if (record.changedDuringCheck || !record.inputSnapshot?.complete || checks[0].status !== "passed") return "unverified";
    return "passed";
  };
  const combined = ids => {
    const values = ids.map(state);
    return ["stale", "failed", "unverified"].find(status => values.includes(status)) || "passed";
  };
  const audit = {
    gate: combined(gate.checks),
    permissions: combined(["RBD_AUTHORIZATION", "RBD_PUBLIC_PATHS", "RBD_INNER_TRUST"]),
    contracts: state("RBD_HTTP_CONTRACTS"),
    semantic: state("RBD_EXACT_NATIVE_SEMANTIC_REVIEW"),
    scope: state("RBD_INPUT_SCOPE"),
    runtimeAuthorization: "unverified",
  };
  const endpoints = adapter?.summary?.endpointCount;
  const contracts = (plan.configSnapshot?.files || []).filter(file => /^contracts\/system\/[^/]+\.json$/.test(file.path));
  const checked = new Map((adapter?.checkedFiles || []).map(file => [file.path, file.sha256]));
  if (audit.contracts === "passed" && (envelope?.status !== "consistent" || !envelope.httpFiles?.length || !contracts.length || !plan.configSnapshot.complete
      || contracts.some(file => checked.get(file.path) !== file.sha256))) audit.contracts = "unverified";
  if (audit.scope === "passed" && adapter?.summary?.inputStable !== true) audit.scope = "unverified";
  if (audit.scope !== "passed" || !Number.isInteger(endpoints) || endpoints < 1) {
    for (const key of ["gate", "permissions", "contracts"]) if (audit[key] === "passed") audit[key] = "unverified";
  }
  if (audit.gate === "passed" && (audit.contracts !== "passed" || semantic.inputSnapshot.sha256 !== adapter.inputSnapshot.sha256
      || [adapter, semantic].some(record => record.validationStatus !== "passed" || record.exitCode !== 0))) audit.gate = "unverified";
  if (build) {
    audit.buildReports = audit.contractTests = result.stale ? "stale" : "unverified";
    if (!result.stale && adapter?.inputSnapshot?.complete && !adapter.changedDuringCheck) {
      const http = contracts.filter(file => envelope?.httpFiles?.includes(file.path));
      Object.assign(audit, buildEvidence(root, Date.parse(plan.recordedAt), adapter.inputSnapshot.files, http));
    }
    audit.buildExecution = "unverified";
  }
  result.projectAudit = audit;
  const conflict = [audit.buildReports, audit.contractTests].some(status => status === "failed" || status === "inconsistent");
  if (result.validationStatus === "passed" && (audit.gate !== "passed" || conflict)) {
    result.validationStatus = "partial";
    const step = result.taskSteps.find(item => item.planEventId === plan.eventId);
    if (step) step.validationStatus = "partial";
    require("./task-observability.cjs").attachNotice(result, { projectRoot: root });
  }
  const label = { stale: "已过期", unverified: "待核验", passed: "通过", failed: "失败", consistent: "一致", inconsistent: "不一致" };
  result.notice.summary += "\n项目静态检查" + label[audit.gate] + "，权限策略" + label[audit.permissions] + "，接口契约" + label[audit.contracts]
    + (build ? "，构建报告" + label[audit.buildReports] + "，HTTP 契约测试" + label[audit.contractTests] : "") + "。实际授权和构建执行待核验。";
  if (conflict && !audit.contractIssue) result.notice.summary += "\n请核对 target/verification 下本轮 Maven 日志和质量报告，修复后重新验证。";
  if (audit.contractIssue) result.notice.summary += "\n请核对 " + audit.contractIssue + " 的测试资源副本和本轮 JUnit 用例。";
  if (gate.inventoryHint && audit.scope !== "passed") result.notice.summary += "\n" + gate.inventoryHint;
}

module.exports = { attachProjectAudit };
