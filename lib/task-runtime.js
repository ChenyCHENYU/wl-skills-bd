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

const CONFIG_FILES = ["package.json", ".be-rules-ignore", ".wl-skills/config.json", ".wl-skills-bd/contracts/wl-delivery-profile.v1.json", ".wl-skills-bd/config.json",
  ".wl-skills-bd/profile.local.json", ".wl-skills-bd/profiles", ".wl-skills-bd/rules.local.json", ".wl-skills-bd/catalog.config.json",
  ".wl-skills-bd/quality-gate.json", ".wl-skills-bd/quality-assertions.json", ".wl-skills-bd/integration-adapters.json",
  ".wl-skills-bd/supply-chain.json", ".wl-skills-bd/source-documents.json", ".wl-skills-bd/delivery-policy.json", ".wl-skills-bd/change-evidence.json"];

function configFiles(projectRoot) {
  const files = CONFIG_FILES.filter(item => fs.existsSync(path.join(projectRoot, item)));
  if (files.includes(".wl-skills-bd/catalog.config.json")) {
    const workspace = require("./workspace").discoverWorkspace(projectRoot);
    if (workspace.enabled) for (const { rel } of workspace.modules) {
      for (const item of [".wl-skills-bd/profile.local.json", ".wl-skills-bd/rules.local.json", ".be-rules-ignore"]) {
        if (fs.existsSync(path.join(projectRoot, rel, item))) files.push(path.join(rel, item));
      }
    }
  }
  return files;
}

function options(projectRoot, extra = {}) {
  return { projectRoot, packageName: pkg.name, packageVersion: pkg.version, storageDir: ".wl-skills/state/bd/runs", targets: [], configFiles: configFiles(projectRoot), scopeFileRelevant: (file, plan) => scopeFileRelevant(projectRoot, file, plan),
    currentToolKey: record => record.tool === "backend-runtime-log" && record.summary?.file ? record.tool + ":" + record.summary.file : undefined,
    recordFresh: record => record.tool !== "backend-runtime-log" || !record.summary?.evidence || require("./runtime-log").isObservationCurrent(projectRoot, record.summary),
    ...extra,
    ruleFiles: [...new Set([resource(projectRoot, ".wl-skills-bd/rules/catalog.json"), ...(extra.ruleFiles || []), ...EXECUTOR_INPUTS])] };
}
// Older clients omitted runId. Keep that workflow only for a single plan
// whose requested scope and checks agree. Never choose the newest of many.
function singleMatchingRun(opts) {
  const { resolveWithin } = require("./manifest");
  const ids = new Set();
  for (const storage of [opts.storageDir, ".wl-skills-bd/runs"]) {
    const dir = resolveWithin(opts.projectRoot, storage);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      ids.add(entry.name);
      if (ids.size > 1) return undefined;
    }
  }
  if (!ids.size) return undefined;
  // A doctor execution also captures application files such as pom.xml.
  // They are execution inputs, not new rules for the original plan.
  const current = currentStatus({ ...opts, configFiles: configFiles(opts.projectRoot), runId: [...ids][0] });
  if (current.taskSteps.length !== 1 || !["matched", "baseline"].includes(current.decision?.status)
      || current.outdatedChecker || current.planStale || current.executionStatus === "running") return undefined;
  const checks = current.decision.requiredChecks;
  if (opts.requestedCheck ? !checks.includes(opts.requestedCheck) : !checks.some(id => /^B\d+$/.test(id))) return undefined;
  if (opts.requestedRules?.some(id => !checks.includes(id))) return undefined;
  if (current.targets.length) {
    const requested = path.resolve(opts.projectRoot, opts.targets[0] || ".");
    if (current.targets.length !== 1 || path.resolve(opts.projectRoot, current.targets[0]) !== requested) return undefined;
  }
  return current.runId;
}

function executionOptions(projectRoot, extra = {}) {
  const opts = options(projectRoot, extra);
  return { ...opts, runId: extra.runId || process.env.WL_TASK_RUN_ID || singleMatchingRun(opts) };
}

