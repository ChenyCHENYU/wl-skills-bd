"use strict";
const taskIntent = require("./task-intent.cjs");

// 任务驱动路由核心：识别用户意图 → 任务类型 → skill 子集 + 规则子集 + 执行步骤。
// 本模块只负责确定性路由；所有写入统一进入 codegen/safe-fix/config 的计划、确认和回滚链。

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const pkg = require("../package.json");
const { resolveResourcePath } = require("./project-integration.cjs");
const PACKAGE_ROOT = path.resolve(__dirname, "..");

const RULE_CATALOG = require("../files/.wl-skills-bd/rules/catalog.json");
const { planPipeline } = require("./pipeline");

const PACKAGE_STANDARDS_ROOT = path.join(__dirname, "..", "files", ".github", "standards");
const PACKAGE_SKILLS_ROOT = path.join(__dirname, "..", "files", ".github", "skills");

function taskRules(taskId) {
  const mapping = RULE_CATALOG.taskRuleMapping[taskId];
  return {
    rules: mapping.rules.slice(),
    javaGates: mapping.javaGates.slice(),
  };
}

const TASK_TYPES = {
  "new-service": {
    id: "new-service",
    name: "新开发完整后端服务",
    mode: "full",
    triggers: ["新开发", "新建服务", "全套CRUD", "全套 crud", "生成完整", "新接口模块", "新业务", "从零开始", "脚手架"],
    skills: ["api-design-be", "entity-codegen", "service-codegen", "mapper-xml-gen", "db-migration", "convention-audit-be"],
    standards: ["01", "02", "04", "05", "06", "07", "08", "10", "11", "12", "13", "14", "15", "17", "28", "29"],
    ...taskRules("new-service"),
    steps: [
      "1. 先建立 docs/db-spec 文档镜像；优先原名复用基线表，扩展须登记依据并追加在末尾",
      "2. 生成 wl-contract.json，并执行 codegen validate（含 B31 数据库事实源门禁）",
      "3. codegen plan → 评审 17+N 产物（含 DDL 风险报告与命令 DTO）",
      "4. codegen apply --plan-hash <hash> --confirm",
      "5. validate src/main（B1~B34，含退役表引用与跨服务 DTO 反序列化检查）",
      "6. mvn verify -Pwl-quality（J 规则）",
      "7. contract diff --frontend/--openapi（协作核对）",
      "8. permissions export（权限码搬运到 kit）",
    ],
    requiresContract: true,
    tools: ["codegen", "validate", "contract", "permissions"],
  },
  "add-api": {
    id: "add-api",
    name: "加一个接口/方法",
    mode: "incremental-contract",
    triggers: ["加接口", "加方法", "加一个", "新增接口", "加个api", "加查询", "加导出", "补接口", "追加方法", "加个 controller"],
    skills: ["service-codegen"],
    standards: ["04", "05", "07", "10", "11", "13", "14", "15", "17", "28", "29"],
    ...taskRules("add-api"),
    steps: [
      "1. 在 wl-contract.json 的 customOperations/relations/export 声明接口，不直接拼接 Java 文本",
      "2. codegen validate wl-contract.json（校验方法、路径、权限、请求与响应模型）",
      "3. codegen plan wl-contract.json --json，并人工评审 planHash 与目标文件差异",
      "4. codegen apply wl-contract.json --plan-hash <hash> --confirm",
      "5. 在 <wl-custom> 保护区补齐非确定性业务逻辑与对应测试",
      `6. validate <目标文件> --rules ${taskRules("add-api").rules.join(",")}（按目录选规则，含装配与数据库/DTO检查）`,
      "7. contract diff --strict 核对 kit/OpenAPI/权限与 completion",
    ],
    requiresContract: false,
    tools: ["codegen", "validate", "contract"],
  },
  "add-field": {
    id: "add-field",
    name: "加字段落库",
    mode: "incremental-contract",
    triggers: ["加字段", "落库", "加列", "加属性", "加个字段", "表加字段", "entity加字段", "alter", "加一列"],
    skills: ["entity-codegen", "mapper-xml-gen", "db-migration"],
    standards: ["06", "07", "12", "15", "17", "28", "29"],
    ...taskRules("add-field"),
    steps: [
      "1. 先更新 docs/db-spec；文档基线字段保持原序，获批扩展字段登记后只能追加在末尾",
      "2. codegen validate wl-contract.json",
      "3. db preview wl-contract.json，评审 ALTER、索引与 Expand-Contract 阶段",
      "4. codegen plan wl-contract.json --json，确认 Entity/DTO/VO/Mapper/DDL 的完整差异",
      "5. codegen apply wl-contract.json --plan-hash <hash> --confirm",
      "6. validate <目标模块> --rules B3,B4,B7,B18,B25,B26,B31（含数据库事实源门禁）",
      "7. 由 DBA/CD 审批并执行 DDL；工具不连接数据库、不自动执行迁移",
    ],
    requiresContract: false,
    tools: ["codegen", "validate", "db"],
  },
  "add-business-cmd": {
    id: "add-business-cmd",
    name: "加业务命令/状态机",
    mode: "incremental-contract",
    triggers: ["加业务命令", "状态机", "加submit", "加approve", "加审批", "加状态变更", "加业务动作", "加工作流", "submit", "approve", "withdraw"],
    skills: ["service-codegen"],
    standards: ["05", "08", "10", "11", "15", "17", "28", "29"],
    ...taskRules("add-business-cmd"),
    steps: [
      "1. 在 wl-contract.json 的 customOperations 声明命令、HTTP 语义、权限码、前置状态和 patch",
      "2. codegen validate/plan，人工评审 Controller、Service、测试与协作契约差异",
      "3. codegen apply --plan-hash <hash> --confirm",
      "4. 在 <wl-custom> 保护区补齐无法确定生成的四段式业务逻辑与 ServiceTest",
      `5. validate <目标文件> --rules ${taskRules("add-business-cmd").rules.join(",")}（按目录选规则）`,
      "6. contract diff --strict，completion confirmed 后才允许交付",
    ],
    requiresContract: false,
    tools: ["codegen", "validate", "contract"],
  },
  "fix-bug": {
    id: "fix-bug",
    name: "修 bug/修复问题",
    mode: "fix",
    triggers: ["改bug", "修复", "fix", "修问题", "改错了", "报错", "异常", "不工作", "失败", "空指针", "npe", "日志巡检"],
    skills: ["code-fix-be", "convention-audit-be"],
    standards: ["05", "07", "08", "10", "14", "17", "22", "29"],
    ...taskRules("fix-bug"),
    steps: [
      "1. 定位 bug（用户描述 + 错误堆栈 + 涉及文件）",
      "2. 用 troubleshoot \"<错误关键字>\" 诊断；有日志时用 troubleshoot --file <项目内日志> --json 读取有界运行证据，无日志明确未验证",
      "3. 精准修复（最小改动原则，不顺手重构）",
      "4. validate <涉及文件> --rules <定向规则>（精准规则）",
      "5. 如涉及 B3/B5：fix plan/apply --rules B3,B5（安全修复）",
      "6. 复扫验证：validate <涉及文件> 确认 error 清零",
      "7. 跑相关回归并复查对应业务效果和新增日志，不以未命中日志或静态通过代替运行正常",
    ],
    requiresContract: false,
    tools: ["validate", "fix", "troubleshoot"],
  },
  "refactor": {
    id: "refactor",
    name: "重构/优化",
    mode: "fix",
    triggers: ["重构", "优化", "refactor", "拆分", "整理", "清理", "性能优化", "代码质量"],
    skills: ["code-fix-be", "convention-audit-be"],
    standards: ["02", "05", "15", "16", "17", "19", "28", "29"],
    ...taskRules("refactor"),
    steps: [
      "1. 确认重构目标（拆类/提方法/消除坏味道）",
      "2. 重构前先 validate 建基线",
      "3. 最小步重构（每步可编译可测试）",
      "4. validate src/main（全量 B 规则）",
      "5. mvn verify -Pwl-quality（J 规则）",
      "6. 对比重构前后 error 数（应不增加）",
    ],
    requiresContract: false,
    tools: ["validate", "fix"],
  },
  "audit": {
    id: "audit",
    name: "审计/体检",
    mode: "readonly",
    triggers: ["审计", "体检", "检查", "扫描", "review", "code review", "质量检查", "规范检查", "audit"],
    skills: ["convention-audit-be"],
    standards: ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12", "13", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29"],
    ...taskRules("audit"),
    steps: [
      "1. doctor（环境/JDK/Maven/Profile/质量门/租户/契约覆盖/配置）",
      "2. validate src/main --format sarif --output reports/backend.sarif",
      "3. mvn verify -Pwl-quality（J 规则）",
      "4. 按规则汇总 error/warning",
      "5. 输出整改建议（哪些走 fix 自动修，哪些人工）",
    ],
    requiresContract: false,
    tools: ["doctor", "validate"],
  },
  "config-op": {
    id: "config-op",
    name: "配置/环境/部署",
    mode: "config",
    triggers: ["配置", "环境", "部署", "nacos", "redis", "数据库连接", "启动不了", "k8s", "迁移", "切环境", "连不上", "yaml"],
    skills: ["data-safety", "standard-env-config-be"],
    standards: ["24", "25", "28"],
    ...taskRules("config-op"),
    steps: [
      "1. 先确认配置/部署文件归属与已有明确授权；运维管理时报告问题由用户协调，随后config doctor只读体检",
      "2. config doctor --probe（DB/Redis/Nacos 连通性）",
      "3. config fix（明文密码修复）",
      "4. troubleshoot \"<错误>\"（故障诊断）",
      "5. config migrate --to <customer>（客户迁移）",
    ],
    requiresContract: false,
    tools: ["config", "troubleshoot"],
  },
  "generate-tests": {
    id: "generate-tests",
    name: "生成行为契约测试",
    mode: "readonly",
    triggers: ["生成单元测试", "生成单测", "补覆盖率", "controller 测试", "mock 测试", "行为契约测试", "单测"],
    skills: ["unit-test-gen"],
    standards: ["14"],
    ...taskRules("generate-tests"),
    steps: ["1. 读取目标 Service/Controller 与契约，列出正常、边界、异常场景", "2. test scenarios/gen 只生成计划或骨架；实际生成仍需现有写入确认", "3. 执行 mvn verify -Pwl-quality，报告 J8 实测覆盖率"],
    requiresContract: false,
    tools: ["test", "validate"],
  },
  "integration-adapter": {
    id: "integration-adapter",
    name: "MQ/HTTP 集成适配",
    mode: "readonly",
    triggers: ["mq 对接", "接入 mq", "消息封装", "producer", "consumer", "集成适配", "集成质量门"],
    skills: ["integration-adapter-be"],
    standards: ["22", "30"],
    ...taskRules("integration-adapter"),
    steps: ["1. integration adapters 检查项目真实描述符与绑定；缺失时报告 not-configured", "2. integration plan 评审 recipe、模板边界和变量", "3. integration apply 仅按 planHash + --confirm 确认链新增文件", "4. 执行真实适配检查与编译/测试，运行证据另行核验"],
    requiresContract: false,
    tools: ["integration", "review"],
  },
  "project-context": {
    id: "project-context",
    name: "模块上下文治理",
    mode: "readonly",
    triggers: ["模块上下文", "查关联服务", "生成前去重", "刷新项目目录", "避免全仓扫描", "上下文治理"],
    skills: ["project-context-governance"],
    standards: ["27"],
    ...taskRules("project-context"),
    steps: ["1. catalog plan/apply 按模块与 planHash + --confirm 刷新事实快照", "2. context plan 只读取当前模块与一跳快照", "3. catalog check 核对身份与新鲜度；不得扩大扫描预算"],
    requiresContract: false,
    tools: ["catalog", "context"],
  },
  "extract-business-doc": {
    id: "extract-business-doc",
    name: "反向抽取业务文档",
    mode: "readonly",
    triggers: ["抽取业务文档", "业务理解", "接手陌生模块", "整理业务文档", "业务说明", "这模块业务是啥"],
    skills: ["business-doc-extract-be"],
    standards: ["02"],
    ...taskRules("extract-business-doc"),
    steps: ["1. 读取目标模块源码、表注释和旧文档，记录来源", "2. Skill 为骨架；语义抽取和业务确认尚无确定性执行器", "3. 列出待确认项，禁止把推断当业务事实"],
    requiresContract: false,
    tools: ["context"],
  },
  "data-safety": {
    id: "data-safety",
    name: "数据与缓存安全",
    mode: "readonly",
    triggers: ["缺 ttl", "没有 ttl", "缓存安全", "数据安全", "物理删除", "全表删除", "分布式锁", "flushdb", "flushall"],
    skills: ["data-safety"],
    standards: ["20", "21"],
    ...taskRules("data-safety"),
    steps: ["1. validate 按数据安全规则扫描目标代码，记录实际覆盖", "2. 评审数据与缓存风险；修复走现有 plan/confirm 链", "3. 复扫确认问题关闭，数据库执行由独立运维审批"],
    requiresContract: false,
    tools: ["validate", "fix"],
  },
};

