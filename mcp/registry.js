"use strict";

const fs = require("fs");
const path = require("path");
const { handleValidate } = require("./tools/beRulesTools");
const { handleCatalog, handleCodegen, handleCommit, handleConfig, handleContext, handleContract, handleDbPreview, handleDoctor, handleExportPermissions, handleFix, handleReview, handleTask, handleTest, handleTroubleshoot } = require("./tools/lifecycleTools");
const capabilities = require("../files/.wl-skills-bd/capabilities.json");
const { withResponseControls } = require("./result-budget");
const { projectMcpToolSchema } = require("../lib/schema-validation.cjs");
const receipt = require("../lib/task-observability.schema.json");

const text = { type: "string", minLength: 1 };
const count = { type: "integer", minimum: 0 };
const resultOutput = {
  type: "object", required: ["response"],
  properties: {
    ok: { type: "boolean" }, runId: { type: ["string", "null"] }, state: text,
    executionStatus: text, validationStatus: text,
    response: { type: "object", properties: {
      nextCursor: { type: ["string", "null"] }, truncated: { type: "boolean" },
      cursorExpired: { type: "boolean" }, returnedBytes: count, chunkOffset: count, chunkBytes: count,
    } },
  },
};

const PACKAGE_ROOT = path.resolve(__dirname, "..");
const STANDARDS_ROOT = path.join(PACKAGE_ROOT, "files", ".github", "standards");
const TEMPLATES_ROOT = path.join(PACKAGE_ROOT, "files", ".github", "templates");
const TEMPLATE_MAP = Object.freeze({
  Entity: "Entity.java.tmpl",
  CreateDTO: "CreateDTO.java.tmpl",
  UpdateDTO: "UpdateDTO.java.tmpl",
  PageDTO: "PageDTO.java.tmpl",
  VO: "VO.java.tmpl",
  PageVO: "PageVO.java.tmpl",
  Controller: "Controller.java.tmpl",
  Service: "Service.java.tmpl",
  "Mapper.java": "Mapper.java.tmpl",
  "Mapper.xml": "Mapper.xml.tmpl",
  Migration: "Migration.sql.tmpl",
  Rollback: "Rollback.md.tmpl",
  ServiceTest: "ServiceTest.java.tmpl",
  ControllerTest: "ControllerTest.java.tmpl",
  OperationRequestDTO: "OperationRequestDTO.java.tmpl",
  DdlPreview: "DdlPreview.md.tmpl",
  IntegrationProtocolContractTest: "IntegrationProtocolContractTest.java.tmpl",
});

const validateTool = {
  write: "recorded",
  sideEffects: "写本包 runs 校验回执；只读业务源码，不执行 Maven",
  name: "wls_be_validate",
  description: `只读扫描后端工程 ${capabilities.backendRules.displayRange}；规则子集在扫描前短路，默认返回摘要，quick/staged/changed 会明确标记 partial 覆盖。`,
  outputSchema: { ...resultOutput, properties: { ...resultOutput.properties,
    status: { enum: ["failed", "partial", "warning", "passed"] },
    coverage: { type: "object", required: ["status"], properties: { status: { enum: ["partial", "complete"] } } },
    error: { type: ["integer", "string"] }, warn: count, total: count,
    receipt: { type: "object", required: ["kind", "runId", "executionStatus", "validationStatus"], properties: {
      kind: { const: "tool-finished" }, runId: receipt.properties.runId,
      executionStatus: receipt.properties.executionStatus, validationStatus: receipt.properties.validationStatus,
    } },
  } },
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1, description: "项目内相对扫描路径" },
      runId: { type: "string", minLength: 1, description: "关联本包任务回执" },
      quick: { type: "boolean", description: "跳过 B9~B12 设计级检查" },
      rules: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: capabilities.backendRules.ids } },
      severity: { type: "string", enum: ["error", "warn", "info"] },
      maxIssues: { type: "integer", minimum: 0, maximum: 500, description: "兼容参数；优先使用 maxItems" },
      includeEndpoints: { type: "boolean", description: "显式返回完整 Controller 端点；默认仅返回数量" },
      staged: { type: "boolean", description: "只扫描 git 暂存文件；跨文件规则会标记为 partial" },
      changed: { type: "array", minItems: 1, items: { type: "string", minLength: 1 }, description: "显式指定变更文件相对路径；优先于 staged" },
      detail: { type: "string", enum: ["summary", "compact", "full"], description: "summary 仅计数；compact 带定位；full 追加完整消息" },
      maxItems: { type: "integer", minimum: 1, maximum: 500, description: "返回的问题/端点上限，默认 20" },
      maxBytes: { type: "integer", minimum: 4096, maximum: 200000, description: "text 输出字节上限，默认 20000" },
    },
    additionalProperties: false,
  },
  handle: handleValidate,
};