function selectTask(projectRoot, input, extra) {
  const routed = router.classifyTask(input, extra.type, { targets: extra.targets || [], backendProject: fs.existsSync(path.join(projectRoot, "pom.xml")) });
  let ownershipHint;
  if (routed.ownershipTargets) {
    const files = routed.ownershipTargets;
    const evidence = files.length ? require("./change-readiness").checkOwnership(projectRoot, files) : null;
    ownershipHint = !evidence ? "请指定配置文件相对路径，例如 --target-file src/main/resources/bootstrap.yml。仅凭 Java 文件无法确认归属"
      : evidence.ok ? `本地登记人为 ${evidence.owners.join("、").slice(0, 96)}，文件指纹一致。仍需向负责人确认，运维管理的配置不直接改动`
      : "归属或授权证据缺失、重复或已失效。请向配置负责人核实，运维管理的配置不直接改动";
    if (!evidence?.ok) routed.status = "needs-context";
    else routed.task.steps = ["1. " + ownershipHint, ...routed.task.steps.slice(1)];
  }
  // Keep the detected intent and rule subset, but never turn an external
  // project's read-only audit into a platform scaffold or a write pipeline.
  const evidence = taskIntent.analyzeTask(input || routed.task?.name || "");
  let audit;
  try {
    audit = require("./audit-context").forTask(projectRoot, routed.task, evidence.activeText);
  } catch (error) {
    routed.task = null;
    routed.status = "gap";
    routed.reasons = ["audit-profile-invalid", error.message];
  }
  return { routed, audit, evidence, ownershipHint, selected: audit?.task || routed.task };
}

function taskAssets(projectRoot, routed, selected) {
  const guidance = routed.guidance;
  const selection = selected || guidance;
  const preflight = selection ? router.buildPreflightEvidence(selection, projectRoot) : null;
  const policy = preflight?.standards.filter(item => item.source === "project-policy") || [];
  const missing = preflight ? [...preflight.skills, ...preflight.standards].filter((item) => item.state === "missing") : [];
  const skillFiles = preflight ? preflight.skills.filter((item) => item.file).map((item) => item.file) : [];
  const gaps = routed.status === "gap" ? [{ kind: "skill", reason: routed.reasons.join(", "), suggestion: "为该后端任务补充有明确输入、负向边界和验证器的 Skill/规则；待评审后安装，禁止自动生效" }] : [];
  if (routed.reasons[0] === "audit-profile-invalid") {
    gaps[0] = { kind: "asset", reason: routed.reasons[1], suggestion: "请先核对项目的后端预设并运行 doctor" };
  }
  if (missing.some(item => item.source === "project-policy")) gaps.push({ kind: "asset", reason: "project-policy-unavailable", suggestion: "核对项目覆盖说明及其引用的本地规范，恢复后再判定。不能用包默认值代替缺失的业务口径。" });
  if (missing.some(item => item.source !== "project-policy")) gaps.push({ kind: "asset", reason: "required-canonical-files-missing", suggestion: "修复本包安装缺失后重新判定，不借用其他包同名规则" });
  return { preflight, policy, missing, skillFiles, gaps };
}

function taskChecks(selected, ownershipHint) {
  const requiredChecks = selected ? [...selected.rules, ...selected.javaGates, ...(selected.evidenceChecks || [])] : [];
  if (selected && !requiredChecks.length) requiredChecks.push(selected.id === "project-context" ? "catalog-context-boundary" : selected.id === "config-op" ? "config-doctor" : "business-document-review");
  if (selected && (selected.rules.length || selected.id === "config-op" && !ownershipHint)) requiredChecks.push("change-readiness");
  return requiredChecks;
}

