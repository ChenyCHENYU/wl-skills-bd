"use strict";

const fs = require("fs");
const path = require("path");
const codegen = require("../../lib/codegen");
const collaboration = require("../../lib/collaboration");
const { loadContract } = require("../../lib/contract");
const { runDoctor } = require("../../lib/doctor");
const safeFix = require("../../lib/safe-fix");
const { repairFailure } = require("../../lib/file-transaction");
const { projectRoot, readableProjectFile } = require("../project-root");
const { blockedResult, completedResult, previewResult, toolResult } = require("../tool-result");

function contractAndManifest(root, rel) {
  const file = readableProjectFile(root, rel, "后端契约");
  const loaded = loadContract(file, { projectRoot: root });
  if (!loaded.ok) return { loaded };
  const implementation = codegen.inspectImplementation(loaded.contract, root);
  return {
    loaded,
    implementation,
    manifest: collaboration.buildManifest(loaded.contract, loaded.profile, loaded.deliveryProfile, {
      implementedOperations: implementation.implementedOperations,
    }),
  };
}

function validationText(result) {
  return result.errors.map((error) => `${error.path}: ${error.message}`).join("\n");
}

function handleCodegen(args) {
  const root = projectRoot();
  let file;
  try {
    file = readableProjectFile(root, args.contract, "后端契约");
  } catch (error) {
    return blockedResult(error.message, "invalid-input");
  }
  if (args.mode === "validate") {
    const loaded = loadContract(file, { projectRoot: root });
    if (!loaded.ok) return blockedResult(`契约校验失败\n${validationText(loaded)}`, "invalid-contract", { errors: loaded.errors });
    return toolResult(`✅ 契约有效：${loaded.contract.contractId} (${loaded.profile.id})`, {
      ok: true,
      state: "validated",
      contractId: loaded.contract.contractId,
      profile: loaded.profile.id,
      features: {
        alter: Boolean(loaded.contract.alter),
        customOperations: (loaded.contract.customOperations || []).length,
        relations: (loaded.contract.relations || []).length,
        indexes: (loaded.contract.indexes || []).length,
        export: Boolean(loaded.contract.api.permissions && loaded.contract.api.permissions.export),
        externalId: loaded.contract.externalId || null,
      },
    });
  }
  const plan = codegen.buildPlan(file, { projectRoot: root });
  if (!plan.ok) return blockedResult(`契约校验失败\n${validationText(plan)}`, "invalid-contract", { errors: plan.errors });
  const publicPlan = codegen.publicPlan(plan);
  if (args.mode === "plan") {
    return previewResult(`代码生成预览：${plan.actions.length} 个受管产物\nplanHash: ${plan.planHash}\n确认后携带相同 planHash 并传 confirmApply: true。`, publicPlan);
  }
  if (args.confirmApply !== true) {
    return blockedResult("codegen apply 必须传 confirmApply: true", "confirm-required", { currentPlanHash: plan.planHash });
  }
  const result = codegen.applyPlan(plan, {
    confirm: true,
    planHash: args.planHash,
    force: args.force === true,
    requireComplete: args.requireComplete === true,
    questionsReviewed: args.questionsReviewed === true,
    allowProductionWrites: args.allowProductionWrites === true,
  });
  if (!result.ok) {
    return blockedResult(`代码生成零写入：${result.reason}${result.hint ? `\n${result.hint}` : ""}`, result.reason, {
      currentPlanHash: result.expectedPlanHash || plan.planHash,
      conflicts: (result.blocked || []).map((item) => item.rel),
      openQuestions: result.openQuestions,
      completion: result.completion,
    });
  }
  return completedResult(`✅ codegen 已写入/核对 ${result.applied.length} 个受管产物`, result);
}