const reviewTool = {
  write: "gated",
  sideEffects: "run 写校验回执；baseline/adapter/assertion apply 需要 planHash+confirmApply，写前重算",
  name: "wls_be_review",
  description: "变更级审查总控与平台适配闭环：统一 B 规则、项目质量断言、MQ/集成适配、Maven 供应链、JaCoCo 全量/变更行覆盖率及分级修复。平台语义只来自项目描述符；apply 均要求 planHash + confirmApply。",
  inputSchema: {
    type: "object",
    required: ["mode"],
    properties: {
      mode: { type: "string", enum: ["run", "baseline-plan", "baseline-apply", "adapter-inspect", "adapter-plan", "adapter-apply", "assertion-inspect", "assertion-plan", "assertion-apply", "repair-advise", "supply-chain"] },
      base: { type: "string", minLength: 1, description: "run：Git 比较基线，如 origin/main" },
      runId: { type: "string", minLength: 1, description: "关联本包任务检查回执" },
      staged: { type: "boolean", description: "run：只评审暂存变更" },
      module: { type: "string", minLength: 1 },
      quick: { type: "boolean" },
      rules: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: capabilities.backendRules.ids } },
      limit: { type: "integer", minimum: 1, maximum: 500 },
      binding: { type: "string", minLength: 1 },
      recipe: { type: "string", minLength: 1 },
      variables: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] } },
      assertions: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", pattern: "^[A-Z][A-Z0-9_-]{2,63}$" } },
      confirmApply: { type: "boolean" },
      planHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
      allowProductionWrites: { type: "boolean" },
    },
    allOf: [
      { if: { properties: { mode: { enum: ["adapter-plan", "adapter-apply"] } } }, then: { required: ["binding", "recipe"] } },
      { if: { properties: { mode: { enum: ["baseline-apply", "adapter-apply", "assertion-apply"] } } }, then: { required: ["planHash", "confirmApply"] } }
    ],
    additionalProperties: false,
  },
  handle: handleReview,
};

const doctorTool = {
  write: "readonly",
  sideEffects: "无写入；静态环境和宿主诊断",
  name: "wls_be_doctor",
  description: "只读检查 JDK/Maven、兼容性 Profile、质量门配置、ArchUnit 与租户接入证据。",
  inputSchema: { type: "object", properties: { host: { type: "string", minLength: 1 } }, additionalProperties: false },
  handle: handleDoctor,
};

