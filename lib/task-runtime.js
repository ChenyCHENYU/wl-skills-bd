"use strict";

const pkg = require("../package.json");
const fs = require("fs");
const path = require("path");
const router = require("./task-router");
const observation = require("./task-observability.cjs");
const projectScope = require("./project-scope.cjs");
const taskIntent = require("./task-intent.cjs");
const { resolveResourcePath } = require("./project-integration.cjs");
const PACKAGE_ROOT = path.resolve(__dirname, "..");
const resource = (projectRoot, relative) => resolveResourcePath(projectRoot, relative, PACKAGE_ROOT);
function scopeFileRelevant(root, relative, plan) {
  if (plan.targets.some(target => path.resolve(root, target) === path.resolve(root, relative))) return true;
  const rules = (plan.decision?.requiredChecks || []).filter(id => /^B\d+$/.test(id));
  // Other workflows keep their own file obligations. B rules reuse the same
  // selected-rule input extensions as the actual scanner, rather than all files.
  if (!rules.length) return true;
  return require("./be-rule-plan").createRuleExecutionPlan({ rules }).discoverExtensions.has(path.extname(relative).toLowerCase());
}
// Bind evidence to the executing package, including same-version source fixes.
// Directory snapshots include future detectors without a second maintained list.
const EXECUTOR_INPUTS = ["lib", "bin", "mcp", "package.json"].map(relative => path.join(PACKAGE_ROOT, relative));

const CONFIG_FILES = ["package.json", ".wl-skills/config.json", ".wl-skills-bd/contracts/wl-delivery-profile.v1.json", ".wl-skills-bd/config.json",
  ".wl-skills-bd/profile.local.json", ".wl-skills-bd/rules.local.json", ".wl-skills-bd/catalog.config.json",
  ".wl-skills-bd/quality-gate.json", ".wl-skills-bd/quality-assertions.json", ".wl-skills-bd/integration-adapters.json",
  ".wl-skills-bd/supply-chain.json", ".wl-skills-bd/source-documents.json", ".wl-skills-bd/delivery-policy.json", ".wl-skills-bd/change-evidence.json"];

function configFiles(projectRoot) {
  return CONFIG_FILES.filter(item => fs.existsSync(path.join(projectRoot, item)));
}

function options(projectRoot, extra = {}) {
  return { projectRoot, packageName: pkg.name, packageVersion: pkg.version, storageDir: ".wl-skills/state/bd/runs", targets: [], configFiles: configFiles(projectRoot), scopeFileRelevant: (file, plan) => scopeFileRelevant(projectRoot, file, plan), ...extra,
    ruleFiles: [...new Set([resource(projectRoot, ".wl-skills-bd/rules/catalog.json"), ...(extra.ruleFiles || []), ...EXECUTOR_INPUTS])] };
}
function executionOptions(projectRoot, extra = {}) {
  const requested = extra.runId || process.env.WL_TASK_RUN_ID;
  if (requested) return options(projectRoot, { ...extra, runId: requested });
  const current = observation.readStatus(options(projectRoot));
  return options(projectRoot, { ...extra, ...(current.decision && current.runId ? { runId: current.runId } : {}) });
}