function handleContract(args) {
  const root = projectRoot();
  if (args.mode === "seed") {
    const seed = require("../../lib/contract-seed").buildContractSeed(root, args);
    if (!seed.ok) return blockedResult((seed.errors || []).map((item) => `${item.path || item.code}: ${item.message}`).join("\n"), seed.reason, seed);
    return toolResult(`契约种子：${seed.source.table}；确定性字段 ${seed.suggestions.fields.length} 个；待确认 ${seed.unresolved.length} 项`, seed);
  }
  if (args.mode === "impact") {
    const result = require("../../lib/impact-analysis").analyzeFieldImpact(root, {
      module: args.module,
      field: args.field,
      table: args.table,
      limit: args.limit,
      cursor: args.cursor,
    });
    if (!result.matches) return blockedResult(
      (result.errors || []).map((item) => `${item.path}: ${item.message}`).join("\n") || "字段未找到",
      result.reason || "impact-invalid",
      result,
    );
    return toolResult(
      `${result.ok ? "✅" : "❌"} 字段影响：${result.module}.${result.query.field}；契约 ${result.matches.length}，引用 ${result.evidence.total}，error ${result.diagnostics.errors}，warn ${result.diagnostics.warnings}`,
      result,
      !result.ok,
    );
  }
  if (!args.contract) return blockedResult(`contract ${args.mode} 必须提供 contract`, "invalid-input");
  if (["inspect", "migrate", "integration-inspect"].includes(args.mode)) {
    let file;
    try {
      file = readableProjectFile(root, args.contract, "后端契约");
    } catch (error) {
      return blockedResult(error.message, "invalid-input");
    }
    const compat = require("../../lib/contract-compat");
    if (args.mode === "inspect") {
      const inspected = compat.loadContractCompat(file, { projectRoot: root });
      const output = {
        ok: inspected.ok,
        contractKind: inspected.contractKind,
        codegenSafe: inspected.codegenSafe,
        descriptor: inspected.descriptor,
        errors: inspected.errors,
        warnings: inspected.warnings,
      };
      return toolResult(
        `${output.ok ? "✅" : "❌"} 契约分类：${output.contractKind || "unknown"}；codegen=${output.codegenSafe ? "enabled" : "disabled"}；error ${output.errors.length}，warn ${output.warnings.length}`,
        output,
        !output.ok,
      );
    }
    if (args.mode === "integration-inspect") {
      const inspected = compat.loadContractCompat(file, { projectRoot: root });
      if (!inspected.ok) return blockedResult("集成契约校验失败", "invalid-contract", { errors: inspected.errors, warnings: inspected.warnings });
      const governance = require("../../lib/integration-contract");
      const result = inspected.contractKind === "integration-projection"
        ? { ok: true, contractId: inspected.descriptor.contractId, contractKind: inspected.contractKind, ...governance.inspectLegacyProjection(inspected.raw) }
        : {
          ok: true,
          contractId: inspected.descriptor.contractId,
          contractKind: inspected.contractKind,
          readiness: (inspected.raw.integrations || []).length > 0 ? "complete" : "not-declared",
          integrations: (inspected.raw.integrations || []).map((item) => item.id),
          warnings: (inspected.raw.integrations || []).length > 0 ? [] : [{ code: "N202", severity: "warn", path: "$.integrations", message: "当前契约未声明跨系统集成" }],
        };
      return toolResult(`集成契约：${result.contractId}；readiness=${result.readiness}；warn ${(result.warnings || []).length}`, result);
    }
    const plan = compat.buildMigrationPlan(root, file);
    if (!plan.ok) return blockedResult("契约迁移计划无效", plan.reason || "invalid-contract", plan);
    if (args.confirmApply !== true) {
      const preview = compat.publicMigrationPlan(plan);
      return previewResult(`契约迁移预览：${preview.contractKind}；动作 ${preview.actions.length}，待确认 ${preview.unresolved.length}\nplanHash: ${preview.planHash}`, preview);
    }
    const result = compat.applyMigrationPlan(plan, {
      confirm: true,
      planHash: args.planHash,
      allowUnresolved: args.allowUnresolved === true,
      allowProductionWrites: args.allowProductionWrites === true,
    });
    if (!result.ok) return blockedResult(`契约迁移零写入：${result.reason}`, result.reason, result);
    return completedResult(`✅ 契约迁移已写入：${result.rel}`, result);
  }
  let value;
  try {
    value = contractAndManifest(root, args.contract);
  } catch (error) {
    return blockedResult(error.message, "invalid-input");
  }
  if (!value.loaded.ok) return blockedResult(`契约校验失败\n${validationText(value.loaded)}`, "invalid-contract", { errors: value.loaded.errors });
  if (args.mode === "show") {
    const format = args.format || "json";
    const detail = args.detail || "summary";
    const rendered = format === "markdown"
      ? collaboration.renderMarkdown(value.manifest)
      : JSON.stringify(value.manifest, null, 2);
    const text = detail === "full"
      ? rendered
      : `✅ 协作契约已渲染：${value.loaded.contract.contractId}；format=${format}。需要正文时传 detail=full。`;
    return toolResult(text, {
      ok: true,
      state: "rendered",
      format,
      manifest: value.manifest,
      implementation: value.implementation,
    });
  }
  if (!args.frontend && !args.openapi && !args.permissions && !args.kitApiMd) {
    return blockedResult("contract diff 至少需要 frontend/openapi/permissions/kitApiMd 之一", "invalid-input");
  }
  const checks = {};
  try {
    if (args.frontend) {
      const file = readableProjectFile(root, args.frontend, "前端契约");
      checks.frontend = collaboration.compareManifest(
        value.manifest,
        collaboration.readManifestArtifact(file),
        { strict: args.strict === true },
      );
    }
    if (args.openapi) {
      const file = readableProjectFile(root, args.openapi, "OpenAPI 文档");
      checks.openapi = collaboration.compareOpenApi(value.manifest, JSON.parse(fs.readFileSync(file, "utf8")));
    }
    if (args.permissions) {
      const file = readableProjectFile(root, args.permissions, "权限清单");
      const content = fs.readFileSync(file, "utf8");
      checks.permissions = collaboration.comparePermissions(
        value.manifest,
        path.extname(file).toLowerCase() === ".json" ? JSON.parse(content) : content,
        args.permissions,
      );
    }
    if (args.kitApiMd) {
      const file = readableProjectFile(root, args.kitApiMd, "kit api.md");
      checks.kitApiMd = collaboration.compareKitApiMarkdown(
        value.manifest,
        fs.readFileSync(file, "utf8"),
        args.kitApiMd,
        { strict: args.strict === true },
      );
    }
  } catch (error) {
    return blockedResult(error.message, "invalid-input");
  }
  const errors = Object.entries(checks).flatMap(([source, result]) => result.errors.map((item) => ({ source, ...item })));
  const warnings = Object.entries(checks).flatMap(([source, result]) => result.warnings.map((item) => ({ source, ...item })));
  const blockingWarnings = warnings.filter((item) => item.code !== "C113");
  const strictFailed = args.strict === true && blockingWarnings.length > 0;
  const ok = errors.length === 0 && !strictFailed;
  const lines = [ok ? "✅ 契约差异检查通过" : "❌ 契约差异检查未通过"];
  for (const item of errors) lines.push(`[${item.source}/${item.code}] ${item.path}: ${item.message}`);
  for (const item of warnings) lines.push(`[${item.source}/${item.code}] ${item.path}: ${item.message}`);
  return toolResult(lines.join("\n"), {
    ok,
    state: ok ? "verified" : "differences-found",
    contractId: value.loaded.contract.contractId,
    checks,
    errors,
    warnings,
    summary: { errors: errors.length, warnings: warnings.length, blockingWarnings: blockingWarnings.length },
  }, !ok);
}