const codegenTool = {
  write: "gated",
  sideEffects: "validate/plan 只读；apply 需 planHash+confirmApply 后写生成源码与清单",
  name: "wls_be_codegen",
  description: "契约驱动的 validate/plan/apply。plan 返回 openQuestions 业务疑点清单与三方字段对账汇总；apply 必须携带预览 planHash 与 confirmApply=true（含疑点时另需 questionsReviewed=true）；requireComplete 可阻断业务骨架；写前重算，冲突默认整批零写入。",
  inputSchema: {
    type: "object",
    required: ["mode", "contract"],
    properties: {
      mode: { type: "string", enum: ["validate", "plan", "apply"] },
      contract: { type: "string", minLength: 1, description: "项目内后端契约 JSON 相对路径" },
      confirmApply: { type: "boolean" },
      planHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
      force: { type: "boolean", description: "发生本地修改冲突时备份后覆盖" },
      requireComplete: { type: "boolean", description: "拒绝 apply completion=draft 的可编译业务骨架" },
      questionsReviewed: { type: "boolean", description: "plan 含 openQuestions 业务疑点时，确认已逐项人工评审" },
      allowProductionWrites: { type: "boolean", description: "生产环境经人工授权后显式放行本地文件写入" },
    },
    additionalProperties: false,
  },
  handle: handleCodegen,
};

const contractTool = {
  write: "gated",
  sideEffects: "seed/show/diff/inspect/impact/integration-inspect 只读；migrate 确认后写契约",
  name: "wls_be_contract",
  description: "契约种子、分类/兼容迁移、协作差异、集成完备性与字段影响。inspect/impact/integration-inspect 只读；migrate 必须 planHash + confirmApply。",
  inputSchema: {
    type: "object",
    required: ["mode"],
    properties: {
      mode: { type: "string", enum: ["seed", "show", "diff", "inspect", "migrate", "impact", "integration-inspect"] },
      contract: { type: "string", minLength: 1 },
      table: { type: "string", minLength: 1 },
      database: { type: "string", enum: ["oracle", "mysql"] },
      profile: { type: "string", minLength: 1 },
      rootPackage: { type: "string", minLength: 1 },
      module: { type: "string", minLength: 1 },
      entity: { type: "string", minLength: 1 },
      contractId: { type: "string", minLength: 1 },
      format: { type: "string", enum: ["json", "markdown"] },
      detail: { type: "string", enum: ["summary", "full"], description: "默认摘要；full 才在 text 通道返回完整 manifest" },
      frontend: { type: "string", minLength: 1 },
      openapi: { type: "string", minLength: 1 },
      permissions: { type: "string", minLength: 1 },
      kitApiMd: { type: "string", minLength: 1, description: "kit 风格 api.md（含 dict-contract 块），核对 API_CONFIG 与 externalBasePath" },
      strict: { type: "boolean" },
      field: { type: "string", minLength: 1, maxLength: 128, description: "impact：字段名或物理列名" },
      table: { type: "string", minLength: 1, maxLength: 128, description: "impact：可选物理表过滤" },
      limit: { type: "integer", minimum: 1, maximum: 200, description: "impact：单页证据上限，默认 50" },
      cursor: { type: "integer", minimum: 0, description: "impact：证据游标" },
      confirmApply: { type: "boolean", description: "migrate：评审预览后显式确认" },
      planHash: { type: "string", pattern: "^[a-f0-9]{64}$", description: "migrate：必须与预览一致" },
      allowUnresolved: { type: "boolean", description: "migrate：经人工确认后允许保留非确定项" },
      allowProductionWrites: { type: "boolean", description: "migrate：受保护环境单次授权" },
    },
    allOf: [
      { if: { properties: { mode: { const: "seed" } } }, then: { required: ["table", "database"] } },
      { if: { properties: { mode: { enum: ["show", "diff", "inspect", "migrate", "integration-inspect"] } } }, then: { required: ["contract"] } },
      { if: { properties: { mode: { const: "impact" } } }, then: { required: ["module", "field"] } },
    ],
    additionalProperties: false,
  },
  handle: handleContract,
};

const fixTool = {
  write: "gated",
  sideEffects: "默认预览；确认后写白名单修复并备份、回滚及复扫",
  name: "wls_be_safe_fix",
  description: "仅自动修复有确定性前置条件的 B3/B5。默认预览；apply 必须携带 planHash 与 confirmApply=true，并执行备份、写前重算、失败回滚、强制复扫和 FIX_BE 报告。其他规则降级人工。",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1, description: "项目内相对扫描路径" },
      rules: { type: "array", minItems: 1, items: { type: "string", enum: ["B3", "B5"] } },
      confirmApply: { type: "boolean" },
      planHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
      allowProductionWrites: { type: "boolean", description: "pre/prod 环境经人工复核后显式放行" },
    },
    additionalProperties: false,
  },
  handle: handleFix,
};