const TASK_IDS = Object.keys(TASK_TYPES);

// 关键词组合矩阵：动词组 × 名词组，输入同时命中动词和名词即加分（解决中文"加个查询接口"类断词）
const KEYWORD_MATRIX = {
  "new-service": { verbs: ["新开发", "新建", "新建服务", "生成完整", "从零", "脚手架", "全套"], nouns: ["服务", "crud", "模块", "业务", "工程", "接口模块"] },
  "add-api": { verbs: ["加", "新增", "补", "追加", "写", "增加", "添加"], nouns: ["接口", "方法", "api", "controller", "查询", "导出", "保存", "删除", "修改"] },
  "add-field": { verbs: ["加", "新增", "增加", "添加", "补", "落"], nouns: ["字段", "列", "属性", "库", "表", "entity", "alter"] },
  "add-business-cmd": { verbs: ["加", "新增", "增加", "添加", "实现", "写"], nouns: ["业务命令", "状态机", "submit", "approve", "审批", "状态变更", "业务动作", "工作流", "withdraw", "拒绝", "reject"] },
  "fix-bug": { verbs: ["改", "修", "修复", "fix", "解决", "处理"], nouns: ["bug", "问题", "错", "异常", "报错", "不工作", "失败", "空指针", "npe", "bug"] },
  "refactor": { verbs: ["重构", "优化", "refactor", "拆分", "整理", "清理"], nouns: ["代码", "质量", "性能", "结构", "类", "方法"] },
  "audit": { verbs: ["审计", "体检", "检查", "扫描", "review", "audit", "规范检查", "质量检查"], nouns: ["代码", "规范", "质量", "项目", "工程"] },
  "config-op": { verbs: ["配置", "环境", "部署", "迁移", "切换", "连不上", "连不了", "启动不了", "起不来", "k8s"], nouns: ["nacos", "redis", "数据库", "db", "环境", "yaml", "yml", "配置", "k8s"] },
};