function handleDoctor(args = {}) {
  if (args.host) {
    const result = require("../../lib/task-runtime").doctorHost(projectRoot(), args.host);
    return toolResult(JSON.stringify(result, null, 2), result, result.ok === false);
  }
  const result = runDoctor(projectRoot());
  const lines = result.checks.map((item) => `${item.ok ? "✅" : "❌"} ${item.id}: ${item.detail}${item.ok ? "" : `\n  → ${item.fix}`}`);
  return toolResult(lines.join("\n"), result, !result.ok);
}

function handleFix(args) {
  const root = projectRoot();
  let plan;
  try {
    plan = safeFix.buildFixPlan(root, { scanRel: args.path, rules: args.rules });
  } catch (error) {
    return blockedResult(error.message, "invalid-input");
  }
  if (!plan.ok) return blockedResult(`只允许自动修复 ${plan.safeRules.join("/")}；其余规则必须人工处理`, plan.reason, { unsupported: plan.unsupported, safeRules: plan.safeRules });
  const preview = safeFix.publicFixPlan(plan);
  if (args.confirmApply !== true) {
    const text = [
      `安全修复预览：${preview.actions.length} 个文件，${preview.selected} 个选中问题，${preview.manual.length} 个人工项`,
      `planHash: ${preview.planHash}`,
      `复扫报告：${preview.reportRel}`,
      "确认 diff 后携带相同 planHash 并传 confirmApply: true。",
    ].join("\n");
    return previewResult(text, preview);
  }
  const result = safeFix.applyFixPlan(plan, {
    confirm: true,
    planHash: args.planHash,
    allowProductionWrites: args.allowProductionWrites === true,
  });
  if (!result.ok) return blockedResult(`安全修复${repairFailure(result)}`, result.reason, {
    currentPlanHash: result.expectedPlanHash || plan.planHash,
    backupId: result.backupId, unresolved: result.unresolved, manual: result.manual,
  });
  const text = [
    `${result.closure.selectedOk ? "✅ 选中规则复扫通过" : "⚠️ 复扫尚未通过"}，已修改 ${result.applied.length} 个文件`,
    `复扫：fixed=${result.closure.fixed}, remaining=${result.closure.remaining}, regressions=${result.closure.regressions}`,
    `报告：${result.reportRel}`,
  ].join("\n");
  return toolResult(text, result, !result.closure.selectedOk);
}

