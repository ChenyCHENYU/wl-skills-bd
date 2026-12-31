#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const pkg = require("../package.json");
const codegen = require("../lib/codegen");
const collaboration = require("../lib/collaboration");
const { loadContract } = require("../lib/contract");
const { runDoctor } = require("../lib/doctor");
const installer = require("../lib/installer");
const { inspectMcpConfiguration } = require("../lib/mcp-config.cjs");
const { requestedMcp } = require("../lib/project-integration.cjs");
const { resolveWithin, writeTextAtomic } = require("../lib/manifest");
const { formatReport } = require("../lib/reporters");
const safeFix = require("../lib/safe-fix");
const { repairFailure } = require("../lib/file-transaction");
const permissionExport = require("../lib/permission-export");
const { normalizeArguments, commandPositionals } = require("../lib/cli-arguments");
const { renderCommandHelp, createCommandDispatcher } = require("../lib/cli-catalog");

function has(args, flag) {
  return args.includes(flag);
}

function option(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

function keyValueOptions(args, name) {
  const values = {};
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== name || !args[index + 1]) continue;
    const raw = args[index + 1];
    const separator = raw.indexOf("=");
    if (separator <= 0) throw new Error(`${name} 必须使用 key=value`);
    const key = raw.slice(0, separator);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) throw new Error(`${name} 变量名非法：${key}`);
    values[key] = raw.slice(separator + 1);
    index += 1;
  }
  return values;
}

function targetRoot(args) {
  return path.resolve(option(args, "--target", process.cwd()));
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}


function printPlan(plan) {
  console.log(`配置：${plan.configuration.rel} → ${plan.integration.integration} / ${plan.integration.hosts.join(",")} / MCP：${plan.mcp.hosts.join(",") || "未选用"}`);
  const labels = {
    add: "+ 新增",
    update: "~ 更新",
    unchanged: "= 未变",
    conflict: "! 冲突",
    "remove-stale": "- 移除旧文件",
    "preserve-stale": "! 保留已修改旧文件",
    "stale-missing": "= 旧文件已不存在",
  };
  for (const item of plan.actions) {
    console.log(`${labels[item.action] || item.action}  ${item.rel}`);
  }
  for (const item of plan.mcp.diagnostics) console.log(`MCP ${item.hostId}：${item.status === "unsupported-manual" ? "请在客户端手动配置服务" : item.message || item.reason}`);
  console.log(`\n汇总：${JSON.stringify(plan.summary)}`);
}

function printCodegenPlan(plan) {
  if (!plan.ok) {
    for (const error of plan.errors || []) console.error(`${error.path}: ${error.message}`);
    return;
  }
  const labels = {
    add: "+ 新增",
    update: "~ 更新",
    unchanged: "= 未变",
    conflict: "! 冲突",
    "remove-stale": "- 移除过期产物",
    "preserve-stale": "! 保留已修改的过期产物",
    "stale-missing": "= 过期产物已不存在",
  };
  for (const item of plan.actions) {
    console.log(`${labels[item.action] || item.action}  ${item.rel}${item.reason ? ` (${item.reason})` : ""}`);
  }
  if (plan.javaCheck) console.log("Java 预检 " + (plan.javaCheck.reason || plan.javaCheck.status + "，" + plan.javaCheck.files.length + " 个文件"));
  if (plan.generatedTests?.length) console.log("写入后在测试所属模块单独执行 mvn -Dtest=" + plan.generatedTests.join(",") + " test，核对每个类的 Surefire 报告");
  for (const warning of plan.warnings || []) console.warn(`⚠ Profile 提示：${warning}`);
  if (plan.alterImpact) {
    const impact = plan.alterImpact;
    if (impact.mode === "machine") {
      console.log(`\nALTER 影响分析（机器）：${impact.columns.map((column) => `${column.column}（引用 ${column.references}，发现 ${column.errors}e/${column.warnings}w）`).join("；")}`);
    } else if (impact.mode === "manual-ref") {
      console.log(`\nALTER 影响分析（人工登记）：${impact.impactRef}`);
    }
  }
  if ((plan.openQuestions || []).length > 0) {
    console.log(`\n❓ 待人工确认的业务疑点（${plan.openQuestions.length} 项，apply 需 --questions-reviewed）：`);
    for (const question of plan.openQuestions) console.log(`  [${question.id}] ${question.question}`);
  }
  console.log(`\nplanHash: ${plan.planHash}`);
  console.log(`汇总：${JSON.stringify(plan.summary)}`);
}

function commandInstall(command, args) {
  const mcp = requestedMcp(args);
  commandPositionals(args, ["--target", "--hosts", "--editor", "--integration", "--plan-hash"],
    ["--mcp", "--no-mcp", "--dry-run", "--json", "--confirm", "--force", "--allow-production-writes"], 0);
  const root = targetRoot(args);
  const dryRun = has(args, "--dry-run");
  const force = has(args, "--force");
  const plan = installer.buildPlan(root, { hosts: option(args, "--hosts"), editor: option(args, "--editor"), integration: option(args, "--integration"), mcp });
  const publicPlan = installer.publicInstallPlan(plan);
  const preview = command === "diff" || dryRun || !has(args, "--confirm");
  if (preview) {
    if (has(args, "--json")) printJson(publicPlan);
    else {
      console.log(`[wl-skills-bd] ${command} → ${root} (preview)\n`);
      printPlan(publicPlan);
      console.log(`planHash: ${plan.planHash}`);
    }
  }
  if (command === "diff") {
    return plan.actions.some((item) => !["unchanged", "stale-missing"].includes(item.action)) ? 1 : 0;
  }
  if (preview) return 0;
  const result = installer.applyPlan(plan, {
    confirm: true,
    planHash: option(args, "--plan-hash"),
    force,
    allowProductionWrites: has(args, "--allow-production-writes"),
  });
  if (result.ok) result.mcp = publicPlan.mcp.hosts.map(host => {
    const { status, connection } = inspectMcpConfiguration({ projectRoot: root, packageName: pkg.name, host });
    return { host, status, connection };
  });
  if (has(args, "--json")) printJson({ plan: publicPlan, result });
  else if (result.blocked && result.blocked.length) {
    console.error("存在本地修改冲突，本次未写入。请先核对 " + result.blocked.map(item => item.rel).join("、"));
    if (result.blocked.some(item => item.managedMcp)) console.error("已保留自定义 MCP 设置。请核对同名服务和客户端配置，--force 不会覆盖这些设置。");
  } else if (!result.ok) {
    console.error(`\n安装写入失败：${result.reason}${result.message ? `；${result.message}` : ""}`);
    if (result.rolledBack) console.error("已自动恢复到执行前状态，没有保留半安装结果。");
  } else {
    console.log(`✅ 已按 planHash 写入/核对 ${result.applied.length} 个受管文件；备份编号 ${result.backupId}`);
    const configured = result.mcp.filter(item => item.status === "configured");
    if (configured.length) console.log(`MCP 配置已核对，请重载 ${configured.map(item => item.host).join("、")} 并核对工具列表。`);
    if (result.mcp.some(item => item.status === "runtime-missing")) console.log(`MCP 缺少项目本地执行器。请在目标项目安装 ${pkg.name}，再重载客户端。`);
    for (const item of result.mcp.filter(item => !["configured", "runtime-missing"].includes(item.status))) {
      console.log(`MCP 需核对 ${item.host}，请运行 wl-skills-bd doctor-host --host ${item.host} --json。`);
    }
  }
  return result.ok ? 0 : 2;
}

function commandClean(args) {
  const root = targetRoot(args);
  const plan = installer.buildCleanPlan(root);
  if (!plan.ok) {
    if (has(args, "--json")) printJson(plan);
    else console.error(`无法 clean：${plan.reason}`);
    return 1;
  }
  if (has(args, "--dry-run") || !has(args, "--confirm")) {
    if (has(args, "--json")) printJson(installer.publicCleanPlan(plan));
    else console.log(`清理预览：${JSON.stringify(installer.publicCleanPlan(plan).summary)}\nplanHash: ${plan.planHash}`);
    return 0;
  }
  const result = installer.applyCleanPlan(plan, {
    confirm: true,
    planHash: option(args, "--plan-hash"),
    allowProductionWrites: has(args, "--allow-production-writes"),
  });
  if (has(args, "--json")) printJson({ plan: installer.publicCleanPlan(plan), result });
  else if (!result.ok) console.error(`无法 clean：${result.reason}`);
  else console.log(`移除 ${result.removed.length} 个受管文件；保留 ${result.preserved.length} 个本地修改文件；备份编号 ${result.backupId}。`);
  return result.ok ? 0 : 1;
}

function commandCheck(args) {
  const result = installer.check(targetRoot(args));
  if (has(args, "--json")) printJson(result);
  else {
    console.log(result.ok ? `✅ 安装完整：v${result.version}` : "❌ 安装不完整或存在漂移");
    for (const item of result.drift || []) console.log(`  ${item.status}: ${item.rel}`);
    for (const error of result.errors || []) console.log(`  ${error}`);
  }
  return result.ok ? 0 : 1;
}

function showValidationReceipt(observation, root, receipt) {
  const record = observation.attachNotice({ ...receipt }, { projectRoot: root });
  console.error(`[WL CLI] 本次工具=wl-skills-bd validate\n${observation.formatExecutionReceipt(record)}`);
}