const standardsTool = {
  write: "readonly",
  sideEffects: "无写入；读取本包规范",
  name: "wls_be_standards",
  description: `查询 ${capabilities.standards.count} 条后端规范。无参返回索引；id=${capabilities.standards.ids[0]}~${capabilities.standards.latest} 返回指定全文。只读。`,
  inputSchema: {
    type: "object",
    properties: { id: { type: "string", enum: capabilities.standards.ids } },
    additionalProperties: false,
  },
  handle(args) {
    if (!args.id) return { text: fs.readFileSync(path.join(STANDARDS_ROOT, "index.md"), "utf8"), structuredContent: { ok: true, state: "listed" } };
    const files = fs.readdirSync(STANDARDS_ROOT).filter((file) => file.startsWith(`${args.id}-`));
    if (files.length !== 1) return { text: `❌ 无规范 ${args.id}`, isError: true, structuredContent: { ok: false, state: "not-found" } };
    return { text: fs.readFileSync(path.join(STANDARDS_ROOT, files[0]), "utf8"), structuredContent: { ok: true, state: "read", file: files[0] } };
  },
};

const templatesTool = {
  write: "readonly",
  sideEffects: "无写入；读取本包模板",
  name: "wls_be_templates",
  description: `查询 ${Object.keys(TEMPLATE_MAP).length} 个确定性代码/DDL/测试模板。无参返回 README；name 必须来自固定白名单。只读。`,
  inputSchema: {
    type: "object",
    properties: { name: { type: "string", enum: Object.keys(TEMPLATE_MAP) } },
    additionalProperties: false,
  },
  handle(args) {
    if (!args.name) return { text: fs.readFileSync(path.join(TEMPLATES_ROOT, "README.md"), "utf8"), structuredContent: { ok: true, state: "listed", names: Object.keys(TEMPLATE_MAP) } };
    const file = TEMPLATE_MAP[args.name];
    return { text: fs.readFileSync(path.join(TEMPLATES_ROOT, file), "utf8"), structuredContent: { ok: true, state: "read", file } };
  },
};

const dbPreviewTool = {
  write: "readonly",
  sideEffects: "无写入；生成 DDL 文本，不连接数据库、不执行 DDL",
  name: "wls_be_db_preview",
  description: "只读预览契约生成的 DDL（CREATE 或 ALTER）、Expand-Contract 阶段标注与自定义索引。不写盘。",
  inputSchema: {
    type: "object",
    required: ["contract"],
    properties: {
      contract: { type: "string", minLength: 1, description: "项目内后端契约 JSON 相对路径" },
      detail: { type: "string", enum: ["summary", "full"], description: "默认只返回 DDL 元数据；full 才在 text 通道返回 SQL" },
    },
    additionalProperties: false,
  },
  handle: handleDbPreview,
};

const exportPermissionsTool = {
  write: "gated",
  sideEffects: "默认预览；确认后写项目内权限输出文件",
  name: "wls_be_export_permissions",
  description: "从后端契约导出权限码为 wl-skills-kit 的 SYS_PERMISSION_INFO.md 片段。默认预览；apply 必须传 planHash + confirmApply=true，写前重算并可回滚。",
  inputSchema: {
    type: "object",
    required: ["contract"],
    properties: {
      contract: { type: "string", minLength: 1 },
      output: { type: "string", minLength: 1, description: "项目内相对输出路径，默认 reports/SYS_PERMISSION_INFO_{contractId}.md" },
      confirmApply: { type: "boolean" },
      planHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
      allowProductionWrites: { type: "boolean", description: "pre/prod 环境经人工复核后显式放行" },
    },
    additionalProperties: false,
  },
  handle: handleExportPermissions,
};