function handleDbPreview(args) {
  const root = projectRoot();
  let file;
  try {
    file = readableProjectFile(root, args.contract, "后端契约");
  } catch (error) {
    return blockedResult(error.message, "invalid-input");
  }
  const loaded = loadContract(file, { projectRoot: root });
  if (!loaded.ok) return blockedResult(`契约校验失败\n${validationText(loaded)}`, "invalid-contract", { errors: loaded.errors });
  const { contract } = loaded;
  const migrationSql = codegen.renderMigration(contract);
  const migrationFile = codegen.migrationFileBase(contract);
  const isAlter = Boolean(contract.alter);
  const expandContractPhases = isAlter
    ? [
      { phase: "expand", operations: contract.alter.operations.filter((op) => op.type === "add" || op.type === "modify").map((op) => op.type) },
      { phase: "deploy-compatible", operations: ["发布兼容新旧 schema 的应用"] },
      { phase: "backfill", operations: contract.alter.operations.filter((op) => op.type === "add").map((op) => `回填 ${op.field ? op.field.column : "-"}`) },
      { phase: "switch", operations: ["切换读写到新结构"] },
      { phase: "contract", operations: contract.alter.operations.filter((op) => op.type === "drop").map((op) => `DROP ${op.column}`) },
    ].filter((p) => p.operations.length > 0 || p.phase === "deploy-compatible" || p.phase === "switch")
    : [{ phase: "create", operations: [`CREATE TABLE ${contract.entity.table}`] }];
  const indexes = (contract.indexes || []).map((idx) => ({ name: idx.name, columns: idx.columns, unique: idx.unique }));
  const lines = [
    `DDL 预览（${isAlter ? "ALTER" : "CREATE"}） — ${contract.contractId}`,
    `迁移文件：${migrationFile}`,
    `数据库：${contract.database}`,
    "",
    ...(args.detail === "full" ? ["```sql", migrationSql, "```"] : ["SQL 正文已保留在 structuredContent.migrationSql；需要文本正文时传 detail=full。"]),
    "",
    `Expand-Contract 阶段：${expandContractPhases.map((p) => `${p.phase}(${p.operations.length})`).join(" → ") || "不适用"}`,
    indexes.length > 0 ? `自定义索引：${indexes.length} 个` : "无自定义索引（仅默认 COMPANY_ID+DELETE_FLAG 联合索引）",
    "",
    "本预览只读；写入仍需通过 wls_be_codegen plan/apply 携带 planHash 与 confirmApply。",
  ];
  return toolResult(lines.join("\n"), {
    ok: true,
    state: "previewed",
    contractId: contract.contractId,
    migrationFile,
    migrationKind: isAlter ? "ALTER" : "CREATE",
    database: contract.database,
    migrationSql,
    expandContractPhases,
    indexes,
  });
}

function handleExportPermissions(args) {
  const root = projectRoot();
  let file;
  try {
    file = readableProjectFile(root, args.contract, "后端契约");
  } catch (error) {
    return blockedResult(error.message, "invalid-input");
  }
  const permissionExport = require("../../lib/permission-export");
  const plan = permissionExport.buildPermissionExportPlan(file, { projectRoot: root, output: args.output });
  if (!plan.ok) return blockedResult(`契约校验失败\n${validationText(plan)}`, "invalid-contract", { errors: plan.errors });
  if (args.confirmApply !== true) {
    return previewResult(`权限码导出预览：${plan.inventory.rows.length} 个权限码。确认后携带 planHash=${plan.planHash} 并传 confirmApply: true。`, permissionExport.publicPermissionExportPlan(plan));
  }
  const result = permissionExport.applyPermissionExportPlan(plan, {
    confirm: true,
    planHash: args.planHash,
    allowProductionWrites: args.allowProductionWrites === true,
  });
  if (!result.ok) return blockedResult(`权限码导出零写入：${result.reason}`, result.reason, result);
  return completedResult(`✅ 已导出 ${result.inventory.rows.length} 个权限码到 ${result.output}`, result);
}