const ROUTING_POLICY = { minimumScore: 3, minimumMargin: 2 };
const CONTRACT_MUTATIONS = new Set(["new-service", "add-api", "add-field", "add-business-cmd"]);
const BACKEND_DOMAIN = /后端|java|spring|maven|mybatis|controller|service|mapper|数据库|redis|nacos|mq|kafka|rocketmq|sql|crud|接口|字段|单测|单元测试|覆盖率|业务|模块上下文|上下文治理|项目目录|代码|配置|部署|缓存|ttl|事务|租户/i;
const FOREIGN_DOMAIN = /vue|react|前端|页面|组件|css|样式|原型|流程图|泳道图|设计说明书|天气|旅游|旅行|翻译|写(?:一首|首)?诗|诗歌创作|write\s+(?:a\s+)?poem|做饭|菜谱|股票|生成图片|绘制图片|修图/i;

function phraseHit(text, phrase) {
  return taskIntent.phraseMatches(text, phrase);
}

function testGenerationContext(text) {
  const clauses = text.split(/[,，。；;\n]|并且?|同时|以及|然后|另外|(?:和|及|再)(?=生成|编写|写|补充?|完善|新增|增加|添加|创建|设计)/u);
  const requested = (clause) => /(?:生成|编写|写|补充?|完善|新增|增加|添加|创建|设计)[^，。；;\n]{0,32}(?:单元测试|单测|测试用例|接口用例|行为契约测试)/u.test(clause);
  const matchedClauses = clauses.filter(requested);
  return { requested: matchedClauses.length > 0, matchedClauses, mutationText: clauses.filter((clause) => !requested(clause)).join("，") };
}