const configTool = {
  write: "gated",
  sideEffects: "init/migrate/fix 需计划确认后写配置；doctor 只读配置并写校验回执，probe 额外执行 TCP 探测",
  name: "wls_be_config",
  description: "配置分层与多环境管理（v0.12）：doctor 体检 L0~L8、init 生成骨架、migrate 客户迁移、fix 明文密码修复。详见 standards/25。",
  inputSchema: {
    type: "object",
    required: ["subcommand"],
    properties: {
      runId: { type: "string", description: "沿用任务runId；省略时继承当前已选择任务" },
      subcommand: { type: "string", enum: ["doctor", "init", "migrate", "fix"] },
      probe: { type: "boolean", description: "doctor 子命令：开启 DB/Redis/Nacos TCP 连通性探测" },
      probeTimeoutMs: { type: "integer", minimum: 1, maximum: require("../lib/config-probe").MAX_TIMEOUT_MS, description: "doctor 探测超时毫秒，默认 3000；须先确定唯一运行环境" },
      project: { type: "string", description: "init 子命令：工程名" },
      module: { type: "string", description: "init 子命令：业务模块" },
      port: { type: "number", description: "init 子命令：端口" },
      datasourceType: { type: "string", enum: ["oracle", "mysql"] },
      dbCluster: { type: "string", enum: ["cx", "non_cx", "pt"], description: "init 子命令：数据库集群；无法从业务域推断时必填" },
      customer: { type: "string", description: "init 子命令：初始客户名" },
      overwrite: { type: "boolean", description: "init 子命令：覆盖已存在文件" },
      to: { type: "string", description: "migrate 子命令：目标客户" },
      from: { type: "string", description: "migrate 子命令：源客户（默认 env-matrix.current）" },
      planHash: { type: "string", description: "migrate/fix apply 的计划哈希" },
      confirmApply: { type: "boolean", description: "写操作确认" },
      allowProductionWrites: { type: "boolean", description: "pre/prod 环境经人工复核后显式放行" },
    },
    additionalProperties: false,
  },
  handle: handleConfig,
};

const troubleshootTool = {
  write: "recorded",
  sideEffects: "日志或回读模式提供 runId 或 WL_TASK_RUN_ID 时写本包巡检回执。只读本地样本，不返回正文或请求服务",
  name: "wls_be_troubleshoot",
  description: "关键字诊断、日志巡检或写后回读核对。readbackFile 核对已采集的单次写入、响应和各模块回读，不自动重发，真实联调仍未验证。logFile 仅读最近 1 MiB，分类崩溃、OOM、栈溢出、异常重启、数据库、消息和性能信号；输出行号/哈希/处置建议，不返回正文，不把未命中当系统健康。",
  inputSchema: {
    type: "object",
    properties: {
      keyword: { type: "string", description: "错误关键字（如 Communications link failure / NacosException / CrashLoopBackOff）" },
      list: { type: "boolean", description: "列出所有诊断项" },
      runId: { type: "string", minLength: 1, description: "日志或回读核对时传入 wls_be_task 返回的 runId" },
      readbackFile: { type: "string", minLength: 1, description: "项目内脱敏 JSON 相对路径，最多 1 MiB。与 logFile、keyword、list 互斥" },
      logFile: { type: "string", minLength: 1, description: "项目内 .log/.txt/.out/.jsonl 文件相对路径；与 keyword/list 互斥，不访问远程服务" },
    },
    additionalProperties: false,
  },
  handle: handleTroubleshoot,
};