function taskAction(input, { selected, evidence, routed }, business) {
  if (routed.status === "not-applicable" || routed.missing) return { ...evidence.action, checksAllowed: false };
  const canInspect = evidence.action.mode === "unspecified" && !evidence.excluded.some(item => item.kind === "prohibited");
  const businessRead = input && business && !business.missing && /抽取|提取|读懂|看懂|整理|梳理|定位/u.test(evidence.activeText);
  const diagnosticRead = selected?.mode === "readonly"
    && /看一下|看下|查下|看一看|看看|\b(?:investigate|diagnose|troubleshoot)\b/iu.test(evidence.activeText);
  if (canInspect && (businessRead || diagnosticRead)) return { ...evidence.action, mode: "inspect", checksAllowed: true };
  return resolveSymptomAction(input, selected, evidence, routed.reasons);
}

function resolveSymptomAction(input, selected, evidence, reasons) {
  // “同步水位”“未更新” describe the fault, not an instruction to write.
  const symptom = selected?.mode === "readonly" && evidence.action.mode === "apply"
    && reasons.some(reason => reason.endsWith("-investigation"));
  const symptomAction = symptom && taskIntent.analyzeTask(input.replace(/(?:未|没|没有|不)(?:同步|更新)|(?:增量)?同步水位|同步后|(?:零|0)行更新|更新(?:影响)?行数|并发更新|\bupdate(?=.{0,28}\b(?:zero|0) rows?\b)/giu, "状态")).action;
  return symptom && symptomAction.mode !== "apply"
      ? { ...symptomAction, ...((symptomAction.mode === "unspecified" && !evidence.excluded.some(item => item.kind === "prohibited")) ? { mode: "inspect", checksAllowed: true } : {}) }
      : evidence.action;
}

function describeRules(projectRoot, selected, requiredChecks, skillFiles) {
  if (!selected) return [];
  const catalog = require("../files/.wl-skills-bd/rules/catalog.json").rules;
  const source = resource(projectRoot, ".wl-skills-bd/rules/catalog.json");
  return requiredChecks.map(id => {
    const rule = catalog.find(entry => entry.id === id);
    return { id, name: rule?.title || `${selected.name}工作流约束（${id}）`, source: rule ? source : skillFiles[0] || null };
  });
}

function describeAssets({ preflight, policy, skillFiles }, selection, audit) {
  const skills = selection?.skills || [];
  const standards = preflight?.standards || [];
  return {
    selectedSkills: skills,
    skillDetails: skills.map(id => {
      const entry = require("../files/.wl-skills-bd/capabilities.json").skills.items.find(item => item.name === id);
      const description = entry?.description || "";
      return { id, name: description.split(/[。；，：\n]/u)[0].replace(/\s*Skill$/iu, "").slice(0, 96) || id, description };
    }),
    ...(policy.length ? { projectPolicies: policy.map(item => item.resourceId) } : {}),
    requiredFiles: [...standards.filter(item => item.source === "project-policy" && item.file).map(item => item.file),
      ...skillFiles, ...(audit?.context.references || []), ...standards.filter(item => item.source !== "project-policy" && item.file).map(item => item.file)],
  };
}

function describeMissingInputs({ routed, ownershipHint }, missing, missingContract, business) {
  const reasons = [...routed.reasons];
  const missingInputs = [];
  if (routed.missing) missingInputs.push(routed.missing);
  if (ownershipHint && routed.status === "needs-context") missingInputs.push(ownershipHint);
  if (missing.length) {
    reasons.push("required-canonical-files-missing");
    missingInputs.push(...missing.map(item => item.name || item.id));
  }
  if (missingContract) {
    reasons.push("required-contract-input-not-created");
    missingInputs.push("wl-contract.json");
  }
  if (business?.missing) {
    reasons.push("catalog-config-or-module-required");
    missingInputs.push(business.missing);
  }
  if (routed.guidance) missingInputs.push("请说明要检查或实现什么，涉及哪个模块或文件");
  return { reasons, missingInputs };
}