function handleConfig(args) {
  const root = projectRoot();
  const subcommand = args.subcommand;
  if (subcommand === "doctor") {
    const result = require("../../lib/task-runtime").configDoctor(root, {
      probe: args.probe === true,
      probeTimeoutMs: typeof args.probeTimeoutMs === "number" ? args.probeTimeoutMs : 3000,
    }, { runId: args.runId });
    const lines = result.checks.map((c) => `${c.ok ? "✅" : (c.severity === "warn" ? "⚠️ " : "❌")} ${c.id}: ${c.detail}${!c.ok && c.fix ? `\n  → ${c.fix}` : ""}`);
    return toolResult(lines.join("\n"), result, !result.ok);
  }
  if (subcommand === "init") {
    const configInit = require("../../lib/config-init");
    const plan = configInit.buildInitPlan(root, {
      project: args.project,
      module: args.module,
      port: typeof args.port === "number" ? args.port : undefined,
      datasourceType: args.datasourceType,
      dbCluster: args.dbCluster,
      customer: args.customer,
      overwrite: args.overwrite === true,
    });
    if (!plan.ok) {
      return blockedResult(`config init 失败：${plan.hint || plan.reason}`, plan.reason, plan);
    }
    if (args.confirmApply !== true) {
      return previewResult(`config init 预览：将生成 ${plan.actions.length} 个配置文件。确认后携带 planHash=${plan.planHash} 并传 confirmApply: true。`, { planHash: plan.planHash, actions: plan.actions.map((a) => ({ rel: a.rel, kind: a.kind, env: a.env, currentHash: a.currentHash })) });
    }
    const result = configInit.applyInitPlan(plan, {
      projectRoot: root,
      confirm: true,
      planHash: args.planHash,
      allowProductionWrites: args.allowProductionWrites === true,
    });
    if (!result.ok) return blockedResult(`config init apply 失败：${result.reason}`, result.reason, result);
    return completedResult(`✅ config init 完成：${result.applied.filter((a) => a.result === "created").length} 创建`, result);
  }
  if (subcommand === "migrate") {
    const envMatrix = require("../../lib/env-matrix");
    if (!args.to) return blockedResult("config migrate 需要 to 参数", "invalid-input");
    const plan = envMatrix.buildMigrationPlan(root, { to: args.to, from: args.from });
    if (!plan.ok) return blockedResult(`config migrate 失败：${plan.reason}${plan.customer ? "（" + plan.customer + "）" : ""}`, plan.reason);
    if (args.confirmApply !== true) {
      return previewResult(`config migrate 预览：${plan.from} → ${plan.to}，${plan.diffs.length} 项差异，${plan.actions.length} 个文件。planHash: ${plan.planHash}`, envMatrix.publicMigrationPlan(plan));
    }
    const result = envMatrix.applyMigrationPlan(plan, {
      projectRoot: root,
      confirm: true,
      planHash: args.planHash,
      allowProductionWrites: args.allowProductionWrites === true,
    });
    if (!result.ok) return blockedResult(`config migrate apply 失败：${result.reason}`, result.reason);
    return completedResult(`✅ config migrate 完成：${plan.from} → ${plan.to}，生成 ${result.applied.length} 个文件`, result);
  }
  if (subcommand === "fix") {
    const configFix = require("../../lib/config-fix");
    const plan = configFix.buildFixPlan(root);
    if (!plan.ok) return blockedResult(repairFailure(plan), plan.reason);
    if (args.confirmApply !== true) {
      return previewResult(`config fix 预览：${plan.summary.total} 处明文敏感信息，可修复 ${plan.summary.fixed}。planHash: ${plan.planHash}`, configFix.publicFixPlan(plan));
    }
    const result = configFix.applyFixPlan(plan, {
      projectRoot: root,
      confirm: true,
      planHash: args.planHash,
      allowProductionWrites: args.allowProductionWrites === true,
    });
    if (!result.ok) return blockedResult(`config fix ${repairFailure(result)}`, result.reason, result);
    return completedResult(`✅ config fix 完成：修复 ${result.closure.fixed}，剩余 ${result.closure.remaining}`, result);
  }
  return blockedResult(`未知 config 子命令：${subcommand}（支持 doctor/init/migrate/fix）`, "invalid-input");
}

function handleTroubleshoot(args) {
  const ts = require("../../lib/troubleshoot");
  if (args.readbackFile !== undefined) {
    if (args.logFile !== undefined || args.keyword !== undefined || args.list === true) return blockedResult("readbackFile 与 logFile、keyword、list 不能同时使用", "invalid-input");
    try {
      const { inspectReadback, formatReadback } = require("../../lib/readback-evidence");
      const result = inspectReadback(projectRoot(), args.readbackFile, { runId: args.runId });
      return toolResult(formatReadback(result), result);
    } catch (error) { return blockedResult(error.message, "invalid-readback-input"); }
  }
  if (args.runId !== undefined && args.logFile === undefined) return blockedResult("runId 仅用于 logFile 或 readbackFile", "invalid-input");
  if (args.logFile !== undefined) {
    if (args.keyword || args.list === true) return blockedResult("logFile 与 keyword/list 不能同时使用", "invalid-input");
    try {
      const result = require("../../lib/task-runtime").runtimeLog(projectRoot(), args.logFile, { runId: args.runId });
      const recent = result.findings.slice(-3).map(item =>
        `${item.title}（${result.file} ${item.line === null ? "窗口行" : "行"}${item.line ?? item.lineInWindow}）`);
      return toolResult([`日志巡检完成：${result.summary.signals} 个信号，${result.summary.errors} 个严重信号；修复未验证。`, ...recent, result.limits].join("\n"), result);
    } catch (error) { return blockedResult(error.message, "invalid-log-input"); }
  }
  if (args.list === true) {
    return toolResult("故障诊断项：\n" + ts.listAllDiagnostics().map((d) => `  ${d.id}: ${d.title}`).join("\n"), { ok: true, list: ts.listAllDiagnostics() });
  }
  if (!args.keyword) return blockedResult("troubleshoot 需要 keyword、logFile、readbackFile 或 list=true", "invalid-input");
  const result = ts.troubleshoot(args.keyword);
  return toolResult(result.output, result, !result.ok);
}