function task(projectRoot, input, extra = {}) {
  const resolved = projectScope.resolveScope({ projectRoot, packageName: pkg.name, targets: extra.targets || [] });
  projectRoot = resolved.projectRoot;
  extra = { ...extra, targets: resolved.targets };
  if (resolved.scope.status !== "applicable") return observation.attachNotice({ ok: true, ready: false, decision: projectScope.excludedDecision(resolved.scope), executionStatus: "not-executed" }, options(projectRoot, extra));
  const routed = router.classifyTask(input, extra.type, { targets: extra.targets || [], backendProject: fs.existsSync(path.join(projectRoot, "pom.xml")) });
  const selected = routed.task;
  const preflight = selected ? router.buildPreflightEvidence(selected, projectRoot) : null;
  const missing = preflight ? [...preflight.skills, ...preflight.standards].filter((item) => item.state === "missing") : [];
  const skillFiles = preflight ? preflight.skills.filter((item) => item.file).map((item) => item.file) : [];
  const gaps = routed.status === "gap" ? [{ kind: "skill", reason: routed.reasons.join(", "), suggestion: "为该后端任务补充有明确输入、负向边界和验证器的 Skill/规则；待评审后安装，禁止自动生效" }] : [];
  if (missing.length) gaps.push({ kind: "asset", reason: "required-canonical-files-missing", suggestion: "修复本包安装缺失后重新判定，不借用其他包同名规则" });
  if (selected && selected.id === "extract-business-doc") gaps.push({ kind: "check", reason: "skeleton-skill-without-semantic-executor", suggestion: "补充业务文档来源与语义核验流程；当前抽取结论由人工确认" });
  const missingContract = Boolean(selected?.requiresContract && !fs.existsSync(path.join(projectRoot, "wl-contract.json")));
  const requiredChecks = selected ? [...selected.rules, ...selected.javaGates] : [];
  if (selected && !requiredChecks.length) requiredChecks.push(selected.id === "project-context" ? "catalog-context-boundary" : selected.id === "config-op" ? "config-doctor" : "business-document-review");
  if (selected && !["project-context", "extract-business-doc"].includes(selected.id)) requiredChecks.push("change-readiness");
  const decisionStatus = gaps.length ? "gap" : missingContract ? "needs-context" : routed.status;
  const decision = {
    recordVersion: 1,
    scope: resolved.scope,
    applicable: decisionStatus === "needs-context" ? null : decisionStatus !== "not-applicable",
    status: decisionStatus,
    routingStatus: routed.status,
    reasons: [...routed.reasons, ...(missing.length ? ["required-canonical-files-missing"] : []), ...(missingContract ? ["required-contract-input-not-created"] : [])],
    selectedSkills: selected ? selected.skills : [],
    skillDetails: selected ? selected.skills.map(id => {
      const entry = require("../files/.wl-skills-bd/capabilities.json").skills.items.find(item => item.name === id);
      const description = entry?.description || "";
      return { id, name: description.split(/[。；，：\n]/u)[0].replace(/\s*Skill$/iu, "").slice(0, 96) || id, description };
    }) : [],
    requiredFiles: [...skillFiles, ...(preflight ? preflight.standards.filter((item) => item.file).map((item) => item.file) : [])],
    requiredRules: selected ? selected.rules.length ? selected.rules : requiredChecks : [],
    baselineRules: routed.status === "baseline" && selected ? selected.rules : [],
    ruleDetails: selected ? requiredChecks.map((id) => { const rule = require("../files/.wl-skills-bd/rules/catalog.json").rules.find((entry) => entry.id === id); return { id, name: rule?.title || `${selected.name}工作流约束（${id}）`, source: rule ? resource(projectRoot, ".wl-skills-bd/rules/catalog.json") : skillFiles[0] || null }; }) : [],
    missingInputs: [...missing.map((item) => item.name || item.id), ...(missingContract ? ["wl-contract.json"] : [])],
    selectionEvidence: "deterministic-routing",
    hostDiscovery: "unverified",
    contentLoaded: "unverified",
    candidates: routed.candidates,
    applicableRules: selected ? selected.rules : [],
    requiredChecks,
    gaps,
    taskEvidence: taskIntent.analyzeTask(input || selected?.name || ""),
    action: taskIntent.analyzeTask(input || selected?.name || "").action,
    unverified: ["host-discovery", "model-selected-skill", "model-read-canonical-files", "planned-actions-not-executed", ...requiredChecks],
  };
  const state = extra.persist === false ? {} : observation.startTask({ ...options(projectRoot, { ...extra, targets: extra.targets || [] }), task: input || `task-type:${extra.type}`, decision });
  return observation.attachNotice({ ok: !["gap", "ambiguous"].includes(decision.status), ready: Boolean(preflight && preflight.ready && !gaps.length && !missingContract), ...state, decision, ...(selected ? { taskId: selected.id, taskName: selected.name, mode: selected.mode, requiresContract: selected.requiresContract, rules: selected.rules, javaGates: selected.javaGates, skills: selected.skills, standards: selected.standards, steps: selected.steps, tools: selected.tools, pipeline: { ...router.buildTaskPipeline(selected), executionStatus: "planned", nodes: router.buildTaskPipeline(selected).nodes.map((node) => ({ ...node, state: "planned" })) }, preflight } : {}), executionStatus: "not-executed" }, options(projectRoot, { originalTargets: extra.targets || [] }));
}