function routingHint(routed) {
  if (routed.missing) return routed.missing;
  if (routed.reasons.includes("external-test-workflow"))
    return "请交由 Test 包处理接口测试或测试结果。若要生成 Java 单测，请指明目标类或方法和单元测试要求。";
  if (routed.reasons.includes("independent-test-workflow"))
    return routed.task.name + "由 BD 负责。请用同一 runId 交由 Test 包处理测试部分，分别核对回执。";
  if (routed.reasons.includes("backend-runtime-log-investigation"))
    return "请提供项目内的日志路径。仅在允许检查时读取最近 1 MiB，不连接在线服务。";
  if (routed.reasons.includes("backend-write-readback-investigation"))
    return routed.task.name + "需要脱敏的提交与回读记录。静态检查无法证明写入成功。";
  if (routed.reasons.includes("backend-change-readiness-investigation"))
    return "已匹配" + routed.task.name + "，请核对目标范围及仍需提供的运行证据。";
  return undefined;
}

function decisionContext({ audit, selected, ownershipHint, routed }, business, policy) {
  const decision = {
    ...(audit ? { reason: audit.context.summary, audit: audit.context } : {}),
    ...(selected?.readbackScope ? { readbackScope: selected.readbackScope } : {}),
    ...(ownershipHint ? { reason: ownershipHint } : {}),
    ...(business ? { reason: business.hint, contextModule: business.module } : {}),
  };
  const hint = routingHint(routed);
  if (hint || policy.length) decision.reason = [decision.reason, hint,
    policy.length ? "先核对项目覆盖说明与目标模块。若默认规则冲突，报告差异，不自动修复或豁免。" : ""].filter(Boolean).join(" ");
  return decision;
}

function buildDecision(projectRoot, scope, input, targets, choice, assets) {
  const { routed, selected, audit, evidence, ownershipHint } = choice;
  const { gaps, missing, policy, skillFiles } = assets;
  const { guidance } = routed;
  const business = selected?.id === "extract-business-doc"
    ? require("./business-sources").planBusinessSources(projectRoot, evidence.activeText, targets) : null;
  const missingContract = Boolean(selected?.requiresContract && !fs.existsSync(path.join(projectRoot, "wl-contract.json")));
  const requiredChecks = taskChecks(selected, ownershipHint);
  const decisionStatus = gaps.length ? "gap" : missingContract || business?.missing ? "needs-context" : routed.status;
  const action = taskAction(input, choice, business);
  evidence.action = action;
  const decision = {
    recordVersion: 1,
    scope,
    applicable: decisionStatus === "needs-context" ? null : decisionStatus !== "not-applicable",
    status: decisionStatus,
    routingStatus: routed.status,
    ...decisionContext(choice, business, policy),
    ...describeMissingInputs(choice, missing, missingContract, business),
    ...describeAssets(assets, selected || guidance, audit),
    requiredRules: selected ? selected.rules.length ? selected.rules : requiredChecks : [],
    baselineRules: routed.status === "baseline" && selected ? selected.rules : [],
    ruleDetails: describeRules(projectRoot, selected, requiredChecks, skillFiles),
    selectionEvidence: "deterministic-routing",
    hostDiscovery: "unverified",
    contentLoaded: "unverified",
    candidates: routed.candidates,
    applicableRules: selected ? selected.rules : [],
    requiredChecks,
    gaps,
    taskEvidence: evidence,
    action: guidance || ownershipHint || business?.missing ? { ...action, checksAllowed: false } : action,
    unverified: ["host-discovery", "model-selected-skill", "model-read-canonical-files", "planned-actions-not-executed", ...requiredChecks],
  };
  return { decision, missingContract, business };
}

function taskReceipt(projectRoot, input, extra, { selected, audit }, preflight, decision) {
  const { requiredChecks } = decision;
  const pipeline = selected && router.buildTaskPipeline(selected);
  // Snapshot the directory as a unit, including routes-only contracts and
  // future additions that weren't present when we inspected the envelopes.
  const auditInputs = audit?.context.inputs.filter(input => !input.startsWith("contracts/system/"));
  if (audit?.context.gate) auditInputs.push("contracts/system");
  const state = extra.persist === false ? {} : observation.startTask({ ...options(projectRoot, { ...extra, targets: extra.targets || [],
    ...(audit ? { configFiles: [...new Set([...configFiles(projectRoot), ...auditInputs, ...audit.context.references])] } : {}) }),
    task: input || `task-type:${extra.type}`, decision });
  return observation.attachNotice({
    ...state, decision, executionStatus: "not-executed", pendingChecks: [...requiredChecks],
    ...(selected ? {
      taskId: selected.id, taskName: selected.name, mode: selected.mode,
      requiresContract: selected.requiresContract, rules: selected.rules, javaGates: selected.javaGates,
      skills: selected.skills, standards: selected.standards, steps: selected.steps, tools: selected.tools,
      pipeline: { ...pipeline, executionStatus: "planned", nodes: pipeline.nodes.map(node => ({ ...node, state: "planned" })) },
      preflight,
    } : {}),
  }, options(projectRoot, { originalTargets: extra.targets || [] }));
}