function handleTask(args) {
  const router = require("../../lib/task-router");
  const runtime = require("../../lib/task-runtime");
  if (args.apply !== undefined) return blockedResult("task 是只读指挥层；实际写入必须走现有计划、确认与回滚链", "invalid-input");
  if (args.mode === "status") {
    const result = runtime.status(projectRoot(), { runId: args.runId, eventId: args.eventId });
    return toolResult(result.historyOnly ? "" : runtime.observation.formatStatus(result), result, result.ok === false);
  }
  if (args.eventId !== undefined) return blockedResult("读取历史证据请传 mode=status、runId 和 eventId。", "invalid-input");
  if (args.list === true) return toolResult("任务类型：\n" + router.listTasks().map((item) => `${item.id}: ${item.name}`).join("\n"), { ok: true, list: router.listTasks() });
  if (!args.input && !args.type) return blockedResult("task 需要 input 或 type 参数，或 list=true", "invalid-input");
  const result = runtime.task(projectRoot(), args.input || "", { type: args.type, persist: !["route", "explain"].includes(args.mode), runId: args.runId, targets: args.targetFile ? [args.targetFile] : [] });
  const lines = [runtime.observation.formatDecision(result), "计划尚未执行，模型读取尚未验证"];
  if (result.eventId) lines.push(`本条证据用 wls_be_task 传 mode=status、原 runId 和 eventId=${result.eventId} 查看。`);
  if (result.taskId && result.decision.status !== "baseline") lines.push(router.formatTaskPlan(result, { targetFile: args.targetFile }));
  return toolResult(lines.join("\n"), result, result.decision.status === "gap" || result.decision.status === "ambiguous");
}

function handleCatalog(args) {
  const catalog = require("../../lib/project-catalog");
  const root = projectRoot();
  if (args.mode === "integration-audit") {
    const result = require("../../lib/integration-contract").auditIntegrationUtilities(root, { module: args.module });
    if (!result.summary) return blockedResult((result.errors || []).map((item) => `${item.path}: ${item.message}`).join("\n"), "invalid-input", result);
    return toolResult(
      `${result.ok ? "✅" : "❌"} 集成工具审计：扫描 ${result.scannedFiles} 个 Java 文件，发现 ${result.summary.utilities} 个实现、${result.summary.duplicates} 组重复`,
      result,
      !result.ok,
    );
  }
  if (args.mode === "show") {
    if (args.module) {
      const value = catalog.readModuleCatalog(root, args.module);
      if (!value) return blockedResult(`模块目录快照不存在：${args.module}`, "catalog-missing");
      const summary = catalog.summarizeCatalog(value);
      if (args.section) {
        const slice = catalog.catalogSlice(value, args.section, { limit: args.limit, cursor: args.cursor });
        if (!slice.ok) return blockedResult(slice.errors[0].message, "invalid-input", slice);
        return toolResult(`Catalog 分区：${value.module.id}.${args.section}；${slice.items.length}/${slice.total}，nextCursor=${slice.nextCursor}`, slice);
      }
      if (args.detail !== "full") return toolResult(`Catalog 摘要：${value.module.id}，资源 ${summary.resources}，证据文件 ${summary.evidenceFiles}`, { ok: true, state: "read", detail: "summary", catalog: summary });
      return toolResult(`Catalog 完整数据已放入 structuredContent.catalog：${value.module.id}`, { ok: true, state: "read", detail: "full", catalog: value });
    }
    const file = path.join(root, catalog.CATALOG_ROOT, "project-catalog.json");
    if (!fs.existsSync(file)) return blockedResult("项目目录快照不存在", "catalog-missing");
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    const summary = {
      schemaVersion: value.schemaVersion,
      project: value.project,
      catalogHash: value.catalogHash,
      modules: Array.isArray(value.modules) ? value.modules.length : Object.keys(value.modules || {}).length,
    };
    if (args.detail !== "full") return toolResult(`项目 Catalog 摘要：模块 ${summary.modules}`, { ok: true, state: "read", detail: "summary", catalog: summary });
    return toolResult("项目 Catalog 完整数据已放入 structuredContent.catalog", { ok: true, state: "read", detail: "full", catalog: value });
  }
  if (args.mode === "check") {
    if (!args.module) return blockedResult("catalog check 必须指定当前 module", "module-required");
    const result = catalog.checkModuleFreshness(root, args.module);
    const output = catalog.publicFreshnessResult(result, { detail: args.detail });
    return toolResult(result.ok ? `✓ ${args.module} 目录快照新鲜；只扫描当前模块` : `✗ ${args.module} 目录缺失或过期`, output, !result.ok);
  }
  const plan = catalog.buildCatalogPlan(root, { module: args.module, full: args.full === true });
  if (!plan.ok) return blockedResult((plan.errors || []).map((item) => `${item.path}: ${item.message}`).join("\n"), "catalog-plan-invalid", plan);
  const preview = catalog.publicCatalogPlan(plan);
  if (args.mode === "plan") {
    return toolResult(`目录预览：扫描 ${plan.scannedModules.join(", ")}；复用快照 ${plan.reusedModules.join(", ") || "无"}\nplanHash: ${plan.planHash}`, preview, plan.blocking);
  }
  if (args.confirmApply !== true) return blockedResult("catalog apply 必须传 confirmApply=true", "confirm-required", { currentPlanHash: plan.planHash });
  const result = catalog.applyCatalogPlan(plan, {
    confirm: true,
    planHash: args.planHash,
    allowProductionWrites: args.allowProductionWrites === true,
  });
  if (!result.ok) return blockedResult(`Catalog 零写入：${result.reason}`, result.reason, result);
  return completedResult(`✓ Catalog 已刷新；实际扫描 ${result.scannedModules.join(", ")}；其他模块只复用快照`, result);
}