function taskClauses(text) {
  return text.split(/[,，。；;\n]|并且?|同时|然后|另外|再(?=设计|生成|编写|修复|检查|审计)/u).filter(Boolean);
}

// A task's requested work owns the route. Error/field names inside its input
// (for example a unit test's failure branch) are not separate mutation requests.
function semanticWorkflows(text) {
  const clauses = taskClauses(text);
  const has = (verbs, objects) => clauses.some(clause => [...clause.matchAll(new RegExp(verbs.source, `${verbs.flags}g`))]
    .some(verb => [...clause.matchAll(new RegExp(objects.source, `${objects.flags}g`))].some(object => Math.abs(verb.index - object.index) <= 48)));
  const workflows = new Set();
  const generators = [];
  if (has(/设计|评审|定义|对齐|审查|核对|\breview\b/iu, /接口|api\.md|契约/iu)
      || text.split(/[。；;\n]|并且?|然后|另外/u).some(block => /api\.md/iu.test(block) && /评审|审查|核对|review/iu.test(block) && /字段|权限|分页|请求|响应/u.test(block))) workflows.add("api-design");
  if (has(/生成|编写|写|补充?|完善|创建|设计/u, /单元测试|单测|行为契约测试|测试用例/u)) workflows.add("generate-tests");
  if (has(/接入|对接|适配|接线|检查|审计|核对|发送|发事件|投递|补齐/u, /\bmq\b|\bhttp\b|producer|consumer|消息封装|集成|事件/iu)) workflows.add("integration-adapter");
  if (has(/建立|刷新|生成|读取|查看|列出|治理/u, /目录快照|模块上下文|一跳|上下文快照/u)) workflows.add("project-context");
  if (has(/审计|检查|核对|防止|避免|禁止|限流|幂等/u, /数据安全|缓存安全|误删|全表|分布式锁|flushdb|flushall|\bttl\b/iu)) workflows.add("data-safety");
  if (has(/加|新增|增加|添加|落/u, /字段|列|属性/u)) workflows.add("add-field");
  if (has(/生成|编写|准备|输出|构建/u, /实体|\bentity\b|\bdto\b|\bvo\b|数据对象/iu)) generators.push("entity-codegen");
  if (has(/生成|编写|准备|输出|构建/u, /mybatis|mapper|\bxml\b/iu)) generators.push("mapper-xml-gen");
  if (has(/生成|编写|准备|预览|输出/u, /\bddl\b|建表|升级sql|迁移脚本/iu)) generators.push("db-migration");
  if (has(/生成|实现/u, /控制器|controller|服务|service/iu) && /契约/u.test(text)) generators.push("service-codegen");
  if (generators.length && !workflows.has("add-field")) workflows.add("scoped-generation");
  if (!workflows.size && has(/审计|审查|评审|检查|核对/u, /java|代码|源码|规范|质量/iu)) workflows.add("audit");
  return { workflows, generators };
}