function task(projectRoot, input, extra = {}) {
  const resolved = projectScope.resolveScope({ projectRoot, packageName: pkg.name, targets: extra.targets || [] });
  projectRoot = resolved.projectRoot;
  extra = { ...extra, targets: resolved.targets };
  if (resolved.scope.status !== "applicable") return observation.attachNotice({ ok: true, ready: false, decision: projectScope.excludedDecision(resolved.scope), executionStatus: "not-executed" }, options(projectRoot, extra));
  const choice = selectTask(projectRoot, input, extra);
  const { selected, routed, ownershipHint } = choice;
  const assets = taskAssets(projectRoot, routed, selected);
  const { gaps, preflight } = assets;
  const { decision, missingContract, business } = buildDecision(projectRoot, resolved.scope, input, extra.targets, choice, assets);
  const result = taskReceipt(projectRoot, input, extra, choice, preflight, decision);
  const { requiredChecks } = decision;
  // Read-only routes receive the runtime diagnosis here. Persisted plans also
  // received it in startTask. Both must report the same final readiness.
  const ok = !["gap", "ambiguous"].includes(result.decision.status);
  const ready = Boolean(ok && result.decision.ready !== false && !ownershipHint && selected && preflight?.ready
    && !gaps.length && !missingContract && !business?.missing);
  // Wait for the executor version check before suggesting a verification.
  if (ready && result.decision.status === "matched" && decision.action.checksAllowed) {
    const tools = [];
    if (selected.tools.includes("validate") && selected.rules.length) tools.push("wls_be_validate");
    if (requiredChecks.includes("runtime-log") || requiredChecks.includes("write-readback")) tools.push("wls_be_troubleshoot");
    result.decision.suggestedTools = tools;
  }
  return { ...result, ok, ready };
}

// The protocol rehashes files that existed at planning time. Also compare the
// current policy list so a newly installed profile or exemption cannot inherit
// an older decision. Inspect only live revisions of each step.
function currentStatus(opts) {
  const result = observation.readStatus(opts);
  const plans = new Map(result.records.filter(record => record.kind === "task-decision").map(record => [record.eventId, record]));
  const added = new Set();
  for (const step of result.taskSteps) {
    const captured = plans.get(step.planEventId)?.configSnapshot?.targets;
    if (!captured) continue;
    const changes = opts.configFiles.filter(file => !captured.includes(file) && file !== ".wl-skills-bd/change-evidence.json");
    const plan = plans.get(step.planEventId);
    if (plan.decision?.requiredFiles?.length && !plan.decision.projectPolicies?.length
        && fs.existsSync(path.join(opts.projectRoot, router.PROJECT_POLICY))) changes.push(router.PROJECT_POLICY);
    if (!changes.length) continue;
    for (const file of changes) added.add(file);
    step.planStale = true;
    step.validationStatus = "stale";
  }
  if (added.size) {
    Object.assign(result, { stale: true, planStale: true, validationStatus: "stale" });
    observation.attachNotice(result, opts);
    result.notice.summary += "\n发现新增的规则配置 " + [...added].slice(0, 3).join("、") + "，请按原任务重新执行 task 和校验。";
  }
  return result;
}