function status(projectRoot, extra = {}) {
  const opts = options(projectRoot, { ...extra, runId: extra.runId || process.env.WL_TASK_RUN_ID });
  const result = observation.readStatus(opts);
  const doctor = result.tools.find(tool => tool.tool === "backend-config-doctor" && tool.summary?.configInventory);
  if (!doctor) return result;
  const inventory = require("./config-doctor").inspectConfigInputs(projectRoot);
  if (inventory.fingerprint === doctor.summary.configInventory) return result;
  const updated = observation.attachNotice({ ...result, stale: true, validationStatus: "stale", configInventoryChanged: true,
    pendingChecks: [...new Set([...result.pendingChecks, "config-doctor"])] }, opts);
  updated.notice.summary += "\n配置输入清单或环境信号已变化，需重新运行config doctor；状态读取没有新增执行记录。";
  return updated;
}
function doctorHost(projectRoot, host = "unspecified") {
  const capabilities = require("../files/.wl-skills-bd/capabilities.json");
  const skillPaths = capabilities.skills.items.map((item) => resource(projectRoot, `${item.installedPath}/SKILL.md`));
  return observation.doctorHost({ ...options(projectRoot), host, skillPaths: [...new Set(skillPaths)], gatewayPath: ".agents/skills/wl-skills-bd/SKILL.md" });
}

function checkTargets(projectRoot, scope) {
  return [scope || ".", ".be-rules-ignore", ".wl-skills-bd/profile.local.json", ".wl-skills-bd/contracts/wl-delivery-profile.v1.json"].filter((relative, index) => index === 0 || fs.existsSync(path.resolve(projectRoot, relative)));
}

function validationStart(projectRoot, extra = {}) {
  return observation.beginExecution({ ...executionOptions(projectRoot, { ...extra, ruleFiles: [resource(projectRoot, ".wl-skills-bd/rules/catalog.json"), resource(projectRoot, ".github/standards/index.md")], configFiles: configFiles(projectRoot) }), tool: "backend-rule-validator", readOnlyVerification: true });
}
function readinessVerified(readiness) {
  return readiness?.ok === true && readiness.state !== "unverified";
}