const taskTool = {
  write: "recorded",
  sideEffects: "task 写本包 runs 计划/preflight；route/explain/status/list 只读；不执行或授权业务写入",
  name: "wls_be_task",
  description: "Java 后端任务入口。接口、MyBatis、零行更新、数据不同步、死信积压、增量水位、服务日志和构建问题先传原话 input。mode=route 仅读，task 仅记录计划，status 用同一 runId 核对技能、工具和未验证项。业务写入另走预览确认。",
  outputSchema: { ...resultOutput, properties: { ...resultOutput.properties,
    notice: receipt.definitions.notice,
    records: { type: "array", items: { type: "object" } },
    pendingChecks: { type: "array", items: text },
  }, definitions: { scope: receipt.definitions.scope } },
  inputSchema: {
    type: "object",
    properties: {
      input: { type: "string", description: "自然语言描述（如\"加个查询接口\"\"加字段落库\"\"改空指针bug\"）" },
      type: { type: "string", enum: require("../lib/task-router").TASK_IDS, description: "直接指定任务类型" },
      list: { type: "boolean", description: "列出所有任务类型" },
      targetFile: { type: "string", description: "可选目标文件，记录输入快照，不修改" },
      mode: { type: "string", enum: ["task", "route", "explain", "status"] },
      eventId: { type: "string", minLength: 1, description: "mode=status 配合明确的 runId 仅读取该历史事件。省略则核验当前状态。" },
      runId: { type: "string", minLength: 1 },
    },
    additionalProperties: false,
  },
  handle: handleTask,
};

const catalogTool = {
  write: "gated",
  sideEffects: "plan/show/check/integration-audit 只读；apply 确认后写目录快照",
  name: "wls_be_catalog",
  description: "模块目录治理与重复集成工具审计。默认摘要；show 可按 section/cursor 有界读取。扫描默认只限当前模块；apply 需要同一 planHash 与确认。",
  inputSchema: {
    type: "object",
    required: ["mode"],
    properties: {
      mode: { type: "string", enum: ["plan", "apply", "show", "check", "integration-audit"] },
      module: { type: "string", pattern: "^[a-z][a-zA-Z0-9]*$" },
      full: { type: "boolean" },
      detail: { type: "string", enum: ["summary", "full"], description: "show/check 默认 summary；full 显式返回完整快照" },
      section: { type: "string", enum: ["resources", "services", "apis", "databases", "relations", "sourceEvidence"], description: "show：只返回指定分区" },
      limit: { type: "integer", minimum: 1, maximum: 200, description: "show：分区单页上限，默认 50" },
      cursor: { type: "integer", minimum: 0, description: "show：分区游标" },
      confirmApply: { type: "boolean" },
      planHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
      allowProductionWrites: { type: "boolean" },
    },
    allOf: [
      { if: { properties: { mode: { enum: ["check", "integration-audit"] } } }, then: { required: ["module"] } },
    ],
    additionalProperties: false,
  },
  handle: handleCatalog,
};

const contextTool = {
  write: "recorded",
  sideEffects: "写本包上下文边界校验回执；业务源码只读，仅读取当前模块及一跳快照",
  name: "wls_be_context",
  description: "指定 module、task 和同一 runId 构建上下文。task=抽取业务文档 时返回 businessSources 的 Java 声明和 Mapper 语句位置，业务含义待核验。仅检查当前模块、最多一跳快照及相关契约，返回预算、contextHash 和边界回执。业务源码只读。",
  inputSchema: {
    type: "object",
    required: ["module"],
    properties: {
      module: { type: "string", pattern: "^[a-z][a-zA-Z0-9]*$" },
      runId: { type: "string", minLength: 1, maxLength: 128 },
      task: { type: "string", description: "原始请求，例如抽取业务文档。沿用已绑定模块的业务文档 runId 时可省略" },
      keywords: { type: "array", items: { type: "string" }, uniqueItems: true },
      maxFiles: { type: "integer", minimum: 3, maximum: 200 },
      maxBytes: { type: "integer", minimum: 16384, maximum: 10485760 },
      maxTokens: { type: "integer", minimum: 512, maximum: 200000 },
      maxHops: { type: "integer", minimum: 0, maximum: 1 },
    },
    additionalProperties: false,
  },
  handle: handleContext,
};