function status(projectRoot, extra = {}) {
  if (extra.eventId !== undefined) return observation.readEvent({ projectRoot, packageName: pkg.name, runId: extra.runId, eventId: extra.eventId });
  const opts = options(projectRoot, { ...extra, runId: extra.runId || process.env.WL_TASK_RUN_ID });
  const result = currentStatus(opts);
  if (result.decision?.audit?.gate) require("./audit-status").attachProjectAudit(projectRoot, result);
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
  const handle = observation.beginExecution({ ...executionOptions(projectRoot, { ...extra, targets: ["pom.xml"], requestedCheck: "config-doctor", configFiles: inventory.files }), tool: "backend-config-doctor", readOnlyVerification: true });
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
// A bounded log window is separate from a full-file scanner input. Passing
// the log to targets/checkedFiles would re-read the whole file for snapshots.
function runtimeLog(projectRoot, logFile, extra = {}) {
  const { inspectRuntimeLog } = require("./runtime-log");
  const runId = extra.runId || process.env.WL_TASK_RUN_ID;
  const handle = runId && observation.beginExecution({ ...executionOptions(projectRoot, { runId }), tool: "backend-runtime-log", readOnlyVerification: true });
  let result;
  try {
    result = inspectRuntimeLog(projectRoot, logFile);
  } catch (error) {
    if (handle) observation.finishExecution(handle, { exitCode: 1, validationStatus: "unverified", errorCode: error.code || error.name });
    throw error;
  }
  // "completed" refers to the observation. A severe signal is still a failed
  // check. Even a clean window alone cannot certify a running service.
  const { file, evidence, coverage, summary, conclusion } = result;
  const validationStatus = summary.errors ? "failed" : "partial";
  const receipt = handle && observation.finishExecution(handle, {
    exitCode: 0, validationStatus, checkedFiles: [],
    checks: [{ id: "runtime-log", status: summary.errors ? "fail" : result.ok ? "pass" : "unverified", reason: conclusion }],
    summary: { file, evidence, coverage, summary, conclusion, repair: "unverified" },
  });
  return { ...result, executionStatus: "completed", validationStatus, ...(receipt ? { runId, receipt } : {}) };
}

function evaluatedRuleChecks(executed, skipped, partial, findings) {
  return [...executed.map(id => {
    if (findings.some(item => item.rule === id && item.severity === "error")) return { id, status: "fail" };
    // Static analysis can flag missing proof, not decide whether a business
    // operation permits zero rows or supplies a unique cursor elsewhere.
    const pending = findings.find(item => item.rule === id && item.severity === "warn"
      && (item.evidence === "discarded-mapper-update" || id === "B33"));
    if (pending) return { id, status: "unverified", reason: pending.file + ":" + pending.line + " " + pending.message };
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

function validationFinish(handle, result, exitCode, requireComplete = false) {
  const readiness = result.changeReadiness;
  const executed = result.execution.executedRules;
  const skipped = result.execution.skippedRules;
  const receipt = observation.finishExecution(handle, {
    requireComplete, exitCode: result.stats.error ? 1 : exitCode,
    validationStatus: result.stats.error ? "failed" : result.coverage.status === "complete" && readinessVerified(readiness) ? "passed" : "partial",
    checks: [...evaluatedRuleChecks(executed, skipped, result.coverage.partialRules, result.issues), { id: "change-readiness", status: readinessVerified(readiness) ? "pass" : "unverified" }],
    checkedFiles: [...new Set([...(result.execution.checkedFiles || []), ...(readiness?.checkedFiles || [])])],
    summary: { ...result.stats, coverage: result.coverage.status, javaGates: "unverified" },
    artifacts: [],
  });
  // The scanner cannot see the final snapshot budget or input drift. Publish
  // one verdict to CLI, JSON, SARIF and MCP after the receipt is authoritative.
  if (receipt.validationStatus !== "passed") {
    result.status = receipt.validationStatus === "failed" ? "failed" : "partial";
    result.ok = false;
  }
  result.validationStatus = receipt.validationStatus;
  return receipt;
}

module.exports = { runtimeLog, checkTargets, reviewFinish, doctorHost, observation, options, executionOptions, status, task, validate, validationFinish, validationStart, readinessVerified, configDoctor };