function specializedTask(id, semantic) {
  if (id === "audit" && semantic.workflows.has("api-design")) return { ...TASK_TYPES.audit,
    name: "后端接口契约设计与评审", skills: ["api-design-be"], standards: ["04", "07", "11", "13", "29"],
    rules: ["B1", "B2", "B12", "B24", "B29", "B30", "B31", "B32"], javaGates: [],
    steps: ["1. 读取 api.md、接口目标和已有契约，核对真实来源与待确认项", "2. 按 api-design-be 设计或评审方法、路径、字段与权限；语义结论另行核验", "3. 契约生成/迁移沿用 contract/codegen 预览与确认链，检查后回查同 runId 状态"], tools: ["contract", "validate"], specialization: "api-design-be" };
  if (id === "new-service" && semantic.workflows.has("scoped-generation")) return { ...TASK_TYPES["new-service"],
    name: "契约产物生成规划", skills: [...new Set(semantic.generators)], specialization: "contract-artifacts",
    steps: ["1. 读取并校验已确认的 wl-contract.json，缺少契约先补输入", "2. codegen plan 可能包含关联产物，必须展示完整实际产物和差异；所选 Skill 子集不等于局部执行器", "3. 仅按完整计划确认链生成，实际生成产物与未验证项在回执中列明"] };
  return getTask(id);
}