function handleContext(args) {
  const result = require("../../lib/context-planner").recordContextPlan(projectRoot(), {
    runId: args.runId,
    module: args.module,
    task: args.task,
    keywords: args.keywords,
    maxFiles: args.maxFiles,
    maxBytes: args.maxBytes,
    maxTokens: args.maxTokens,
    maxHops: args.maxHops,
  });
  if (!result.ok) {
    const details = (result.errors || []).map(item => item.message);
    if (result.refreshCommand) details.push("请先预览 " + result.refreshCommand);
    return blockedResult(details.join("\n"), result.reason, result);
  }
  return toolResult(
    `上下文包：${result.module}；边界验证=${result.boundaryStatus}；本次验证=${result.validationStatus}；runId=${result.runId}；扫描模块 ${result.scanPolicy.scannedModules.join(", ")}；加载一跳快照 ${result.scanPolicy.loadedSnapshotModules.join(", ") || "无"}；选择 ${result.selection.selectedFiles} 个文件 / 约 ${result.selection.selectedTokens} tokens` + require("../../lib/business-sources").formatSources(result.businessSources),
    result,
  );
}

function handleCommit(args) {
  const policy = require("../../lib/commit-policy");
  const root = projectRoot();
  let result;
  if (args.mode === "validate") {
    if (!args.message) return blockedResult("commit validate 必须提供 message", "message-required");
    result = policy.validateMessage(root, args.message);
  } else if (args.mode === "check") {
    if (!args.range) return blockedResult("commit check 必须提供 range", "range-required");
    result = policy.validateRange(root, args.range);
  } else result = policy.doctor(root);
  const failures = result.errors || result.invalid || [];
  const text = result.ok
    ? `✓ commit ${args.mode} 通过${result.checked !== undefined ? `；检查 ${result.checked} 个提交` : ""}`
    : failures.map((item) => item.errors ? item.errors.map((entry) => entry.message).join("；") : item.message).join("\n") || result.reason;
  return toolResult(text, result, !result.ok);
}

function handleTest(args) {
  const root = projectRoot();
  let file;
  try {
    file = readableProjectFile(root, args.contract, "后端契约");
  } catch (error) {
    return blockedResult(error.message, "invalid-input");
  }
  const testCodegen = require("../../lib/test-codegen");
  if (args.mode === "scenarios") {
    const result = testCodegen.listServiceTestScenarios(file, { projectRoot: root });
    if (!result.ok) return blockedResult(`契约校验失败\n${validationText(result)}`, "invalid-contract", { errors: result.errors });
    return toolResult(`共 ${result.scenarioCount} 个测试场景，含新增及更新冲突。尚未执行测试。`, result);
  }
  const result = testCodegen.generateServiceTest(file, { projectRoot: root });
  if (!result.ok) return blockedResult(`契约校验失败\n${validationText(result)}`, "invalid-contract", { errors: result.errors });
  const includeSource = args.includeSource === true || args.detail === "full";
  const text = includeSource
    ? `✅ ${result.scenarioCount} 个测试场景；源码见 structuredContent.content。`
    : `✅ 已生成 ${result.scenarioCount} 个测试场景；需要源码时传 detail=full 或 includeSource=true。`;
  return toolResult(text, { ok: true, scenarioCount: result.scenarioCount, ...(includeSource ? { content: result.content } : {}) });
}