// Public CLI and MCP use this same orchestration. Finishers only record facts.
function validate(projectRoot, scanOptions = {}, changeOptions = {}) {
  const engine = require("./change-readiness");
  const changeSet = engine.discoverChanges(projectRoot, changeOptions);
  const stagedFiles = changeOptions.staged || Array.isArray(changeOptions.changedFiles)
    ? changeSet.files.filter(relative => !changeSet.deletedFiles.includes(relative)) : scanOptions.stagedFiles;
  const scanned = require("./be-rules").runBeRules(projectRoot, { ...scanOptions, stagedFiles });
  const readiness = engine.inspectChangeReadiness(projectRoot, { ...changeOptions, changeSet });
  const issues = [...scanned.issues, ...engine.additionalReadinessFindings(readiness, scanned.issues).map(finding => ({ ...finding,
    fingerprint: require("./deterministic").hashJson({ rule: finding.rule, file: finding.file, message: finding.message }) }))];
  const stats = { ...scanned.stats, total: issues.length, byRule: {} };
  for (const severity of ["error", "warn", "info"]) stats[severity] = issues.filter(item => item.severity === severity).length;
  for (const item of issues) stats.byRule[item.rule] = (stats.byRule[item.rule] || 0) + 1;
  const status = stats.error ? "failed" : scanned.coverage.status !== "complete" || !readinessVerified(readiness) ? "partial" : stats.warn ? "warning" : "passed";
  return { ...scanned, issues, stats, changeReadiness: readiness, status, ok: status === "passed" || status === "warning" };
}
function configDoctor(projectRoot, doctorOptions = {}, extra = {}) {
  const engine = require("./config-doctor");
  const inventory = engine.inspectConfigInputs(projectRoot);
  const handle = observation.beginExecution({ ...executionOptions(projectRoot, { ...extra, targets: ["pom.xml"], configFiles: inventory.files }), tool: "backend-config-doctor", readOnlyVerification: true });
  try {
    const result = inventory.errors.length ? { ok: false, checks: inventory.errors.map(error => ({ id: "config-inputs", ok: false, severity: "error", detail: error.message })), summary: { total: inventory.errors.length, ok: 0, error: inventory.errors.length, warn: 0 } }
      : engine.runConfigDoctor(projectRoot, doctorOptions);
    const after = engine.inspectConfigInputs(projectRoot);
    if (after.fingerprint !== inventory.fingerprint) {
      result.ok = false; result.checks.push({ id: "config-inputs", ok: false, severity: "error", detail: "检查期间配置输入清单/环境信号变化，需重新执行" });
      result.summary.total += 1; result.summary.error += 1;
    }
    const receipt = observation.finishExecution(handle, { exitCode: result.ok ? 0 : 1, validationStatus: result.ok ? "passed" : "failed",
      checks: [{ id: "config-doctor", status: result.ok ? "pass" : "fail" }], checkedFiles: inventory.files, summary: { checks: result.summary, probeRequested: doctorOptions.probe === true, configInventory: inventory.fingerprint } });
    return { ...result, runId: handle.metadata.runId, receipt };
  } catch (error) {
    observation.finishExecution(handle, { exitCode: 1, validationStatus: "unverified", errorCode: error.code || error.name });
    throw error;
  }
}
function evaluatedRuleChecks(executed, skipped, partial, findings) {
  return [...executed.map(id => {
    if (findings.some(item => item.rule === id && item.severity === "error")) return { id, status: "fail" };
    const reason = (partial || []).filter(item => item.rule === id).map(item => item.reason).join("；");
    return reason ? { id, status: "unverified", reason } : { id, status: "pass" };
  }), ...skipped.map(item => ({ id: item.rule || item.id || item, status: "skip", reason: item.reason || "not-executed" }))];
}

function reviewFinish(handle, result) {
  const coverage = result.ruleCoverage;
  const checks = coverage ? evaluatedRuleChecks(coverage.evaluatedRules || [], coverage.skippedRules || [], coverage.partialRules, result._allFindings || []) : [];
  if (result.evidence?.changeReadiness) checks.push({ id: "change-readiness", status: readinessVerified(result.evidence.changeReadiness) ? "pass" : "unverified" });
  if (result.evidence?.delivery?.checks) checks.push(...result.evidence.delivery.checks);
  return observation.finishExecution(handle, { exitCode: result.ok ? 0 : 1, validationStatus: !result.ok ? "failed" : result.ruleCoverage?.status === "complete" ? "passed" : "partial", checks, checkedFiles: result._checkedFiles || [], summary: { reviewDecision: result.decision || result.reason, javaGates: result.evidence?.delivery?.checks || [], qualityGate: result.qualityGate?.summary || null }, artifacts: [] });
}

function validationFinish(handle, result, exitCode) {
  const readiness = result.changeReadiness;
  const executed = result.execution.executedRules;
  const skipped = result.execution.skippedRules;
  return observation.finishExecution(handle, {
    exitCode: result.stats.error ? 1 : exitCode,
    validationStatus: result.stats.error ? "failed" : result.coverage.status === "complete" && readinessVerified(readiness) ? "passed" : "partial",
    checks: [...evaluatedRuleChecks(executed, skipped, result.coverage.partialRules, result.issues), { id: "change-readiness", status: readinessVerified(readiness) ? "pass" : "unverified" }],
    checkedFiles: [...new Set([...(result.execution.checkedFiles || []), ...(readiness?.checkedFiles || [])])],
    summary: { ...result.stats, coverage: result.coverage.status, javaGates: "unverified" },
    artifacts: [],
  });
}

module.exports = { checkTargets, reviewFinish, doctorHost, observation, options, executionOptions, status, task, validate, validationFinish, validationStart, readinessVerified, configDoctor };