function classifyTask(userInput, explicitType, context = {}) {
  const text = typeof userInput === "string" ? taskIntent.analyzeTask(userInput).activeText.toLowerCase().trim() : "";
  if (explicitType) {
    const task = getTask(explicitType);
    return { status: task ? "matched" : "gap", task, candidates: [], reasons: [task ? "explicit-task-type" : "unknown-task-type"], policy: ROUTING_POLICY };
  }
  const targetEvidence = (context.targets || []).some((file) => /\.java$|(?:^|\/)pom\.xml$|mapper[^/]*\.xml$/i.test(file));
  const foreignTargets = (context.targets || []).length > 0 && context.targets.every((file) => /\.(?:vue|[cm]?[jt]sx?|html?|css|scss|sass|less|svelte)$/i.test(file));
  // 项目技术栈可以补足模糊请求的上下文，不能覆盖本次明确的前端或日常意图。
  const taskBackendEvidence = /后端|java|spring|maven|mybatis|controller|mapper|redis|nacos|kafka|rocketmq|outbox|幂等|重试|重抛|投递|集成可靠性/i.test(text);
  const backendEvidence = taskBackendEvidence || targetEvidence || context.backendProject === true;
  const related = BACKEND_DOMAIN.test(text) || backendEvidence;
  if ((FOREIGN_DOMAIN.test(text) || foreignTargets) && !taskBackendEvidence && !targetEvidence) {
    return { status: "not-applicable", task: null, candidates: [], reasons: ["outside-backend-domain"], policy: ROUTING_POLICY };
  }
  const commentsOnly = /注释|javadoc|职责说明/i.test(text) && !/新增.*接口|实现.*(?:接口|功能|逻辑)|修复.*(?:bug|故障|异常)|重构|创建.*(?:服务|模块)/i.test(text);
  if (commentsOnly && !backendEvidence) return { status: "needs-context", task: null, candidates: [], reasons: ["comment-task-needs-java-target-or-backend-context"], policy: ROUTING_POLICY };
  if (backendEvidence && commentsOnly) {
    const baseline = { ...TASK_TYPES.audit, name: "后端注释基础约束", skills: [], standards: ["03", "19"], rules: ["B12"], javaGates: ["J2"],
      steps: ["1. 根据真实模块、业务边界与调用关系补充职责说明，缺少事实单独报告", "2. validate <实际文件> --rules B12 --run-id <id>；格式检查另跑 J2", "3. status --run-id <id> 核对真实覆盖与未验证的语义"], tools: ["validate"], baselineKind: "comments" };
    return { status: "baseline", task: baseline, candidates: [], reasons: ["backend-comment-baseline", "semantic-comment-review-not-proven-by-static-check"], policy: ROUTING_POLICY };
  }
  if (phraseHit(text, "抽取业务文档") || phraseHit(text, "整理业务文档")) {
    return { status: "matched", task: getTask("extract-business-doc"), candidates: [], reasons: ["explicit-business-document-intent"], policy: ROUTING_POLICY };
  }
  if (backendEvidence && /运行日志|服务日志|后台日志|后端日志|日志巡检|(?:排查|诊断|巡检).{0,8}日志|日志.{0,30}(?:崩溃|异常|oom|消费失败|重启)/i.test(text)
    && /检查|巡检|排查|定位|诊断|修复|处理/i.test(text)) {
    return { status: "matched", task: getTask("fix-bug"), candidates: [], reasons: ["backend-runtime-log-investigation"], policy: ROUTING_POLICY };
  }
  if (backendEvidence && /outbox|集成|抛送|投递|\bmq\b|\bhttp\b/i.test(text) && /审查|审计|核对|梳理|可靠性|幂等|重试|重抛|边界|质量门/i.test(text)) {
    return { status: "matched", task: getTask("integration-adapter"), candidates: [], reasons: ["backend-integration-review-intent"], policy: ROUTING_POLICY };
  }
  // “编写接口测试用例”的对象是测试，不能因“写 + 接口”变成新增业务接口。
  // 独立的“新增接口并补充测试”保留两个工作流，交给调用方明确组合或分别路由。
  const testing = testGenerationContext(text);
  const semantic = semanticWorkflows(text);
  const candidates = TASK_IDS.map((id) => {
    const task = TASK_TYPES[id];
    const scoringText = CONTRACT_MUTATIONS.has(id) ? testing.mutationText : text;
    const hits = task.triggers.filter((t) => phraseHit(scoringText, t));
    let score = hits.reduce((n, t) => n + (t.length >= 3 ? 3 : 2), 0);
    const matrix = KEYWORD_MATRIX[id];
    if (matrix) {
      const verbHit = matrix.verbs.some((v) => phraseHit(scoringText, v));
      const nounHit = matrix.nouns.some((n) => phraseHit(scoringText, n));
      score += verbHit && nounHit ? 4 : verbHit || nounHit ? 1 : 0;
    }
    if (id === "generate-tests" && testing.requested) {
      score = Math.max(score, ROUTING_POLICY.minimumScore);
      hits.push(...testing.matchedClauses);
    }
    if (id === "add-api" && !/接口|方法|\bapi\b|controller|查询|导出|保存/iu.test(scoringText)) score = 0;
    const owned = semantic.workflows.has(id) || id === "audit" && semantic.workflows.has("api-design") || id === "new-service" && semantic.workflows.has("scoped-generation");
    if (owned) { score = Math.max(score, 8); hits.push("bounded-workflow-object-and-action"); }
    if (testing.requested && id === "fix-bug" && !taskClauses(testing.mutationText).some(clause => /修复|定位|解决|修正|fix/iu.test(clause) && /bug|异常|失败|空指针|问题|npe/iu.test(clause))) score = 0;
    if (semantic.workflows.has("api-design") && id === "fix-bug" && !/修复|定位|解决|修正|fix/iu.test(text)) score = 0;
    if (semantic.workflows.has("audit") && id === "fix-bug" && !/修复|解决|修正|改掉|改好|\bfix\b/iu.test(text)) score = 0;
    if (semantic.workflows.has("add-field") && id === "config-op" && !/nacos|redis|环境|部署|配置|连接|k8s/iu.test(text)) score = 0;
    // 缓存行为风险由 data-safety 负责，连接/环境问题仍交给 config-op。
    if (id === "fix-bug" && /检查|审计/.test(text) && /修复|fix/.test(text)) score += 3;
    if (id === "data-safety" && /redis|缓存/.test(text) && /ttl|锁|flush|序列化/.test(text)) score += 8;
    return { id, name: task.name, score, hits };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const first = candidates[0];
  const second = candidates[1];
  if (testing.requested && candidates.some((item) => CONTRACT_MUTATIONS.has(item.id) && item.score >= ROUTING_POLICY.minimumScore)) {
    return { status: "ambiguous", task: null, candidates: candidates.slice(0, 5), reasons: ["independent-contract-and-test-workflows"], policy: ROUTING_POLICY };
  }
  if (semantic.workflows.has("scoped-generation") && candidates.some(item => ["add-api", "add-business-cmd"].includes(item.id) && item.score >= ROUTING_POLICY.minimumScore)) {
    return { status: "ambiguous", task: null, candidates: candidates.slice(0, 5), reasons: ["independent-contract-and-artifact-workflows"], policy: ROUTING_POLICY };
  }
  if (first && first.score >= ROUTING_POLICY.minimumScore) {
    if (second && first.score - second.score < ROUTING_POLICY.minimumMargin) return { status: "ambiguous", task: null, candidates: candidates.slice(0, 5), reasons: ["insufficient-score-margin"], policy: ROUTING_POLICY };
    return { status: "matched", task: specializedTask(first.id, semantic), score: first.score, candidates: candidates.slice(0, 5), reasons: ["trigger-threshold-and-margin-satisfied"], policy: ROUTING_POLICY };
  }
  if ((backendEvidence || targetEvidence) && /开发|修改|改动|实现|代码/.test(text) && !/未知|不支持/.test(text)) return { status: "baseline", task: getTask("audit"), candidates, reasons: ["backend-baseline-rules-only", "specific-skill-unresolved"], policy: ROUTING_POLICY };
  return { status: related ? "gap" : "needs-context", task: null, candidates, reasons: [related ? "related-task-without-covered-route" : "insufficient-task-context"], policy: ROUTING_POLICY };
}

function detectTask(userInput) {
  const result = classifyTask(userInput);
  return result.status === "matched" ? { task: result.task, score: result.score, candidates: result.candidates } : null;
}

function getTask(taskId) {
  return TASK_TYPES[taskId] || null;
}

function listTasks() {
  return TASK_IDS.map((id) => ({
    id,
    name: TASK_TYPES[id].name,
    mode: TASK_TYPES[id].mode,
    triggerExamples: TASK_TYPES[id].triggers.slice(0, 4),
    ruleCount: TASK_TYPES[id].rules.length,
    skillCount: TASK_TYPES[id].skills.length,
    requiresContract: TASK_TYPES[id].requiresContract,
  }));
}

function buildRuleSubset(taskId) {
  const task = getTask(taskId);
  if (!task) return [];
  return task.rules;
}

function buildJavaGateSubset(taskId) {
  const task = getTask(taskId);
  if (!task) return [];
  return task.javaGates;
}

function buildScopeFilter(taskId) {
  const task = getTask(taskId);
  if (!task) return null;
  return { rules: task.rules, javaGates: task.javaGates, skills: task.skills, standards: task.standards };
}

// Pre-flight 证据：把任务要求的 standards/skills 变成可校验的文件清单（路径 + sha256）。
// 哈希证明工具可定位文件及其内容版本，不证明模型发现、选中或读取了文件。
function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function resourceEvidence(projectRoot, relative) {
  const file = resolveResourcePath(projectRoot || PACKAGE_ROOT, relative, PACKAGE_ROOT);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { file: null, state: "missing", reason: fs.existsSync(file) ? "resource-is-not-file" : "resource-missing" };
  const source = file.startsWith(path.join(PACKAGE_ROOT, "files") + path.sep) ? "package" : "project-override";
  return { resourceId: relative, file, source, package: pkg.name, packageVersion: pkg.version, sha256: hashFile(file), state: "present" };
}

function buildPreflightEvidence(taskId, projectRootInput) {
  const task = typeof taskId === "object" ? taskId : getTask(taskId);
  if (!task) return null;
  taskId = task.id;
  const root = projectRootInput ? path.resolve(projectRootInput) : null;
  const standards = task.standards.map((id) => {
    const name = fs.readdirSync(PACKAGE_STANDARDS_ROOT).find((file) => file.startsWith(`${id}-`) && file.endsWith(".md"));
    return { id, ...(name ? resourceEvidence(root, `.github/standards/${name}`) : { file: null, state: "missing" }) };
  });
  const skills = task.skills.map((name) => {
    const category = fs.readdirSync(PACKAGE_SKILLS_ROOT, { withFileTypes: true }).find((entry) => entry.isDirectory() && fs.existsSync(path.join(PACKAGE_SKILLS_ROOT, entry.name, name, "SKILL.md")));
    return { name, ...(category ? resourceEvidence(root, `.github/skills/${category.name}/${name}/SKILL.md`) : { file: null, state: "missing" }) };
  });
  const source = [...standards, ...skills].some((item) => item.source === "project-override") ? "project-and-package" : "package";
  return {
    taskId, source, package: pkg.name, packageVersion: pkg.version,
    evidenceKind: "file-snapshot", modelRead: "unverified",
    ready: [...standards, ...skills].every((item) => item.state === "present"),
    standardsTotal: standards.length, standardsMissing: standards.filter((item) => item.state === "missing").length,
    skillsTotal: skills.length, skillsMissing: skills.filter((item) => item.state === "missing").length,
    preflightHash: crypto.createHash("sha256").update(JSON.stringify({ taskId, packageVersion: pkg.version, standards, skills })).digest("hex"),
    standards, skills,
  };
}

function buildTaskPipeline(taskId) {
  const task = typeof taskId === "object" ? taskId : getTask(taskId);
  if (!task) return null;
  const readonly = task.mode === "readonly";
  const nodes = [
    { id: "discover", kind: "discover", maxRetries: 1, timeoutMs: 15000, outputContract: "project-slice@1" },
    { id: "context", kind: "context", dependsOn: ["discover"], maxRetries: 1, timeoutMs: 15000, outputContract: "context-plan@1" },
    { id: "validate", kind: "validate", dependsOn: ["context"], maxRetries: 1, timeoutMs: 30000, outputContract: "validation-result@1" },
  ];
  if (readonly) {
    nodes.push({ id: "verify", kind: "verify", dependsOn: ["validate"], maxRetries: 1, timeoutMs: 60000, outputContract: "assurance-result@1" });
  } else {
    nodes.push(
      { id: "plan", kind: "plan", dependsOn: ["validate"], maxRetries: 1, timeoutMs: 30000, outputContract: "write-plan@1" },
      { id: "approval", kind: "approval", dependsOn: ["plan"], requiresConfirmation: true, outputContract: "approval@1" },
      { id: "apply", kind: "apply", dependsOn: ["approval"], sideEffect: "local-write", requiresConfirmation: true, outputContract: "apply-result@1" },
      { id: "verify", kind: "verify", dependsOn: ["apply"], maxRetries: 1, timeoutMs: 60000, outputContract: "assurance-result@1" },
    );
  }
  return planPipeline({ id: `${task.id}-pipeline`, nodes });
}

function formatTaskPlan(task, options = {}) {
  const pipeline = buildTaskPipeline(task.id);
  const lines = [
    `🎯 任务类型：${task.name}（${task.id}）`,
    `模式：${task.mode}${task.requiresContract ? "（需要 wl-contract.json）" : ""}`,
    "",
    "📋 涉及 Skill：",
    ...task.skills.map((s) => `  - ${s}`),
    "",
    "📖 必读 Standards：",
    `  ${task.standards.join(", ")}`,
    "",
    `🔍 必跑规则子集（${task.rules.length} 条）：`,
    `  ${task.rules.join(", ") || "（配置类，由 config doctor 兜底）"}`,
    "",
    `🏗 Java 质量门：${task.javaGates.join(", ") || "（无额外 Maven 门）"}`,
    "",
    "⚙️ 计划步骤（尚未执行）：",
    ...task.steps,
    "",
    "🛠 可用工具：",
    `  ${task.tools.join(", ")}`,
    "",
    "🧭 计划节点（尚未执行）：",
    `  ${pipeline.nodes.map((node) => node.id).join(" → ")}`,
    `  pipelineHash: ${pipeline.pipelineHash}`,
    "",
    "🔐 文件快照（可定位和哈希；模型是否读取尚未验证）：",
    `  使用 wl-skills-bd task --type ${task.id} --json 或 MCP wls_be_task 获取 preflight.preflightHash 与文件哈希清单`,
  ];
  if (options.targetFile) lines.splice(2, 0, `目标：${options.targetFile}`);
  return lines.join("\n");
}

module.exports = {
  ROUTING_POLICY,
  classifyTask,
  TASK_IDS,
  TASK_TYPES,
  buildJavaGateSubset,
  buildPreflightEvidence,
  buildRuleSubset,
  buildScopeFilter,
  buildTaskPipeline,
  detectTask,
  formatTaskPlan,
  getTask,
  listTasks,
};