const commitTool = {
  write: "readonly",
  sideEffects: "无写入；校验提交消息、git range 和钩子接入",
  name: "wls_be_commit",
  description: "按 catalog 配置校验 type(scope): message，说明格式由 commit.requireDetailSeparator 决定。validate 校验单条消息，check 校验 Git range，doctor 检查版本受控 Hook 接入。只读。",
  inputSchema: {
    type: "object",
    required: ["mode"],
    properties: {
      mode: { type: "string", enum: ["validate", "check", "doctor"] },
      message: { type: "string", minLength: 1 },
      range: { type: "string", minLength: 1 },
    },
    additionalProperties: false,
  },
  handle: handleCommit,
};

const testTool = {
  write: "readonly",
  sideEffects: "无写入；返回测试代码/场景，不保存生成文件",
  name: "wls_be_test",
  description: "行为契约测试生成：从 customOperations 生成正常路径、前置拒绝、状态转移及 batch 全成全败测试。gen 生成可执行 ServiceTest；scenarios 列出场景。禁止 TODO、空断言和部分成功语义。",
  inputSchema: {
    type: "object",
    required: ["mode", "contract"],
    properties: {
      mode: { type: "string", enum: ["gen", "scenarios"] },
      contract: { type: "string", minLength: 1, description: "项目内后端契约 JSON 相对路径" },
      includeSource: { type: "boolean", description: "gen 时显式返回生成源码；默认仅返回摘要" },
      detail: { type: "string", enum: ["summary", "full"], description: "gen 默认只返回场景计数；full 才在 text 通道返回测试源码" },
    },
    additionalProperties: false,
  },
  handle: handleTest,
};

const capabilitiesTool = {
  write: "readonly",
  sideEffects: "无写入；读取机器能力清单",
  name: "wls_be_capabilities",
  description: `AI 首次接入的单一能力清单（只读）：${capabilities.skills.count} 个 Skill（触发词/状态/安装路径）、${capabilities.backendRules.displayRange} 规则范围、${capabilities.standards.count} 条规范、MCP 工具与 CLI 命令索引、推荐读取顺序。section 可按分区读取；无参返回完整清单。`,
  inputSchema: {
    type: "object",
    properties: {
      section: { type: "string", enum: ["skills", "standards", "backendRules", "mcpTools", "cliCommands", "agentBootstrap"], description: "只返回指定分区；缺省返回完整清单" },
    },
    additionalProperties: false,
  },
  handle(args) {
    const manifest = require("../lib/resources").capabilitiesFor(require("./project-root").projectRoot());
    if (args.section) {
      const value = manifest[args.section];
      if (value === undefined) return { text: `❌ 无分区 ${args.section}`, isError: true, structuredContent: { ok: false, state: "invalid-input" } };
      return { text: JSON.stringify({ [args.section]: value }, null, 2), structuredContent: { ok: true, state: "read", section: args.section } };
    }
    return { text: JSON.stringify(manifest, null, 2), structuredContent: { ok: true, state: "read", schemaVersion: manifest.schemaVersion } };
  },
};

const DEFINITIONS = [capabilitiesTool, validateTool, reviewTool, doctorTool, codegenTool, contractTool, fixTool, standardsTool, templatesTool, dbPreviewTool, exportPermissionsTool, configTool, troubleshootTool, taskTool, catalogTool, contextTool, commitTool, testTool].map(withResponseControls);
const HANDLERS = Object.fromEntries(DEFINITIONS.map((tool) => [tool.name, tool]));
const TOOLS = DEFINITIONS.map(({ name, description, inputSchema, outputSchema, write, sideEffects }) => ({
  name, description, inputSchema,
  ...(outputSchema ? { outputSchema } : {}),
  annotations: { readOnlyHint: write === "readonly" },
  _meta: { "wl/sideEffects": { write, summary: sideEffects } },
}));

const HOST_TOOLS = TOOLS.map(projectMcpToolSchema);
module.exports = { HANDLERS, TOOLS, HOST_TOOLS };