function handleReview(args) {
  const root = projectRoot();
  const mode = args.mode;
  if (mode === "run") {
    const engine = require("../../lib/review");
    const runtime = require("../../lib/task-runtime");
    const handle = runtime.observation.beginExecution({ ...runtime.executionOptions(root, { runId: args.runId, targets: runtime.checkTargets(root) }), tool: "backend-change-review", readOnlyVerification: true });
    const result = engine.runReview(root, {
      base: args.base,
      staged: args.staged === true,
      module: args.module,
      quick: args.quick === true,
      rules: args.rules,
      limit: args.limit,
    });
    const output = { ...engine.publicReview(result), runId: handle.metadata.runId, receipt: runtime.reviewFinish(handle, result) };
    const text = result.reason
      ? `审查失败：${result.error || result.reason}`
      : `review ${result.decision.toUpperCase()}：新增 ${result.findingCount}，阻断 ${result.blockerCount}，基线 ${result.existingCount}，豁免 ${result.suppressedCount}`;
    return toolResult(text, output, !result.ok);
  }
  if (["baseline-plan", "baseline-apply"].includes(mode)) {
    const engine = require("../../lib/review");
    const gate = require("../../lib/quality-gate");
    const plan = engine.buildReviewBaselinePlan(root, { module: args.module });
    if (!plan.ok) return blockedResult(`无法建立审查基线：${plan.reason}`, plan.reason, plan);
    if (mode === "baseline-plan") {
      const preview = { ...gate.publicBaselinePlan(plan), reviewSummary: plan.reviewSummary };
      return previewResult(`审查基线预览：${preview.metadata.findings} 个 fingerprint；planHash=${preview.planHash}`, preview);
    }
    const result = gate.applyBaselinePlan(plan, { confirm: args.confirmApply === true, planHash: args.planHash, allowProductionWrites: args.allowProductionWrites === true });
    return result.ok ? completedResult(`审查基线已写入：${result.rel}`, result) : blockedResult(`审查基线零写入：${result.reason}`, result.reason, result);
  }
  if (mode === "adapter-inspect") {
    const result = require("../../lib/integration-adapter").inspectIntegrationAdapters(root, { module: args.module });
    return toolResult(`平台适配 ${result.readiness}：评估 ${result.summary.evaluated} 个 binding，error=${result.summary.errors}`, result, !result.ok);
  }
  if (["adapter-plan", "adapter-apply"].includes(mode)) {
    const engine = require("../../lib/integration-adapter");
    const plan = engine.buildAdapterImplementationPlan(root, { bindingId: args.binding, recipeId: args.recipe, variables: args.variables });
    if (!plan.ok) return blockedResult(`无法建立平台适配实现计划：${plan.reason}`, plan.reason, plan);
    if (mode === "adapter-plan") {
      const preview = engine.publicAdapterImplementationPlan(plan);
      return previewResult(`平台适配实现预览：${preview.action} ${preview.rel}；planHash=${preview.planHash}`, preview);
    }
    const result = engine.applyAdapterImplementationPlan(plan, { confirm: args.confirmApply === true, planHash: args.planHash, allowProductionWrites: args.allowProductionWrites === true });
    return result.ok ? completedResult(`平台适配实现已新增：${result.rel}`, result) : blockedResult(`平台适配实现零写入：${result.reason}`, result.reason, result);
  }
  if (mode === "assertion-inspect") {
    const result = require("../../lib/policy-assertions").inspectPolicyAssertions(root, { module: args.module });
    return toolResult(`项目断言 ${result.state}：评估 ${result.summary.evaluated}，error=${result.summary.errors}`, result, !result.ok);
  }
  if (["assertion-plan", "assertion-apply"].includes(mode)) {
    const engine = require("../../lib/policy-assertions");
    const plan = engine.buildAssertionFixPlan(root, { assertionIds: args.assertions, module: args.module });
    if (!plan.ok) return blockedResult(`无法建立项目断言修复计划：${plan.reason}`, plan.reason, plan);
    if (mode === "assertion-plan") {
      const preview = engine.publicAssertionFixPlan(plan);
      return previewResult(`项目断言修复预览：${preview.actions.length} 个文件；planHash=${preview.planHash}`, preview);
    }
    const result = engine.applyAssertionFixPlan(plan, { confirm: args.confirmApply === true, planHash: args.planHash, allowProductionWrites: args.allowProductionWrites === true });
    return result.ok ? completedResult(`项目断言修复完成：${result.applied.length} 个文件`, result) : blockedResult(`项目断言修复${repairFailure(result)}`, result.reason, result);
  }
  if (mode === "repair-advise") {
    const result = require("../../lib/repair").adviseRepairs(root, { module: args.module, rules: args.rules });
    return toolResult(`修复分级：auto-safe=${result.summary.autoSafe}，suggested=${result.summary.suggested}，manual=${result.summary.manual}`, result);
  }
  if (mode === "supply-chain") {
    const result = require("../../lib/supply-chain").inspectSupplyChain(root);
    return toolResult(`供应链 ${result.state}：依赖 ${result.inventory.dependencies}，error=${result.summary.errors}`, result, !result.ok);
  }
  return blockedResult(`不支持 review mode：${mode}`, "unsupported-mode");
}

module.exports = { handleCatalog, handleCodegen, handleCommit, handleConfig, handleContext, handleContract, handleDbPreview, handleDoctor, handleExportPermissions, handleFix, handleReview, handleTask, handleTest, handleTroubleshoot };