function commandValidate(args) {
  const root = targetRoot(args);
  let positionals;
  try { positionals = commandPositionals(args, ["--target", "--format", "--output", "--rules", "--run-id"], ["--json", "--quick", "--staged", "--strict"], 1); }
  catch (error) { console.error(error.message); return 1; }
  const positional = positionals[0];
  const selectedRules = option(args, "--rules");
  const rules = selectedRules ? selectedRules.split(",").map(value => value.trim()).filter(Boolean) : undefined;
  const format = has(args, "--json") ? "json" : option(args, "--format", "text");
  const runtime = require("../lib/task-runtime");
  const handle = runtime.validationStart(root, { runId: option(args, "--run-id"), requestedRules: rules, targets: runtime.checkTargets(root, positional) });
  let result;
  try {
    result = runtime.validate(root, {
      scanRel: positional,
      quick: has(args, "--quick"),
      rules,
    }, { staged: has(args, "--staged") });
  } catch (error) {
    const receipt = runtime.observation.finishExecution(handle, { exitCode: 1, validationStatus: "unverified", checks: [], checkedFiles: [], errorCode: error.code || error.name, summary: { reason: "validator-input-error" }, artifacts: [] });
    if (has(args, "--json")) printJson({ ok: false, error: { code: "validator-input-error", message: error.message }, runId: handle.metadata.runId, receipt });
    else {
      if (format === "text") showValidationReceipt(runtime.observation, root, receipt);
      console.error(error.message);
    }
    return 1;
  }
  const strict = has(args, "--strict");
  result.receipt = runtime.validationFinish(handle, result, result.stats.error > 0 || (strict && result.stats.warn > 0) ? 1 : 0, strict);
  result.runId = handle.metadata.runId;
  if (format === "text") showValidationReceipt(runtime.observation, root, result.receipt);
  let rendered;
  try {
    rendered = formatReport(result, format);
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  const output = option(args, "--output");
  if (output) {
    try {
      const destination = resolveWithin(root, output);
      writeTextAtomic(destination, rendered);
      if (format !== "json") console.log(`报告已写入 ${destination}`);
    } catch (error) {
      console.error(`无法写入报告：${error.message}`);
      return 1;
    }
  } else {
    process.stdout.write(rendered);
  }
  return result.stats.error > 0 || (strict && result.status !== "passed") ? 1 : 0;
}

function commandDoctor(args, forceHost = false) {
  if (forceHost || has(args, "--host")) {
    const runtime = require("../lib/task-runtime");
    const result = runtime.doctorHost(targetRoot(args), option(args, "--host", "unspecified"));
    if (has(args, "--json")) printJson(result);
    else console.log(runtime.observation.formatHostDiagnostic(result));
    return result.entryReadiness === "ready" ? 0 : 1;
  }
  const result = runDoctor(targetRoot(args));
  if (has(args, "--json")) printJson(result);
  else {
    for (const item of result.checks) {
      console.log(`${item.ok ? "✅" : "❌"} ${item.id}: ${item.detail}`);
      if (!item.ok) console.log(`   → ${item.fix}`);
    }
  }
  return result.ok ? 0 : 1;
}

function commandCodegen(args) {
  const [subcommand = "help", contractArg, ...rest] = args;
  const allArgs = contractArg === undefined ? rest : [contractArg, ...rest];
  const root = targetRoot(allArgs);
  if (!contractArg || contractArg.startsWith("-")) {
    console.error("codegen 需要契约文件路径");
    return 1;
  }
  if (subcommand === "validate") {
    const result = loadContract(contractArg, { projectRoot: root });
    const sourceConsistency = result.ok
      ? require("../lib/db-spec").checkContractAgainstDbSpec(root, result.contract, { source: result.file, profile: result.profile })
      : null;
    const sourceErrors = sourceConsistency ? sourceConsistency.issues.filter((item) => item.severity === "error") : [];
    const output = {
      ok: result.ok && sourceErrors.length === 0,
      contractFile: result.file,
      contractId: result.contract && result.contract.contractId,
      profile: result.profile && result.profile.id,
      errors: [...(result.errors || []), ...sourceErrors.map((item) => ({ path: "$.databaseSource", message: item.message }))],
      warnings: [...(result.warnings || []), ...(sourceConsistency ? sourceConsistency.issues.filter((item) => item.severity === "warn").map((item) => item.message) : [])],
      sourceConsistency,
    };
    if (has(allArgs, "--json")) printJson(output);
    else if (output.ok) {
      console.log(`✅ 契约有效：${output.contractId} (${output.profile})`);
      for (const warning of output.warnings) console.warn(`⚠ Profile 提示：${warning}`);
    }
    else for (const error of output.errors) console.error(`${error.path}: ${error.message}`);
    return output.ok ? 0 : 1;
  }
  if (!["plan", "apply"].includes(subcommand)) {
    console.error(`未知 codegen 子命令：${subcommand}`);
    return 1;
  }
  const plan = codegen.buildPlan(contractArg, { projectRoot: root });
  if (subcommand === "plan") {
    if (has(allArgs, "--json")) printJson(codegen.publicPlan(plan));
    else printCodegenPlan(plan);
    return plan.ok ? 0 : 1;
  }
  const result = codegen.applyPlan(plan, {
    confirm: has(allArgs, "--confirm"),
    force: has(allArgs, "--force"),
    requireComplete: has(allArgs, "--require-complete"),
    questionsReviewed: has(allArgs, "--questions-reviewed"),
    planHash: option(allArgs, "--plan-hash"),
  });
  if (has(allArgs, "--json")) printJson(result);
  else if (result.ok) console.log(`✅ 已按 planHash 写入 ${result.applied.length} 个受管产物`);
  else {
    console.error(`代码生成未写入：${result.reason || "契约校验失败"}`);
    if (result.expectedPlanHash) console.error(`当前 planHash: ${result.expectedPlanHash}`);
    if (result.hint) console.error(`提示：${result.hint}`);
    for (const question of result.openQuestions || []) console.error(`  ❓ [${question.id}] ${question.question}`);
    for (const item of (result.completion && result.completion.openQuestions) || []) console.error(`  未完成：${item}`);
    for (const item of result.blocked || []) console.error(`  冲突：${item.rel}`);
  }
  return result.ok ? 0 : 2;
}

function commandContract(args) {
  const [subcommand = "help", contractArg, ...rest] = args;
  const allArgs = contractArg === undefined ? rest : [contractArg, ...rest];
  const root = targetRoot(allArgs);
  if (subcommand === "seed") {
    const result = require("../lib/contract-seed").buildContractSeed(root, {
      table: option(allArgs, "--table"),
      database: option(allArgs, "--database"),
      profile: option(allArgs, "--profile"),
      rootPackage: option(allArgs, "--root-package"),
      module: option(allArgs, "--module"),
      entity: option(allArgs, "--entity"),
      contractId: option(allArgs, "--contract-id"),
    });
    if (has(allArgs, "--json") || result.ok) printJson(result);
    else for (const error of result.errors || []) console.error(`${error.path || error.code}: ${error.message}`);
    return result.ok ? 0 : 1;
  }
  if (["inspect", "migrate"].includes(subcommand)) {
    if (!contractArg || contractArg.startsWith("-")) {
      console.error(`contract ${subcommand} 需要契约文件路径`);
      return 1;
    }
    const compat = require("../lib/contract-compat");
    if (subcommand === "inspect") {
      const inspected = compat.loadContractCompat(contractArg, { projectRoot: root });
      const output = {
        ok: inspected.ok,
        file: inspected.file,
        contractKind: inspected.contractKind,
        codegenSafe: inspected.codegenSafe,
        descriptor: inspected.descriptor,
        errors: inspected.errors,
        warnings: inspected.warnings,
      };
      if (has(allArgs, "--json")) printJson(output);
      else {
        console.log(`${output.ok ? "✅" : "❌"} ${output.contractKind || "unknown"}；codegen=${output.codegenSafe ? "enabled" : "disabled"}`);
        for (const item of output.errors) console.error(`  ${item.code} ${item.path}: ${item.message}`);
        for (const item of output.warnings) console.warn(`  ${item.code} ${item.path}: ${item.message}`);
      }
      return output.ok ? 0 : 1;
    }
    const plan = compat.buildMigrationPlan(root, contractArg);
    if (!plan.ok) {
      if (has(allArgs, "--json")) printJson(plan);
      else for (const item of plan.errors || []) console.error(`${item.code || "K000"} ${item.path}: ${item.message}`);
      return 1;
    }
    if (!has(allArgs, "--confirm")) {
      const preview = compat.publicMigrationPlan(plan);
      if (has(allArgs, "--json")) printJson(preview);
      else {
        console.log(`迁移预览：${preview.contractKind}，${preview.actions.length} 个确定性动作，${preview.unresolved.length} 个待确认项`);
        for (const action of preview.actions) console.log(`  ${action.action} ${action.path}: ${action.reason}`);
        for (const item of preview.unresolved) console.log(`  待确认 ${item.path}: ${item.reason}`);
        console.log(`planHash: ${preview.planHash}`);
      }
      return preview.unresolved.length > 0 ? 2 : 0;
    }
    const result = compat.applyMigrationPlan(plan, {
      confirm: true,
      planHash: option(allArgs, "--plan-hash"),
      allowUnresolved: has(allArgs, "--allow-unresolved"),
      allowProductionWrites: has(allArgs, "--allow-production-writes"),
    });
    if (has(allArgs, "--json")) printJson(result);
    else if (result.ok) console.log(`✅ 契约迁移已写入：${result.rel}；备份：${result.backup || "无"}`);
    else console.error(`契约迁移零写入：${result.reason}`);
    return result.ok ? 0 : 2;
  }
  if (!contractArg || contractArg.startsWith("-")) {
    console.error("contract 需要后端契约文件路径");
    return 1;
  }
  const loaded = loadContract(contractArg, { projectRoot: root });
  if (!loaded.ok) {
    if (has(allArgs, "--json")) printJson({ ok: false, errors: loaded.errors });
    else for (const error of loaded.errors) console.error(`${error.path}: ${error.message}`);
    return 1;
  }
  const implementation = codegen.inspectImplementation(loaded.contract, root);
  const manifest = collaboration.buildManifest(loaded.contract, loaded.profile, loaded.deliveryProfile, {
    implementedOperations: implementation.implementedOperations,
  });
  if (subcommand === "show") {
    const format = option(allArgs, "--format", has(allArgs, "--json") ? "json" : "markdown");
    let content;
    if (format === "json") content = `${JSON.stringify(manifest, null, 2)}\n`;
    else if (format === "markdown") content = collaboration.renderMarkdown(manifest);
    else {
      console.error("contract show --format 只支持 json/markdown");
      return 1;
    }
    const output = option(allArgs, "--output");
    if (output) {
      const destination = resolveWithin(root, output);
      writeTextAtomic(destination, content);
      if (!has(allArgs, "--json")) console.log(`✅ 已写入验证后的协作契约：${output}`);
    } else process.stdout.write(content);
    return 0;
  }
  if (subcommand !== "diff") {
    console.error(`未知 contract 子命令：${subcommand}`);
    return 1;
  }

  const inputs = {
    frontend: option(allArgs, "--frontend"),
    openapi: option(allArgs, "--openapi"),
    permissions: option(allArgs, "--permissions"),
    kitApiMd: option(allArgs, "--kitApiMd") || option(allArgs, "--kit-api-md"),
  };
  if (!Object.values(inputs).some(Boolean)) {
    console.error("contract diff 至少需要 --frontend、--openapi、--permissions 或 --kitApiMd 之一");
    return 1;
  }
  const checks = {};
  try {
    if (inputs.frontend) {
      const file = resolveWithin(root, inputs.frontend);
      checks.frontend = collaboration.compareManifest(
        manifest,
        collaboration.readManifestArtifact(file),
        { strict: has(allArgs, "--strict") },
      );
    }
    if (inputs.openapi) {
      const file = resolveWithin(root, inputs.openapi);
      checks.openapi = collaboration.compareOpenApi(manifest, JSON.parse(fs.readFileSync(file, "utf8")));
    }
    if (inputs.permissions) {
      const file = resolveWithin(root, inputs.permissions);
      const content = fs.readFileSync(file, "utf8");
      const inventory = path.extname(file).toLowerCase() === ".json" ? JSON.parse(content) : content;
      checks.permissions = collaboration.comparePermissions(manifest, inventory, inputs.permissions);
    }
    if (inputs.kitApiMd) {
      const file = resolveWithin(root, inputs.kitApiMd);
      checks.kitApiMd = collaboration.compareKitApiMarkdown(
        manifest,
        fs.readFileSync(file, "utf8"),
        inputs.kitApiMd,
        { strict: has(allArgs, "--strict") },
      );
    }
  } catch (error) {
    if (has(allArgs, "--json")) printJson({ ok: false, errors: [{ code: "C000", path: "$", message: error.message }] });
    else console.error(`契约差异检查失败：${error.message}`);
    return 1;
  }
  const errors = Object.entries(checks).flatMap(([source, result]) => result.errors.map((item) => ({ source, ...item })));
  const warnings = Object.entries(checks).flatMap(([source, result]) => result.warnings.map((item) => ({ source, ...item })));
  const blockingWarnings = warnings.filter((item) => item.code !== "C113");
  const strictFailed = has(allArgs, "--strict") && blockingWarnings.length > 0;
  const result = {
    ok: errors.length === 0 && !strictFailed,
    contractId: loaded.contract.contractId,
    checks,
    errors,
    warnings,
    summary: { errors: errors.length, warnings: warnings.length, blockingWarnings: blockingWarnings.length },
  };
  if (has(allArgs, "--json")) printJson(result);
  else {
    console.log(result.ok ? "✅ 前后端/OpenAPI/权限契约无阻断差异" : "❌ 契约存在阻断差异");
    for (const item of errors) console.error(`  [${item.source}/${item.code}] ${item.path}: ${item.message}`);
    for (const item of warnings) console.log(`  [${item.source}/${item.code}] ${item.path}: ${item.message}`);
    console.log(`汇总：${errors.length} error，${warnings.length} warning`);
  }
  return result.ok ? 0 : 1;
}

function commandFix(args) {
  const [subcommand = "plan", ...rest] = args;
  if (has(rest, "--staged")) {
    if (subcommand !== "advise") throw new Error("--staged 仅支持 fix advise，禁止自动改写暂存内容");
    commandPositionals(rest, ["--target"], ["--json", "--staged"], 0);
    const { stagedAdvice, printAdvice } = require("../lib/java-advice");
    const result = stagedAdvice(require("../lib/java-check").checkJava(targetRoot(rest), { staged: true }));
    if (has(rest, "--json")) printJson(result);
    else printAdvice(result);
    return result.ok ? 0 : result.status === "invalid" ? 2 : 1;
  }
  if (subcommand === "advise") {
    const ruleValue = option(rest, "--rules");
    const result = require("../lib/repair").adviseRepairs(targetRoot(rest), {
      module: option(rest, "--module"),
      rules: ruleValue ? ruleValue.split(",").map((item) => item.trim()).filter(Boolean) : undefined,
    });
    if (has(rest, "--json")) printJson(result);
    else {
      console.log(`修复分级：auto-safe=${result.summary.autoSafe}，suggested=${result.summary.suggested}，manual=${result.summary.manual}，platform-adapter=${result.summary.platformAdapter}`);
      for (const item of result.source) console.log(`  ${item.remediation} ${item.rule} ${item.file}:${item.line}`);
      for (const item of result.policy) console.log(`  ${item.remediation} ${item.assertionId}`);
      for (const item of result.integration) console.log(`  ${item.remediation} ${item.bindingId} (${item.missingStages.join(",")})`);
    }
    return 0;
  }
  if (subcommand === "policy") {
    const [action = "plan", ...policyArgs] = rest;
    if (!["plan", "apply"].includes(action)) { console.error(`未知 fix policy 子命令：${action}`); return 1; }
    const assertionValue = option(policyArgs, "--assertions");
    const assertionIds = assertionValue ? assertionValue.split(",").map((item) => item.trim()).filter(Boolean) : undefined;
    const engine = require("../lib/policy-assertions");
    const plan = engine.buildAssertionFixPlan(targetRoot(policyArgs), { assertionIds, module: option(policyArgs, "--module") });
    if (!plan.ok) { if (has(policyArgs, "--json")) printJson(plan); else console.error(`无法建立项目断言修复计划：${plan.reason}`); return 1; }
    if (action === "plan") {
      const preview = engine.publicAssertionFixPlan(plan);
      if (has(policyArgs, "--json")) printJson(preview);
      else { console.log(`项目断言修复预览：${preview.actions.length} 个文件，人工项 ${preview.manual.length}`); console.log(`planHash: ${preview.planHash}`); }
      return 0;
    }
    const result = engine.applyAssertionFixPlan(plan, { confirm: has(policyArgs, "--confirm"), planHash: option(policyArgs, "--plan-hash"), allowProductionWrites: has(policyArgs, "--allow-production-writes") });
    if (has(policyArgs, "--json")) printJson(result);
    else if (result.ok) console.log(`✅ 项目断言修复完成：${result.applied.length} 个文件，复验 remaining=0`);
    else console.error(`项目断言修复${repairFailure(result)}`);
    return result.ok ? 0 : 2;
  }
  if (!["plan", "apply"].includes(subcommand)) {
    console.error(`未知 fix 子命令：${subcommand}`);
    return 1;
  }
  const root = targetRoot(rest);
  const valueOptions = new Set(["--target", "--rules", "--plan-hash"]);
  const positionals = [];
  for (let index = 0; index < rest.length; index += 1) {
    if (valueOptions.has(rest[index])) { index += 1; continue; }
    if (!rest[index].startsWith("-")) positionals.push(rest[index]);
  }
  const ruleValue = option(rest, "--rules");
  const rules = ruleValue ? ruleValue.split(",").map((value) => value.trim()).filter(Boolean) : undefined;
  let plan;
  try {
    plan = safeFix.buildFixPlan(root, { scanRel: positionals[0], rules });
  } catch (error) {
    console.error(`无法建立安全修复计划：${error.message}`);
    return 1;
  }
  if (!plan.ok) {
    if (has(rest, "--json")) printJson(plan);
    else console.error(`只允许安全自动修复 ${plan.safeRules.join("/")}；不支持：${plan.unsupported.join(", ")}`);
    return 1;
  }
  if (subcommand === "plan") {
    const output = safeFix.publicFixPlan(plan);
    if (has(rest, "--json")) printJson(output);
    else {
      console.log(`安全修复预览：${output.actions.length} 个文件，${output.selected} 个选中问题，${output.manual.length} 个人工项`);
      for (const action of output.actions) for (const edit of action.edits) console.log(`  ${edit.rule} ${action.rel}:${edit.line} ${edit.before} → ${edit.after}`);
      for (const item of output.manual) console.log(`  人工 ${item.rule} ${item.file}:${item.line} — ${item.reason}`);
      console.log(`planHash: ${output.planHash}`);
      console.log(`复扫报告：${output.reportRel}`);
    }
    return 0;
  }
  const result = safeFix.applyFixPlan(plan, {
    confirm: has(rest, "--confirm"),
    planHash: option(rest, "--plan-hash"),
  });
  if (has(rest, "--json")) printJson(result);
  else if (!result.ok) console.error(`安全修复${repairFailure(result)}${result.expectedPlanHash ? `；当前 planHash=${result.expectedPlanHash}` : ""}`);
  else console.log(`${result.closure.selectedOk ? "✅ 选中规则复扫通过" : "⚠️ 复扫尚未通过"}，已修改 ${result.applied.length} 个文件，剩余 ${result.closure.remaining} 项，报告 ${result.reportRel}`);
  return result.ok && result.closure.selectedOk ? 0 : result.ok ? 1 : 2;
}

function commandDb(args) {
  const [subcommand = "preview", contractArg, ...rest] = args;
  const allArgs = contractArg === undefined ? rest : [contractArg, ...rest];
  const root = targetRoot(allArgs);

  if (subcommand === "review") {
    if (!contractArg || contractArg.startsWith("-")) {
      console.error("db review 需要契约文件路径：wl-skills-bd db review wl-contract.json [--snapshot <file>] [--json]");
      return 1;
    }
    const dbSpec = require("../lib/db-spec");
    const loaded = loadContract(contractArg, { projectRoot: root });
    if (!loaded.ok) {
      for (const error of loaded.errors || []) console.error(`${error.path}: ${error.message}`);
      return 1;
    }
    let snapshotTables = null;
    const snapshot = option(allArgs, "--snapshot");
    if (snapshot) {
      const snapshotResult = require("../lib/db-drift").loadSnapshot(resolveWithin(root, snapshot));
      if (!snapshotResult.ok) {
        for (const error of snapshotResult.errors || []) console.error(`❌ ${error}`);
        return 1;
      }
      snapshotTables = snapshotResult.tables;
    }
    const reconciliation = dbSpec.reconcileContract(root, loaded.contract, {
      source: loaded.file,
      profile: loaded.profile,
      snapshotTables,
    });
    if (has(allArgs, "--json")) printJson(reconciliation);
    else {
      console.log(`表 ${reconciliation.table}（${reconciliation.database}）三方字段对账：文档${reconciliation.specConfigured ? "✅" : "❌未配置"} / 契约 / 快照${reconciliation.snapshotProvided ? "✅" : "—未提供"}`);
      console.log(`汇总：${JSON.stringify(reconciliation.summary)}`);
      console.log("\n字段 | 来源 | 文档类型 | 契约类型 | 快照类型 | 对账");
      for (const row of reconciliation.rows) {
        const mark = row.issues.some((issue) => issue.severity === "error") ? "❌"
          : row.issues.length > 0 ? "⚠️ " : "✅";
        console.log(`${mark} ${row.field} | ${row.origin} | ${(row.doc && row.doc.dbType) || "—"} | ${(row.contract && row.contract.dbType) || "—"} | ${(row.snapshot && row.snapshot.dbType) || "—"} | ${row.issues.length === 0 ? "一致" : row.issues.map((issue) => issue.message).join("；")}`);
      }
    }
    const output = option(allArgs, "--output");
    if (output) {
      const lines = [
        `# 数据库字段对账报告：${reconciliation.table}`,
        "",
        `- 数据库：${reconciliation.database}；快照：${reconciliation.snapshotProvided ? "已提供" : "未提供"}`,
        `- 汇总：${JSON.stringify(reconciliation.summary)}`,
        "",
        "| 字段 | 来源 | 文档类型 | 契约类型 | 快照类型 | 对账 |",
        "|---|---|---|---|---|---|",
        ...reconciliation.rows.map((row) => `| ${row.field} | ${row.origin} | ${(row.doc && row.doc.dbType) || "—"} | ${(row.contract && row.contract.dbType) || "—"} | ${(row.snapshot && row.snapshot.dbType) || "—"} | ${row.issues.length === 0 ? "一致" : row.issues.map((issue) => issue.message).join("；").replace(/\|/g, "\\|")} |`),
      ];
      writeTextAtomic(resolveWithin(root, output), `${lines.join("\n")}\n`);
      console.log(`\n报告已写入：${output}`);
    }
    return reconciliation.ok ? 0 : 1;
  }

  if (subcommand === "snapshot-template") {
    const drift = require("../lib/db-drift");
    const text = drift.snapshotTemplate(option(allArgs, "--database", "oracle"));
    const output = option(allArgs, "--output");
    if (output) {
      writeTextAtomic(resolveWithin(root, output), `${text}\n`);
      console.log(`快照导出指南已写入：${output}`);
    } else console.log(text);
    return 0;
  }

  if (subcommand === "snapshot-format") {
    try {
      commandPositionals(allArgs, ["--snapshot", "--environment", "--target-id", "--exported-at", "--target", "--output"], ["--json"], 0);
      const input = option(allArgs, "--snapshot");
      const result = require("../lib/db-drift").loadReleaseSnapshot(root, input, {
        environment: option(allArgs, "--environment"), targetId: option(allArgs, "--target-id"), exportedAt: option(allArgs, "--exported-at"),
      });
      const output = option(allArgs, "--output");
      if (!output) printJson(result);
      else {
        const destination = resolveWithin(root, output);
        const source = fs.realpathSync(resolveWithin(root, input));
        if (destination === resolveWithin(root, input) || fs.existsSync(destination) && fs.realpathSync(destination) === source) {
          throw new Error("格式化输出须与原始导出路径不同");
        }
        writeTextAtomic(destination, `${JSON.stringify(result, null, 2)}\n`);
      }
      return 0;
    } catch (error) {
      console.error(error.message);
      return 1;
    }
  }

  if (subcommand === "drift") {
    const snapshot = option(allArgs, "--snapshot");
    if (!snapshot) {
      console.error("db drift 需要 --snapshot <结构快照.json>（DBA/只读账号导出：[{table,columns:[...]}]）");
      return 1;
    }
    const drift = require("../lib/db-drift");
    let snapshotFile;
    try {
      snapshotFile = resolveWithin(root, snapshot);
    } catch (error) {
      console.error(`db drift 快照路径无效：${error.message}`);
      return 1;
    }
    const result = drift.detectDrift(root, snapshotFile, {
      tablePrefix: option(allArgs, "--prefix", ""),
    });
    if (has(allArgs, "--json")) printJson(result);
    else {
      for (const error of result.errors || []) console.error(`❌ ${error}`);
      for (const item of result.issues || []) {
        const mark = item.severity === "error" ? "❌" : "⚠️ ";
        console.log(`${mark} [${item.kind}] ${item.message}`);
      }
      console.log(`\n汇总：表 ${result.summary.tables}，期望表 ${result.summary.expectedTables || "?"}，error ${result.summary.errors}，warn ${result.summary.warns}，账本 ${result.summary.ledgerEntries} 条`);
    }
    return result.ok ? 0 : 1;
  }

  if (subcommand === "executed") {
    const drift = require("../lib/db-drift");
    const required = ["--table", "--column", "--ddl-plan-hash", "--migration-hash", "--approval-ref", "--source-ref", "--executed-at"];
    for (const flag of required) {
      if (!option(allArgs, flag)) {
        console.error(`db executed 需要 ${flag}（回执必须绑定事实源、审批、计划和迁移内容）`);
        return 1;
      }
    }
    const executedAt = option(allArgs, "--executed-at");
    const executedTime = Date.parse(executedAt);
    const entry = {
      table: option(allArgs, "--table"),
      column: option(allArgs, "--column"),
      ddlPlanHash: option(allArgs, "--ddl-plan-hash"),
      migrationHash: option(allArgs, "--migration-hash"),
      approvalRef: option(allArgs, "--approval-ref"),
      sourceRef: option(allArgs, "--source-ref"),
      executedBy: option(allArgs, "--by") || "dba",
      note: option(allArgs, "--note") || "",
      executedAt,
      expiresAt: option(allArgs, "--expires-at") || (Number.isFinite(executedTime) ? new Date(executedTime + 24 * 60 * 60 * 1000).toISOString() : ""),
    };
    const plan = drift.buildLedgerPlan(root, entry);
    if (!plan.ok) {
      if (has(allArgs, "--json")) printJson(plan);
      else for (const error of plan.errors || []) console.error(error);
      return 1;
    }
    if (!has(allArgs, "--confirm")) {
      const preview = drift.publicLedgerPlan(plan);
      if (has(allArgs, "--json")) printJson(preview);
      else {
        console.log(`DDL 台账写入预览：${entry.table}.${entry.column}，到期 ${entry.expiresAt}`);
        console.log(`planHash: ${plan.planHash}`);
      }
      return 0;
    }
    const result = drift.applyLedgerPlan(plan, {
      confirm: true,
      planHash: option(allArgs, "--plan-hash"),
      allowProductionWrites: has(allArgs, "--allow-production-writes"),
    });
    if (has(allArgs, "--json")) printJson(result);
    else if (!result.ok) console.error(`DDL 台账零写入：${result.reason}`);
    else console.log(`✅ 已记入 DDL 执行账本${result.idempotent ? "（幂等，无重复记录）" : ""}（${result.total} 条）：${result.file}`);
    return result.ok ? 0 : 2;
  }

  if (subcommand === "ledger") {
    const drift = require("../lib/db-drift");
    const ledger = drift.loadLedger(root);
    if (!ledger.ok) {
      if (has(allArgs, "--json")) printJson(ledger);
      else console.error(`DDL 执行账本损坏：${ledger.reason}`);
      return 1;
    }
    if (has(allArgs, "--json")) printJson(ledger);
    else if (ledger.executed.length === 0) console.log("DDL 执行账本为空");
    else for (const e of ledger.executed) {
      console.log(`${e.executedAt || e.recordedAt || "<unknown-time>"} ${e.table}.${e.column || "<legacy-wildcard>"} 审批:${e.approvalRef} 执行:${e.executedBy}${e.ddlPlanHash || e.planHash ? " plan:" + (e.ddlPlanHash || e.planHash) : ""}${e.note ? " — " + e.note : ""}`);
    }
    return 0;
  }

  if (subcommand !== "preview") {
    console.error(`未知 db 子命令：${subcommand}（支持 preview / review / drift / executed / ledger / snapshot-template / snapshot-format）`);
    return 1;
  }
  if (!contractArg || contractArg.startsWith("-")) {
    console.error("db preview 需要契约文件路径");
    return 1;
  }
  const loaded = loadContract(contractArg, { projectRoot: root });
  if (!loaded.ok) {
    if (has(allArgs, "--json")) printJson({ ok: false, errors: loaded.errors });
    else for (const error of loaded.errors) console.error(`${error.path}: ${error.message}`);
    return 1;
  }
  const dbSpec = require("../lib/db-spec");
  const sourceConsistency = dbSpec.checkContractAgainstDbSpec(root, loaded.contract, { source: loaded.file, profile: loaded.profile });
  const sourceErrors = sourceConsistency.issues.filter((item) => item.severity === "error");
  if (sourceErrors.length > 0) {
    if (has(allArgs, "--json")) printJson({ ok: false, errors: sourceErrors, sourceConsistency });
    else for (const error of sourceErrors) console.error(`数据库事实源门禁：${error.message}`);
    return 1;
  }
  const sourceTable = sourceConsistency.spec.tables.get(String(loaded.contract.entity.table).toLowerCase());
  const migrationSql = codegen.renderMigration(loaded.contract, loaded.profile, sourceTable);
  const migrationFile = codegen.migrationFileBase(loaded.contract);
  const isAlter = Boolean(loaded.contract.alter);
  const output = {
    ok: true,
    contractId: loaded.contract.contractId,
    migrationFile,
    migrationKind: isAlter ? "ALTER" : "CREATE",
    database: loaded.contract.database,
    migrationSql,
    indexes: loaded.contract.indexes || [],
    sourceConsistency: {
      ok: sourceConsistency.ok,
      fingerprint: sourceConsistency.fingerprint,
      specTables: sourceConsistency.spec.tables.size,
      warnings: sourceConsistency.issues.filter((item) => item.severity === "warn").map((item) => item.message),
    },
    executionPolicy: dbSpec.executionPolicy(loaded.contract.environment),
    note: "DDL 只生成不执行；结构正确性门禁所有环境一致。dev/sit 一次审批后连续执行，pre/prod 由 DBA/CD 按变更单执行。",
  };
  if (has(allArgs, "--json")) printJson(output);
  else {
    console.log(`契约 ${output.contractId} → ${output.migrationKind} ${output.migrationFile}`);
    console.log(output.migrationSql);
  }
  return 0;
}
function commandPermissions(args) {
  const [subcommand = "export", contractArg, ...rest] = args;
  const allArgs = contractArg === undefined ? rest : [contractArg, ...rest];
  const root = targetRoot(allArgs);
  if (subcommand !== "export") {
    console.error(`未知 permissions 子命令：${subcommand}（当前只支持 export）`);
    return 1;
  }
  if (!contractArg || contractArg.startsWith("-")) {
    console.error("permissions export 需要契约文件路径");
    return 1;
  }
  const plan = permissionExport.buildPermissionExportPlan(contractArg, {
    projectRoot: root,
    output: option(allArgs, "--output"),
  });
  if (!plan.ok) {
    if (has(allArgs, "--json")) printJson(plan);
    else for (const error of plan.errors) console.error(`${error.path}: ${error.message}`);
    return 1;
  }
  if (!has(allArgs, "--confirm")) {
    const preview = permissionExport.publicPermissionExportPlan(plan);
    if (has(allArgs, "--json")) printJson(preview);
    else {
      console.log(`权限码导出预览：${plan.inventory.rows.length} 个权限码，${plan.action} ${plan.outputRel}`);
      console.log(`planHash: ${plan.planHash}`);
    }
    return 0;
  }
  const result = permissionExport.applyPermissionExportPlan(plan, {
    confirm: true,
    planHash: option(allArgs, "--plan-hash"),
    allowProductionWrites: has(allArgs, "--allow-production-writes"),
  });
  if (has(allArgs, "--json")) printJson(result);
  else if (!result.ok) console.error(`权限码导出零写入：${result.reason}`);
  else console.log(`✅ 已导出 ${result.inventory.rows.length} 个权限码到 ${result.output}`);
  return result.ok ? 0 : 2;
}

function commandCatalog(args) {
  const catalog = require("../lib/project-catalog");
  const [subcommand = "plan", ...rest] = args;
  if (subcommand === "rules") {
    const ruleRegistry = require("../lib/rule-registry");
    const packageRoot = path.resolve(__dirname, "..");
    const result = ruleRegistry.checkRuleRegistry(packageRoot);
    if (has(rest, "--json")) printJson(result);
    else {
      for (const item of result.issues) {
        const mark = item.severity === "error" ? "❌" : item.severity === "warn" ? "⚠️ " : "ℹ️ ";
        console.log(`${mark} ${item.message}`);
      }
      console.log(`\n汇总：规则 ${result.summary.rules} 条，error ${result.summary.errors}，warn ${result.summary.warns}`);
    }
    return result.ok ? 0 : 1;
  }
  const root = targetRoot(rest);
  const moduleId = option(rest, "--module");
  if (subcommand === "show") {
    let result;
    if (moduleId) result = catalog.readModuleCatalog(root, moduleId);
    else {
      const file = path.join(root, catalog.CATALOG_ROOT, "project-catalog.json");
      result = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    }
    if (!result) {
      console.error(moduleId ? `模块目录快照不存在：${moduleId}` : "项目目录快照不存在");
      return 1;
    }
    const section = option(rest, "--section");
    if (has(rest, "--full")) printJson(result);
    else if (section) printJson(catalog.catalogSlice(result, section, { limit: option(rest, "--limit"), cursor: option(rest, "--cursor") }));
    else printJson(catalog.summarizeCatalog(result));
    return 0;
  }
  if (subcommand === "check") {
    if (!moduleId) {
      console.error("catalog check 必须指定 --module；不会隐式全量扫描");
      return 1;
    }
    const result = catalog.checkModuleFreshness(root, moduleId);
    if (has(rest, "--json")) printJson(catalog.publicFreshnessResult(result, { detail: has(rest, "--full") ? "full" : "summary" }));
    else console.log(result.ok ? `✓ ${moduleId} 目录快照新鲜；仅扫描了当前模块` : `✗ ${moduleId} 目录缺失或已过期`);
    return result.ok ? 0 : 1;
  }
  if (!["plan", "apply"].includes(subcommand)) {
    console.error(`未知 catalog 子命令：${subcommand}（支持 plan/apply/show/check）`);
    return 1;
  }
  const plan = catalog.buildCatalogPlan(root, { module: moduleId, full: has(rest, "--full") });
  if (!plan.ok) {
    if (has(rest, "--json")) printJson(plan);
    else for (const item of plan.errors || []) console.error(`${item.path}: ${item.message}`);
    return 1;
  }
  if (subcommand === "plan" || !has(rest, "--confirm")) {
    const preview = catalog.publicCatalogPlan(plan);
    if (has(rest, "--json")) printJson(preview);
    else {
      console.log(`目录预览：${plan.mode}；实际扫描 ${plan.scannedModules.join(", ")}；复用快照 ${plan.reusedModules.join(", ") || "无"}`);
      console.log(`一跳关联：${plan.linkedModules.join(", ") || "无"}；缺失快照：${plan.missingModules.join(", ") || "无"}`);
      console.log(`变更：${JSON.stringify(plan.summary)}；阻断冲突：${plan.diagnostics.errors.length}`);
      console.log(`planHash: ${plan.planHash}`);
    }
    return plan.blocking ? 2 : 0;
  }
  const result = catalog.applyCatalogPlan(plan, {
    confirm: true,
    planHash: option(rest, "--plan-hash"),
    allowProductionWrites: has(rest, "--allow-production-writes"),
  });
  if (has(rest, "--json")) printJson(result);
  else if (result.ok) console.log(`✓ 目录已刷新；实际扫描 ${result.scannedModules.join(", ")}；其他模块只复用快照`);
  else console.error(`✗ 目录零写入：${result.reason || "validation-failed"}`);
  return result.ok ? 0 : 2;
}

function commandContext(args) {
  const [subcommand = "plan", ...rest] = args;
  if (subcommand !== "plan") {
    console.error(`未知 context 子命令：${subcommand}（当前仅支持 plan）`);
    return 1;
  }
  const planner = require("../lib/context-planner");
  const result = planner.recordContextPlan(targetRoot(rest), {
    runId: option(rest, "--run-id"),
    module: option(rest, "--module"),
    task: option(rest, "--task", ""),
    keywords: option(rest, "--keywords", ""),
    maxFiles: option(rest, "--max-files"),
    maxBytes: option(rest, "--max-bytes"),
    maxTokens: option(rest, "--max-tokens"),
    maxHops: option(rest, "--max-hops"),
  });
  if (has(rest, "--json")) printJson(result);
  else if (!result.ok) {
    for (const item of result.errors || []) console.error(`${item.path || item.code}: ${item.message}`);
    if (result.refreshCommand) console.error(`请先执行：${result.refreshCommand}`);
  } else {
    console.log(`上下文包：${result.module}；边界验证=${result.boundaryStatus}；本次验证=${result.validationStatus}；runId=${result.runId}；扫描模块 ${result.scanPolicy.scannedModules.join(", ")}`);
    console.log(`加载一跳快照：${result.scanPolicy.loadedSnapshotModules.join(", ") || "无"}；关联源码目录扫描：否`);
    console.log(`选择 ${result.selection.selectedFiles} 个文件 / ${result.selection.selectedBytes} bytes / 约 ${result.selection.selectedTokens} tokens；contextHash: ${result.contextHash}`);
    if (result.businessSources) console.log(require("../lib/business-sources").formatSources(result.businessSources));
    for (const file of result.selection.files) console.log(`  ${file.role.padEnd(20)} ${file.rel} (${file.reason})`);
  }
  return result.ok ? 0 : 1;
}

function commandImpact(args) {
  const [subcommand = "field", ...rest] = args;
  if (subcommand !== "field") {
    console.error(`未知 impact 子命令：${subcommand}（当前仅支持 field）`);
    return 1;
  }
  const result = require("../lib/impact-analysis").analyzeFieldImpact(targetRoot(rest), {
    module: option(rest, "--module"),
    field: option(rest, "--field"),
    table: option(rest, "--table"),
    limit: option(rest, "--limit"),
    cursor: option(rest, "--cursor"),
  });
  if (has(rest, "--json")) printJson(result);
  else if (!result.matches) {
    for (const item of result.errors || []) console.error(`${item.code || "I000"} ${item.path}: ${item.message}`);
    if (result.candidates && result.candidates.length > 0) console.log(`候选字段：${result.candidates.join(", ")}`);
  } else {
    console.log(`${result.ok ? "✅" : "❌"} ${result.module}.${result.query.field}：命中 ${result.matches.length} 个契约，${result.evidence.total} 条引用证据`);
    console.log(`所有权：${result.ownership.owners.join(", ")}；边界 error=${result.diagnostics.errors}, warn=${result.diagnostics.warnings}`);
    for (const item of result.propagation.findings) console.log(`  ${item.severity} ${item.code} ${item.path}: ${item.message}`);
    for (const item of result.evidence.items) console.log(`  ${item.role.padEnd(13)} ${item.file}:${item.line} ${item.snippet}`);
    if (result.evidence.nextCursor !== null) console.log(`下一页：--cursor ${result.evidence.nextCursor}`);
  }
  return result.ok ? 0 : 1;
}

function commandIntegration(args) {
  const adapterSubcommand = args[0] || "inspect";
  if (["adapters", "plan", "apply"].includes(adapterSubcommand)) {
    const restArgs = args.slice(1);
    const root = targetRoot(restArgs);
    const engine = require("../lib/integration-adapter");
    if (adapterSubcommand === "adapters") {
      const result = engine.inspectIntegrationAdapters(root, { module: option(restArgs, "--module") });
      if (has(restArgs, "--json")) printJson(result);
      else {
        console.log(`${result.ok ? "✅" : "❌"} 平台适配：${result.readiness}，评估 ${result.summary.evaluated} 个 binding`);
        for (const item of result.bindings) console.log(`  ${item.id}: ${item.maturity} (${item.adapterId})`);
        for (const item of result.findings) console.log(`  ${item.severity} ${item.rule} ${item.binding || "config"}: ${item.message}`);
      }
      return result.ok ? 0 : 1;
    }
    let variables;
    try { variables = keyValueOptions(restArgs, "--var"); } catch (error) { console.error(error.message); return 1; }
    const plan = engine.buildAdapterImplementationPlan(root, { bindingId: option(restArgs, "--binding"), recipeId: option(restArgs, "--recipe"), variables });
    if (!plan.ok) { if (has(restArgs, "--json")) printJson(plan); else console.error(`无法建立平台适配实现计划：${plan.reason}`); return 1; }
    if (adapterSubcommand === "plan") {
      const preview = engine.publicAdapterImplementationPlan(plan);
      if (has(restArgs, "--json")) printJson(preview);
      else { console.log(`平台适配实现预览：${preview.action} ${preview.rel}`); console.log(`planHash: ${preview.planHash}`); }
      return 0;
    }
    const result = engine.applyAdapterImplementationPlan(plan, { confirm: has(restArgs, "--confirm"), planHash: option(restArgs, "--plan-hash"), allowProductionWrites: has(restArgs, "--allow-production-writes") });
    if (has(restArgs, "--json")) printJson(result);
    else if (result.ok) console.log(`✅ 平台适配实现已新增：${result.rel}；状态=${result.verification.readiness}`);
    else console.error(`平台适配实现零写入：${result.reason}`);
    return result.ok ? 0 : 2;
  }
  const [subcommand = "inspect", contractArg, ...rest] = args;
  const allArgs = contractArg === undefined ? rest : [contractArg, ...rest];
  const root = targetRoot(allArgs);
  const governance = require("../lib/integration-contract");
  let result;
  if (subcommand === "audit") {
    result = governance.auditIntegrationUtilities(root, { module: option(allArgs, "--module") });
  } else if (subcommand === "inspect") {
    if (!contractArg || contractArg.startsWith("-")) {
      console.error("integration inspect 需要契约文件路径");
      return 1;
    }
    const loaded = require("../lib/contract-compat").loadContractCompat(contractArg, { projectRoot: root });
    if (!loaded.ok) result = loaded;
    else if (loaded.contractKind === "integration-projection") {
      result = { ok: true, contractId: loaded.descriptor.contractId, contractKind: loaded.contractKind, ...governance.inspectLegacyProjection(loaded.raw) };
    } else {
      const integrations = loaded.raw.integrations || [];
      result = {
        ok: true,
        contractId: loaded.descriptor.contractId,
        contractKind: loaded.contractKind,
        readiness: integrations.length > 0 ? "complete" : "not-declared",
        integrations: integrations.map((item) => item.id),
        warnings: integrations.length > 0 ? [] : [{ code: "N202", severity: "warn", path: "$.integrations", message: "当前契约未声明跨系统集成" }],
      };
    }
  } else {
    console.error(`未知 integration 子命令：${subcommand}（支持 inspect/audit/adapters/plan/apply）`);
    return 1;
  }
  if (has(allArgs, "--json")) printJson(result);
  else if (subcommand === "audit") {
    if (!result.summary) for (const item of result.errors || []) console.error(`${item.path}: ${item.message}`);
    else {
      console.log(`${result.ok ? "✅" : "❌"} 集成工具审计：${result.summary.utilities} 个实现，${result.summary.duplicates} 组重复`);
      for (const item of result.findings) console.log(`  ${item.severity} ${item.code}: ${item.message}`);
    }
  } else {
    console.log(`${result.ok ? "✅" : "❌"} ${result.contractId || "unknown"}：${result.readiness || "invalid"}`);
    for (const item of result.warnings || []) console.log(`  ${item.code} ${item.path}: ${item.message}`);
  }
  return result.ok ? 0 : 1;
}

function commandReview(args) {
  const [subcommand = "run", ...rest] = args;
  const root = targetRoot(rest);
  const review = require("../lib/review");
  if (subcommand === "run") {
    const ruleValue = option(rest, "--rules");
    const runtime = require("../lib/task-runtime");
    const handle = runtime.observation.beginExecution({ ...runtime.executionOptions(root, { runId: option(rest, "--run-id"), targets: runtime.checkTargets(root) }), tool: "backend-change-review", readOnlyVerification: true });
    const result = review.runReview(root, {
      base: option(rest, "--base"), staged: has(rest, "--staged"), module: option(rest, "--module"),
      quick: has(rest, "--quick"), limit: option(rest, "--limit"),
      rules: ruleValue ? ruleValue.split(",").map((item) => item.trim()).filter(Boolean) : undefined,
    });
    const output = { ...review.publicReview(result), runId: handle.metadata.runId, receipt: runtime.reviewFinish(handle, result) };
    if (has(rest, "--json")) printJson(output);
    else if (result.reason) console.error(`审查失败：${result.error || result.reason}`);
    else {
      console.log(`${result.decision === "pass" ? "✅" : result.decision === "warn" ? "⚠️" : "❌"} review ${result.decision.toUpperCase()}：新增 ${result.findingCount}，阻断 ${result.blockerCount}，基线 ${result.existingCount}，豁免 ${result.suppressedCount}`);
      for (const item of result.blockers) console.log(`  ${item.severity} ${item.rule} ${item.file}:${item.line} ${item.message}`);
      for (const item of result.qualityGate.reasons) console.log(`  gate ${item.code}: ${item.message}`);
    }
    return result.ok ? 0 : 1;
  }
  if (subcommand === "baseline") {
    const [action = "plan", ...baselineArgs] = rest;
    if (!["plan", "apply"].includes(action)) { console.error(`未知 review baseline 子命令：${action}`); return 1; }
    const plan = review.buildReviewBaselinePlan(root, { module: option(baselineArgs, "--module") });
    if (!plan.ok) { if (has(baselineArgs, "--json")) printJson(plan); else console.error(`无法建立审查基线：${plan.reason}`); return 1; }
    const gate = require("../lib/quality-gate");
    if (action === "plan") {
      const preview = { ...gate.publicBaselinePlan(plan), reviewSummary: plan.reviewSummary };
      if (has(baselineArgs, "--json")) printJson(preview);
      else { console.log(`审查基线预览：${preview.metadata.findings} 个 fingerprint → ${preview.rel}`); console.log(`planHash: ${preview.planHash}`); }
      return 0;
    }
    const result = gate.applyBaselinePlan(plan, { confirm: has(baselineArgs, "--confirm"), planHash: option(baselineArgs, "--plan-hash"), allowProductionWrites: has(baselineArgs, "--allow-production-writes") });
    if (has(baselineArgs, "--json")) printJson(result);
    else if (result.ok) console.log(`✅ 审查基线已写入：${result.rel}`);
    else console.error(`审查基线零写入：${result.reason}`);
    return result.ok ? 0 : 2;
  }
  console.error(`未知 review 子命令：${subcommand}（支持 run/baseline）`);
  return 1;
}

function commandJava(args) {
  const [mode, ...rest] = args;
  const root = targetRoot(rest);
  let result;
  if (mode === "setup") {
    commandPositionals(rest, ["--target", "--plan-hash"], ["--json", "--confirm", "--hook", "--allow-production-writes"], 0);
    const setup = require("../lib/java-setup");
    const plan = setup.buildJavaSetupPlan(root, { hook: has(rest, "--hook") });
    result = has(rest, "--confirm") && plan.ok
      ? setup.applyJavaSetupPlan(plan, { confirm: true, planHash: option(rest, "--plan-hash"), allowProductionWrites: has(rest, "--allow-production-writes") })
      : setup.publicJavaSetupPlan(plan);
  } else if (mode === "doctor") {
    commandPositionals(rest, ["--target"], ["--json", "--hook"], 0);
    result = require("../lib/java-doctor").javaDoctor(root, { hook: has(rest, "--hook") });
  } else if (mode === "prepare" || mode === "check") {
    commandPositionals(rest, ["--target"], ["--json", mode === "prepare" ? "--online" : "--staged"], 0);
    result = require("../lib/java-check").checkJava(root, {
      staged: has(rest, "--staged"), prepare: mode === "prepare", online: has(rest, "--online"),
    });
  } else throw new Error("java 支持 setup、doctor、prepare 和 check");
  if (has(rest, "--json") || mode === "setup") printJson(result);
  else if (result.scope === "staged") {
    const { stagedAdvice, printAdvice } = require("../lib/java-advice");
    printAdvice(stagedAdvice(result));
  }
  else if (mode === "doctor") {
    console.log(`Java doctor · ${result.status} · BD ${result.version} · ${result.modules.length} 个模块`);
    console.log(`pre-commit · ${result.hook.status} · ${result.hook.path || "未确认入口"}`);
    for (const error of result.errors) console.error(error.message);
    if (!result.hook.required && result.hook.hint) console.warn(result.hook.hint);
    console.log("以上仅核对工程和本机配置。启用钩子后，用 git hook run pre-commit 分别验证错误与修复样例。");
  }
  else {
    console.log(`Java ${result.scope} · ${result.status} · ${result.files?.length || 0} 个文件 · ${result.policyVersion}`);
    if (result.reason) console.log(result.reason);
    for (const group of result.groups || []) {
      const hit = result.findings.find(i => i.family === group.family && i.file === group.file && i.line === group.line);
      console.log(`${group.severity} ${group.file}:${group.line} [${group.sources.join(", ")}] ${hit.suggestion || hit.message}`);
    }
  }
  return result.ok ? 0 : result.status === "invalid" ? 2 : 1;
}

function commandCommit(args) {
  const policy = require("../lib/commit-policy");
  const [subcommand = "validate", ...rest] = args;
  const root = targetRoot(rest);
  let result;
  if (subcommand === "validate") {
    const file = option(rest, "--file");
    const message = option(rest, "--message");
    if (!file && !message) {
      console.error("commit validate 必须提供 --file <commit-msg-file> 或 --message <header>");
      return 1;
    }
    result = file ? policy.validateFile(root, file) : policy.validateMessage(root, message);
  } else if (subcommand === "check") {
    result = policy.validateRange(root, option(rest, "--range"));
  } else if (subcommand === "doctor") result = policy.doctor(root);
  else {
    console.error(`未知 commit 子命令：${subcommand}（支持 validate/check/doctor）`);
    return 1;
  }
  if (has(rest, "--json")) printJson(result);
  else if (result.ok) console.log(`✓ commit ${subcommand} 通过${result.checked !== undefined ? `；检查 ${result.checked} 个提交` : ""}`);
  else {
    for (const item of result.errors || result.invalid || []) {
      const details = item.errors ? item.errors.map((entry) => entry.message).join("；") : item.message;
      console.error(`✗ ${item.sha ? `${item.sha.slice(0, 12)} ` : ""}${details || result.reason}`);
    }
    if (result.installCommand) console.error(`本地启用：${result.installCommand}`);
  }
  return result.ok ? 0 : 1;
}

function help() {
  console.log("task --input <任务> --json 判定并记录计划，尚未执行。route/explain 只读。status --run-id <id> --json 查看当前回执，加 --event-id <id> 只查历史。doctor-host --host codex --json 诊断入口。");
  console.log("protocol describe --json / protocol request --input-file <request.json> --json：公开集成协议（能力目录、判定/状态及本包受控 execute）。");
  console.log(`wl-skills-bd v${pkg.version}

用法：wl-skills-bd <command> [options]

${renderCommandHelp()}

通用参数：
  --target <dir>  指定项目根目录
  --rules <B1,B2> 仅执行指定 B 规则（逗号分隔）
  --dry-run       只预览，不写盘
  --plan-hash     执行预览所得的 64 位哈希
  --confirm       确认当前计划后写入
  --allow-production-writes  显式授权受保护环境的本地文件写入
  --json          输出结构化 JSON
  --mcp           init/update 默认给所选客户端配置 MCP，旧项目可用此项恢复
  --no-mcp        init/update 仅安装技能等资产，记住关闭设置
  --force         仅覆盖可恢复的受管冲突，保留自定义 MCP 设置
  --require-complete  codegen apply 时拒绝写入含业务骨架的 draft 契约
  --strict        validate 的 warn 也返回失败
  --quick         validate 跳过设计级慢规则（结果 coverage=partial）
  --staged        validate 只扫描 git 暂存文件（跨文件规则明确标记 partial）
  --format <type> validate 报告格式：text/json/sarif/markdown
  --output <file> 将 validate/db/permissions 报告写入项目内相对路径

codegen 示例：
  wl-skills-bd codegen validate wl-contract.json
  wl-skills-bd codegen plan wl-contract.json --json          # 含 openQuestions 业务疑点清单与三方对账汇总
  wl-skills-bd codegen apply wl-contract.json --plan-hash <hash> --confirm [--questions-reviewed] [--require-complete]

contract 示例：
  wl-skills-bd contract seed --table MDM_FEATURE_CATEGORY --database oracle --json
  wl-skills-bd contract inspect contracts/legacy.json --json
  wl-skills-bd contract migrate contracts/legacy.json --json
  wl-skills-bd contract migrate contracts/legacy.json --plan-hash <hash> --confirm
  wl-skills-bd contract show wl-contract.json --format markdown
  wl-skills-bd contract diff wl-contract.json --frontend docs/contracts/page.api.md --openapi openapi.json --permissions permissions.json
  wl-skills-bd contract diff wl-contract.json --kitApiMd src/views/mdm/feature/api.md

db 示例：
  wl-skills-bd db preview wl-contract.json
  wl-skills-bd db review wl-contract.json                    # 文档/契约/(可选)快照三方字段对账报告
  wl-skills-bd db review wl-contract.json --snapshot snapshot.json --output reports/db-review.md
  wl-skills-bd db snapshot-template --database mysql --output docs/db-snapshot-guide.md
  wl-skills-bd db snapshot-format --snapshot export.json --environment sit --target-id <id> --exported-at <ISO> --output snapshot.json
  wl-skills-bd db drift --snapshot db-snapshot.json [--prefix <table-prefix>]
  wl-skills-bd db executed --table <table> --column <column> --ddl-plan-hash <ddl-sha256> --migration-hash <file-sha256> --approval-ref <ref> --source-ref <ref> --executed-at <ISO> --json
  wl-skills-bd db executed --table <table> --column <column> --ddl-plan-hash <ddl-sha256> --migration-hash <file-sha256> --approval-ref <ref> --source-ref <ref> --executed-at <ISO> --plan-hash <ledger-plan-sha256> --confirm
  wl-skills-bd db ledger --json

permissions 示例：
  wl-skills-bd permissions export wl-contract.json --output reports/SYS_PERMISSION_INFO.md --json
  wl-skills-bd permissions export wl-contract.json --output reports/SYS_PERMISSION_INFO.md --plan-hash <hash> --confirm

模块目录与上下文示例：
  wl-skills-bd catalog plan --module order
  wl-skills-bd catalog apply --module order --plan-hash <hash> --confirm
  wl-skills-bd catalog show --module order
  wl-skills-bd catalog show --module order --section apis --limit 50 --cursor 0
  wl-skills-bd context plan --module order --task "增加订单接口" --json
  wl-skills-bd impact field --module order --field orderNo --table order_info --limit 50 --json
  wl-skills-bd integration inspect contracts/order.contract.json --json
  wl-skills-bd integration audit --module order --json
  wl-skills-bd integration adapters --module order --json
  wl-skills-bd integration plan --binding order-created --recipe consumer --var className=OrderConsumer --json
  wl-skills-bd review run --base origin/main --module order --json
  wl-skills-bd review baseline plan --json
  wl-skills-bd commit check --range origin/main..HEAD

fix 示例：
  wl-skills-bd fix advise --staged --json
  wl-skills-bd fix advise --module order --json
  wl-skills-bd fix plan src/main --rules B3,B5 --json
  wl-skills-bd fix apply src/main --rules B3,B5 --plan-hash <hash> --confirm
  wl-skills-bd fix policy plan --assertions PLATFORM_TIMEOUT --json

配置分层与多环境（v0.12，详见 standards/25）：

  wl-skills-bd config init [--project <name>] [--module <name>] [--port <n>] [--db-cluster <cx|non_cx|pt>]
                           [--datasource-type oracle|mysql] [--customer <name>] [--plan-hash <hash>] [--confirm]
    生成标准配置骨架：bootstrap.yml + application.yml + logback + .env.example ×5 + env-matrix.yml + .gitignore

  wl-skills-bd config migrate --to <customer> [--from <customer>] [--plan|--apply] [--plan-hash <hash>] [--confirm]
    客户迁移：生成 .env + K8s ConfigMap/Secret/Deployment ×5 + 迁移报告

  wl-skills-bd config doctor [--probe] [--probe-timeout <ms>] [--target <dir>]
    配置全链路体检 L0~L8（骨架/明文密码/占位符/矩阵/K8s/端口/一致性/受保护环境护栏）
    --probe 开启 DB/Redis/Nacos TCP 连通性探测

  wl-skills-bd config fix [--plan-hash <hash>] [--confirm] [--target <dir>]
    安全修复：明文密码自动改 \${VAR} 占位符 + 复扫验证

  wl-skills-bd troubleshoot "<错误关键字>"   # 故障排查导引
  wl-skills-bd troubleshoot --file logs/app.log --run-id <id> --json  # 只读日志窗口，关联任务
  wl-skills-bd troubleshoot --readback evidence/save.json --run-id <id> --json  # 离线核对一次提交与模块回读
  wl-skills-bd troubleshoot --list            # 列出所有诊断项

配置示例：
  wl-skills-bd config init --project wl-sale --module sale --port 10000 --json
  wl-skills-bd config init --project wl-sale --module sale --port 10000 --plan-hash <hash> --confirm
  wl-skills-bd config migrate --to huaxin --plan
  wl-skills-bd config migrate --to huaxin --apply --plan-hash <hash> --confirm
  wl-skills-bd config doctor --probe
  wl-skills-bd config fix --json
  wl-skills-bd config fix --plan-hash <hash> --confirm
  wl-skills-bd troubleshoot "Communications link failure"

任务驱动（v0.13，精准触发 + 统一安全写链）：

  wl-skills-bd task --list                              # 列出 ${require("../lib/task-router").TASK_IDS.length} 种任务类型
  wl-skills-bd task "加个查询接口"                       # 自然语言识别任务 → skill/规则/步骤
  wl-skills-bd task "加字段落库"                         # 识别为 add-field
  wl-skills-bd task "改空指针bug"                        # 识别为 fix-bug
  wl-skills-bd task --type add-api                     # 输出契约增量与验证步骤
  wl-skills-bd task --type add-field --target-file <file> # 输出目标相关步骤；不直接写文件

任务类型：${require("../lib/task-router").TASK_IDS.join(" / ")}
`);
  return 0;
}

function commandTest(args) {
  const [subcommand = "gen", contractArg, ...rest] = args;
  const allArgs = contractArg === undefined ? rest : [contractArg, ...rest];
  const root = targetRoot(allArgs);
  if (subcommand === "gen") {
    if (!contractArg || contractArg.startsWith("-")) {
      console.error("test gen 需要契约文件路径");
      return 1;
    }
    const testCodegen = require("../lib/test-codegen");
    const result = testCodegen.generateServiceTest(contractArg, { projectRoot: root });
    if (!result.ok) {
      if (has(allArgs, "--json")) printJson(result);
      else for (const e of result.errors) console.error(`${e.path}: ${e.message}`);
      return 1;
    }
    if (has(allArgs, "--output")) {
      const out = option(allArgs, "--output");
      const transaction = require("../lib/file-transaction");
      const plan = transaction.buildFilePlan(root, out, result.content, {
        kind: "generated-service-test",
        metadata: { scenarioCount: result.scenarioCount },
      });
      if (!plan.ok) {
        if (has(allArgs, "--json")) printJson(plan);
        else for (const error of plan.errors || []) console.error(error.message || error);
        return 1;
      }
      if (!has(allArgs, "--confirm")) {
        const preview = transaction.publicFilePlan(plan);
        if (has(allArgs, "--json")) printJson(preview);
        else {
          console.log(`测试文件写入预览：${out}，场景 ${result.scenarioCount}`);
          console.log(`planHash: ${plan.planHash}`);
        }
        return 0;
      }
      const applied = transaction.applyFilePlan(plan, {
        confirm: true,
        planHash: option(allArgs, "--plan-hash"),
        allowProductionWrites: has(allArgs, "--allow-production-writes"),
      });
      if (has(allArgs, "--json")) printJson(applied);
      else if (!applied.ok) console.error(`测试文件零写入：${applied.reason}`);
      else console.log(`✅ 已生成 ${result.scenarioCount} 个测试场景到 ${out}`);
      return applied.ok ? 0 : 2;
    } else if (has(allArgs, "--json")) {
      printJson(result);
    } else {
      console.log(`✅ ${result.scenarioCount} 个测试场景（含 smoke + 业务行为契约）：`);
      console.log(result.content);
    }
    return 0;
  }
  if (subcommand === "scenarios") {
    if (!contractArg || contractArg.startsWith("-")) {
      console.error("test scenarios 需要契约文件路径");
      return 1;
    }
    const { listServiceTestScenarios } = require("../lib/test-codegen");
    const result = listServiceTestScenarios(contractArg, { projectRoot: root });
    if (has(allArgs, "--json")) printJson(result);
    else if (!result.ok) for (const error of result.errors) console.error(`${error.path}: ${error.message}`);
    else {
      console.log(`共 ${result.scenarioCount} 个测试场景，以下为标准新增与更新测试`);
      for (const item of result.standard) console.log(`  - ${item.id}：${item.display}`);
      for (const operation of result.operations) {
        console.log(`  ${operation.operation}（${operation.kind}）：${operation.scenarios.length} 个场景`);
        for (const scenario of operation.scenarios) console.log(`    - ${scenario.id}：${scenario.display}`);
      }
    }
    return result.ok ? 0 : 1;
  }
  console.error(`未知 test 子命令：${subcommand}（支持 gen / scenarios）`);
  return 1;
}

function taskLocation(args) {
  const projectRoot = targetRoot(args);
  const explicitFile = option(args, "--target-file");
  if (!fs.statSync(projectRoot, { throwIfNoEntry: false })?.isFile()) {
    return { projectRoot, targets: explicitFile ? [explicitFile] : [] };
  }
  if (explicitFile) throw new Error("--target-file 已指定时，请用 --target 指定项目目录");
  return { projectRoot: process.cwd(), targets: [projectRoot] };
}

function commandTask(args, persist = true) {
  const runtime = require("../lib/task-runtime");
  const router = require("../lib/task-router");
  if (has(args, "--apply")) {
    console.error("task 是只读指挥层，不直接写代码；写入必须走原有 planHash + --confirm 链。");
    return 1;
  }
  if (has(args, "--list")) {
    if (has(args, "--json")) printJson({ ok: true, list: router.listTasks() });
    else for (const row of router.listTasks()) console.log(`${row.id}: ${row.name}`);
    return 0;
  }
  let positionals, location;
  try {
    positionals = commandPositionals(args, ["--target", "--type", "--input", "--run-id", "--target-file"], ["--json"]);
    location = taskLocation(args);
  }
  catch (error) { console.error(error.message); return 1; }
  const type = option(args, "--type");
  const input = option(args, "--input") || positionals.join(" ");
  if (!input && !type) { console.error('task 需要 --input "<任务>"、--type <id> 或 --list'); return 1; }
  const result = runtime.task(location.projectRoot, input, { type, persist, runId: option(args, "--run-id"), targets: location.targets });
  if (has(args, "--json")) printJson(result);
  else {
    console.log(runtime.observation.formatDecision(result));
    console.log(`${result.runId ? `runId: ${result.runId}；` : "静态判定；"}计划尚未执行，模型读取尚未验证`);
    if (result.taskId && result.decision.status !== "baseline" && (result.decision.action?.checksAllowed || type && !input)) console.log(router.formatTaskPlan(result));
  }
  return result.decision.status === "ambiguous" ? 2 : result.decision.status === "gap" ? 1 : 0;
}

function commandStatus(args) {
  const runtime = require("../lib/task-runtime");
  const result = runtime.status(targetRoot(args), { runId: option(args, "--run-id"), eventId: option(args, "--event-id") });
  if (has(args, "--json")) printJson(result);
  else console.log(runtime.observation.formatStatus(result));
  return result.ok === false ? 1 : 0;
}

function commandConfig(args) {
  const [subcommand = "help", ...rest] = args;
  const root = targetRoot(rest);
  if (subcommand === "init") return commandConfigInit(rest, root);
  if (subcommand === "migrate") return commandConfigMigrate(rest, root);
  if (subcommand === "doctor") return commandConfigDoctor(rest, root);
  if (subcommand === "fix") return commandConfigFix(rest, root);
  console.error(`未知 config 子命令：${subcommand}（支持 init/migrate/doctor/fix）`);
  return 1;
}

function commandConfigInit(args, root) {
  const configInit = require("../lib/config-init");
  const plan = configInit.buildInitPlan(root, {
    project: option(args, "--project"),
    module: option(args, "--module"),
    port: option(args, "--port") ? Number(option(args, "--port")) : undefined,
    datasourceType: option(args, "--datasource-type") || option(args, "--datasource"),
    dbCluster: option(args, "--db-cluster"),
    customer: option(args, "--customer"),
    overwrite: has(args, "--overwrite"),
  });
  if (!plan.ok) {
    if (has(args, "--json")) printJson(plan);
    else console.error(`❌ config init 失败：${plan.hint || plan.reason}`);
    return 1;
  }
  if (has(args, "--dry-run") || !has(args, "--confirm")) {
    printJson(plan);
    return 0;
  }
  const result = configInit.applyInitPlan(plan, {
    projectRoot: root,
    confirm: has(args, "--confirm"),
    planHash: option(args, "--plan-hash"),
    allowProductionWrites: has(args, "--allow-production-writes"),
    dryRun: has(args, "--dry-run"),
  });
  if (has(args, "--json")) printJson(result);
  else if (!result.ok) {
    console.error(`❌ config init 失败：${result.reason || "未知"}`);
    return 1;
  } else {
    console.log(`✅ config init 完成：${result.applied.filter((a) => a.result === "created").length} 创建 / ${result.applied.filter((a) => a.result === "exists-skipped").length} 跳过`);
    for (const a of result.applied) console.log(`  ${a.result === "created" ? "+" : a.result === "appended" ? "~" : "="} ${a.rel}`);
    console.log("\n下一步：编辑 .wl-skills-bd/env-matrix.yml 填充实际客户配置，运行 config doctor 体检");
  }
  return result.ok ? 0 : 1;
}

function commandConfigMigrate(args, root) {
  const envMatrix = require("../lib/env-matrix");
  const to = option(args, "--to");
  if (!to) {
    console.error("config migrate 需要 --to <customer>");
    return 1;
  }
  const plan = envMatrix.buildMigrationPlan(root, {
    to,
    from: option(args, "--from"),
  });
  if (!plan.ok) {
    if (has(args, "--json")) printJson(plan);
    else console.error(`❌ config migrate 失败：${plan.reason}${plan.customer ? "（" + plan.customer + "）" : ""}`);
    return 1;
  }
  const publicPlan = envMatrix.publicMigrationPlan(plan);
  if (has(args, "--plan") || !has(args, "--apply")) {
    if (has(args, "--json")) printJson(publicPlan);
    else {
      console.log(`配置迁移：${plan.from} → ${plan.to}`);
      console.log(`差异：${plan.diffs.length} 项`);
      console.log(`生成：${plan.actions.length} 个文件（.env ×5 + K8s ×15 + 报告 + 矩阵更新）`);
      console.log(`planHash: ${plan.planHash}`);
      console.log("\n确认后执行：");
      console.log(`  wl-skills-bd config migrate --to ${plan.to} --apply --plan-hash ${plan.planHash} --confirm`);
    }
    return 0;
  }
  const result = envMatrix.applyMigrationPlan(plan, {
    projectRoot: root,
    confirm: has(args, "--confirm"),
    planHash: option(args, "--plan-hash"),
    allowProductionWrites: has(args, "--allow-production-writes"),
  });
  if (has(args, "--json")) printJson(result);
  else if (!result.ok) {
    console.error(`❌ config migrate apply 失败：${result.reason}`);
    return 1;
  } else {
    console.log(`✅ config migrate 完成：${plan.from} → ${plan.to}，生成 ${result.applied.length} 个文件`);
    console.log("\n下一步：");
    console.log("  1. 填充 .env.{to}.{env} 的实际密码（从 K8s Secret 获取）");
    console.log("  2. wl-skills-bd config doctor --probe（连通性探测）");
    console.log("  3. 更新 Nacos {to} namespace 的配置");
  }
  return result.ok ? 0 : 1;
}

function commandConfigDoctor(args, root) {
  const result = require("../lib/task-runtime").configDoctor(root, {
    probe: has(args, "--probe"),
    probeTimeoutMs: option(args, "--probe-timeout") ? Number(option(args, "--probe-timeout")) : 3000,
  }, { runId: option(args, "--run-id") });
  if (has(args, "--json")) printJson(result);
  else {
    for (const c of result.checks) {
      const mark = c.ok ? "✅" : (c.severity === "warn" ? "⚠️ " : "❌");
      console.log(`${mark} ${c.id}: ${c.detail}`);
      if (!c.ok && c.fix) console.log(`   → ${c.fix}`);
    }
    console.log(`\n汇总：${result.summary.ok}/${result.summary.total} 通过，${result.summary.error} 错误`);
  }
  return result.ok ? 0 : 1;
}

function commandConfigFix(args, root) {
  const configFix = require("../lib/config-fix");
  const plan = configFix.buildFixPlan(root);
  if (!plan.ok) {
    if (has(args, "--json")) printJson(configFix.publicFixPlan(plan));
    else console.error(repairFailure(plan));
    return 1;
  }
  if (has(args, "--plan") || !has(args, "--confirm")) {
    if (has(args, "--json")) printJson(configFix.publicFixPlan(plan));
    else {
      console.log(`config fix 预览：${plan.summary.total} 处明文敏感信息，可修复 ${plan.summary.fixed}`);
      for (const a of plan.actions) console.log(`  ${a.file}: ${a.fixed}/${a.total}`);
      console.log(`planHash: ${plan.planHash}`);
    }
    return 0;
  }
  const result = configFix.applyFixPlan(plan, {
    projectRoot: root,
    confirm: true,
    planHash: option(args, "--plan-hash"),
    allowProductionWrites: has(args, "--allow-production-writes"),
  });
  if (has(args, "--json")) printJson(result);
  else if (!result.ok) {
    const remaining = result.closure && Number.isInteger(result.closure.remaining)
      ? `，剩余 ${result.closure.remaining} 处`
      : "";
    console.error(`❌ config fix ${repairFailure(result)}${remaining}`);
    return 1;
  } else {
    console.log(`✅ config fix 完成：修复 ${result.closure.fixed} 处，剩余 ${result.closure.remaining} 处`);
  }
  return result.ok ? 0 : 1;
}

function commandTroubleshoot(args) {
  const ts = require("../lib/troubleshoot");
  let positionals;
  try { positionals = commandPositionals(args, ["--target", "--file", "--readback", "--run-id"], ["--list", "--json"], 1); }
  catch (error) { console.error(error.message); return 1; }
  if (has(args, "--readback")) {
    try {
      if (has(args, "--file") || has(args, "--list") || positionals.length) throw new Error("--readback 不能与 --file、--list 或关键字同时使用");
      const { inspectReadback, formatReadback } = require("../lib/readback-evidence");
      const result = inspectReadback(targetRoot(args), option(args, "--readback"), { runId: option(args, "--run-id") });
      if (has(args, "--json")) printJson(result);
      else {
        if (result.receipt) console.log(`runId=${result.runId} 执行=${result.executionStatus} 验证=${result.validationStatus}`);
        console.log(formatReadback(result));
      }
      return result.ok ? 0 : 1;
    } catch (error) {
      if (has(args, "--json")) printJson({ ok: false, scanCompleted: false, error: error.message });
      else console.error(error.message);
      return 1;
    }
  }
  if (has(args, "--run-id") && !has(args, "--file")) { console.error("--run-id 仅用于 --file 或 --readback"); return 1; }
  if (has(args, "--file")) {
    if (has(args, "--list") || positionals.length) { console.error("日志文件巡检不能与 keyword/--list 同时使用"); return 1; }
    try {
      const result = require("../lib/task-runtime").runtimeLog(targetRoot(args), option(args, "--file"), { runId: option(args, "--run-id") });
      if (has(args, "--json")) printJson(result);
      else {
        if (result.receipt) console.log(`runId=${result.runId} 执行=${result.executionStatus} 验证=${result.validationStatus}；修复未验证`);
        console.log(`日志观察 ${result.file}：${result.summary.signals} 个信号，${result.summary.errors} 个严重信号；${result.conclusion}`);
        for (const finding of result.findings) console.log(`${finding.severity} ${finding.id} ${finding.line === null ? "窗口行" : "行"}${finding.line ?? finding.lineInWindow}：${finding.title}\n  → ${finding.next}`);
        console.log(result.limits);
      }
      return result.ok ? 0 : 1;
    } catch (error) {
      if (has(args, "--json")) printJson({ ok: false, scanCompleted: false, error: error.message });
      else console.error(error.message);
      return 1;
    }
  }
  if (has(args, "--list")) {
    const list = ts.listAllDiagnostics();
    if (has(args, "--json")) printJson({ ok: true, list });
    else {
      console.log("故障诊断项：");
      for (const d of list) console.log(`  ${d.id}: ${d.title}（关键字：${d.keywords.join("、")}…）`);
    }
    return 0;
  }
  const keyword = positionals[0];
  if (!keyword) {
    console.error('用法：wl-skills-bd troubleshoot "<错误关键字>" 或 --file <日志> 或 --readback <回读JSON> [--run-id <id>] 或 --list');
    return 1;
  }
  const result = ts.troubleshoot(keyword);
  if (has(args, "--json")) printJson(result);
  else console.log(result.output);
  return result.ok ? 0 : 1;
}

function commandCapabilities(args) {
  const manifest = require("../lib/resources").capabilitiesFor(targetRoot(args));
  const { section } = (() => {
    const value = option(args, "--section", "");
    return { section: value || null };
  })();
  if (has(args, "--json")) {
    printJson(section ? { [section]: manifest[section] } : manifest);
    return 0;
  }
  const bootstrap = manifest.agentBootstrap || {};
  console.log(`wl-skills-bd 能力清单（schemaVersion ${manifest.schemaVersion}）`);
  console.log(`规则 ${manifest.backendRules.displayRange}（${manifest.backendRules.count} 条）｜规范 ${manifest.standards.count} 条｜Skill ${manifest.skills.count} 个（落地 ${manifest.skills.summary.implemented} / 部分 ${manifest.skills.summary.partial} / 骨架 ${manifest.skills.summary.skeleton}）｜MCP 工具 ${manifest.mcpTools.count} 个｜CLI 命令 ${manifest.cliCommands.count} 个`);
  if (bootstrap.readingOrder) {
    console.log("\nAI 推荐读取顺序：");
    for (const [index, item] of bootstrap.readingOrder.entries()) console.log(`  ${index + 1}. ${item}`);
  }
  console.log("\nSkill 触发词（完整清单：wl-skills-bd capabilities --json）：");
  for (const skill of manifest.skills.items) {
    console.log(`  ${skill.name.padEnd(28)} [${skill.status}] ${skill.resource.physicalPath}`);
    if (skill.triggers && skill.triggers.length > 0) console.log(`  ${"".padEnd(28)} 触发：${skill.triggers.join("、")}`);
  }
  console.log(`\nMCP 工具：${manifest.mcpTools.items.map((tool) => tool.name).join(", ")}`);
  console.log(`CLI 命令：${manifest.cliCommands.items.map((cmd) => cmd.name).join(", ")}`);
  console.log(`\n机器清单：${bootstrap.resourceResolution.manifest.physicalPath}（逻辑资源 ID 由本次执行版本解析；项目覆盖项优先）`);
  return 0;
}

function commandProtocol(args) {
  return require("../lib/protocol-cli").runCli(args);
}

function commandMcp() {
  require("../mcp/server").startServer();
  return 0;
}

function commandVersion() {
  console.log(pkg.version);
  return 0;
}

// Function references are registered by their own names. Command/alias selection,
// modes and arguments come only from cli-catalog, rather than a second command list.
const commandHandlers = Object.fromEntries([
  commandInstall, commandClean, commandCheck, commandValidate, commandDoctor,
  commandCodegen, commandContract, commandDb, commandPermissions, commandCatalog,
  commandContext, commandImpact, commandIntegration, commandReview, commandCommit, commandJava,
  commandFix, commandConfig, commandTroubleshoot, commandCapabilities, commandTask,
  commandStatus, commandTest, commandProtocol, commandMcp, help, commandVersion,
].map((handler) => [handler.name, handler]));
const dispatcher = createCommandDispatcher(commandHandlers);

function main(argv = process.argv.slice(2)) {
  if (argv[0] === "workspace") return require("../lib/workspace-cli.cjs").main(argv.slice(1));
  const [command = "help", ...rawArgs] = argv;
  const descriptor = dispatcher.get(command);
  if (!descriptor) {
    console.error(`未知命令：${command}`);
    help();
    return 1;
  }
  let args;
  try { args = descriptor.rawArguments ? rawArgs : normalizeArguments(rawArgs); }
  catch (error) { console.error(error.message); return 1; }
  if (!descriptor.rawArguments && command !== "status" && has(args, "--event-id")) {
    console.error("--event-id 仅用于 status 读取单条历史记录。");
    return 1;
  }
  return dispatcher.run(command, args);
}

if (require.main === module) {
  Promise.resolve().then(() => main()).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { main, commandHandlers };
