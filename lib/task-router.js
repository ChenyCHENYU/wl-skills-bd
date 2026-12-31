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
    standards: ["04", "05", "06", "07", "10", "11", "13", "14", "15", "17", "28", "29"],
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
    standards: ["05", "06", "08", "10", "11", "15", "17", "28", "29"],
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
    standards: ["05", "06", "07", "08", "10", "14", "17", "22", "29"],
    ...taskRules("fix-bug"),
    steps: [
      "1. 定位 bug（用户描述 + 错误堆栈 + 涉及文件）",
      "2. 用 troubleshoot \"<错误关键字>\" 诊断；有日志时用 troubleshoot --file <项目内日志> --run-id <id> --json 读取有界运行证据，无日志明确未验证",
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
    standards: ["02", "05", "06", "10", "15", "16", "17", "19", "22", "28", "29"],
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
    standards: ["06", "22", "30"],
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
    triggers: ["抽取业务文档", "业务理解", "接手陌生模块", "整理业务文档", "业务说明", "这模块业务是啥", "后端业务沉淀", "提取业务文档"],
    skills: ["business-doc-extract-be"],
    standards: ["02"],
    ...taskRules("extract-business-doc"),
    evidenceChecks: ["business-document-sources", "business-document-review"],
    steps: ["1. 用当前模块和同一 runId 调用 wls_be_context 或 context plan --module <模块> --task 抽取业务文档 --run-id <id>", "2. 按 businessSources.anchors 核对 Java 声明和 Mapper 语句位置，检查遗漏范围", "3. 逐项标明来源和待确认的业务含义。工具不代写文档或签署验收"],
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
  const clauses = text.split(/[,，。；;\n]|并且?|同时|以及|然后|另外|(?:和|及|再)(?=生成|编写|写|补充?|完善|新增|增加|添加|创建|设计)|\band\s+(?=add|write|generate|design)\b/iu).map(clause => clause.trim()).filter(Boolean);
  const requested = (clause) => /(?:生成|编写|写|补充?|完善|新增|增加|添加|创建|设计)[^，。；;\n]{0,32}(?:单元测试|单测|测试用例|回归用例|回归测试(?!报告|结果|环境)|接口用例|行为契约测试)|\b(?:generate|add|write|design)\s+(?:\w+\s+){0,3}regression (?:tests?|(?:test )?cases?)\b/iu.test(clause);
  const matchedClauses = clauses.filter(requested);
  // The behavior under test (e.g. “不重复落库”) is not a second coding request.
  const mutations = clauses.filter(clause => !requested(clause) && (!matchedClauses.length || !/^(?:保证|覆盖|包括|确保|验证|预期|包括验证|cover\b|for\b)/iu.test(clause)));
  return { requested: matchedClauses.length > 0, matchedClauses, mutationText: mutations.join("，") };
}

// An API regression is a Test deliverable even in a Spring checkout. Only an
// explicit unit-test boundary or an independent implementation task overrides it.
const unitTest = /单元测试|单测|行为契约测试|\b(?:junit\d*|mockito|mockmvc|unit tests?)\b/iu;
const coverageReview = /(?:检查|核对|验证|评估|复核|查看|审查)[^，。；;\n]{0,12}(?:测试覆盖|测试是否覆盖|回归覆盖)|\b(?:verify|check|review)\s+test coverage\b/iu;
function apiTestRequest(text, testing) {
  if (unitTest.test(text)) return false;
  return testing.matchedClauses.some(clause => /接口|\bapi\b/iu.test(clause))
    || /\b(?:generate|write|design|add)\s+(?:\w+\s+){0,4}(?:api|endpoint)\s+(?:regression\s+)?(?:tests?|(?:test )?cases?)\b/iu.test(text);
}

function hasBackendAction(text) {
  return /(?:修复|修改|排查|检查|核对|诊断|重构|实现|新增|审查|定位|分析)[^，。；;\n]{0,24}(?:后端服务|业务接口|消费者|死信|水位|事务|零行|影响行数|mapper|spring)|新增接口|修改接口/iu.test(text)
    || unitTest.test(text) || idempotencyReview(text);
}

function idempotencyReview(text) {
  return taskClauses(text).some(clause =>
    /幂等|重复(?:扣(?:减|款|费|库存)|提交|下单|入账|发货)|\bidempoten(?:cy|ce|t)\b/iu.test(clause)
    && /后端|服务端|接口|扣库存|扣款|java|spring|mapper|\b(?:backend|api|server)\b/iu.test(clause)
    && /排查|复核|定位|检查|核对|诊断|审查|分析|审计|\b(?:check|investigate|review|diagnose|audit)\b/iu.test(clause)
    && !/测试(?:用例|覆盖|脚本|断言)|是否覆盖|有没有测到|回归用例|单元测试|单测|test coverage/iu.test(clause));
}

function taskClauses(text) {
  return text.split(/[,，。；;\n]|并且?|同时|然后|另外|再(?=设计|生成|编写|修复|检查|验证|核对|审计)|\b(?:and|then)\s+(?=(?:verify|check|review)\s+test coverage\b)/iu).filter(Boolean);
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
  if (has(/生成|编写|准备|输出|构建/u, /mybatis|mapper|\bxml\b/iu) || /^生成\s*sql$/iu.test(text)) generators.push("mapper-xml-gen");
  if (has(/生成|编写|准备|预览|输出/u, /\bddl\b|建表|升级sql|迁移脚本/iu)) generators.push("db-migration");
  if (has(/生成|实现/u, /控制器|controller|服务|service/iu) && (/契约/u.test(text) || /^生成\s*service$/iu.test(text))) generators.push("service-codegen");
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

const crossModule = /跨(?:模块|服务|系统)|关联(?:模块|服务|系统)|下游(?:模块|服务|系统)?|(?:保存|提交|写入)后[\u3400-\u9fff]{2,8}(?:和|与|、)[\u3400-\u9fff]{2,8}(?:没|未|不)(?:更新|同步)/u;
function readbackIntent(text) {
  if (/git|分支|提交记录|流水线|提交代码|代码提交|回归用例|回归测试|测试用例|单元测试|单测|\bregression tests?\b/iu.test(text)) return false;
  if (idempotencyReview(text)) return true;
  if (/(?:消费成功|已消费|保存成功|写入成功|提交成功)[^。；;\n]{0,24}(?:没(?:有)?|未|不)(?:记录|数据|同步|更新|写入|落库|入库)|(?:同步|写入|消费|重试)后.{0,10}重复(?:记录|写入|落库|入库)|\b(?:update|write|affected|updated)\b.{0,28}\b(?:zero|0) rows?\b/iu.test(text)) return true;
  if (/(?:字段|数据|记录)[^。；;\n]{0,16}(?:未|没|没有|不)(?:同步|更新)[^。；;\n]{0,20}(?:旧值|旧数据|原值)/u.test(text)) return true;
  if (crossModule.test(text) && /回读|读回|数据一致性|是否同步|(?:不|没|没有|未)(?:同步|更新)|数据不一致|还是旧/u.test(text)) return true;
  if (/(?:零|0)行(?:更新|写入|却|仍|也|假成功)|(?:影响行数|更新行数)(?:为|是|[=:])?\s*(?:零|0)(?!\d)|同一(?:个)?请求.{0,12}(?:两条记录|重复(?:入库|落库|写入))/u.test(text)) return true;
  if (/写后回读|跨(?:模块|服务)[^，。；;\n]{0,18}(?:数据一致性|不同步|数据不一致)|重复提交|(?:旧|原|同一)版本(?:重放|重提)|(?:影响|更新)(?:行数为?|了)?(?:0|零)行/u.test(text)) return true;
  return /(?:保存|提交|更新|写入|修改)[^，。；;\n]{0,12}(?:成功了?|后)[^。；;\n]{0,24}(?:查询|回读|回显|回填|重查|同步|未更新|旧数据|旧值|数据不?一致)/u.test(text);
}

// Read-only diagnosis keeps the concrete evidence request visible. It never
// schedules write steps or infers service health from a clean static scan.
function runtimeInvestigation(text, excluded, inspect, repair, constructor) {
  const log = /运行日志|服务日志|后台日志|后端日志|日志巡检|(?:检查|查看|看看|[查看]一?下|排查|诊断|巡检)[^，。；;\n]{0,24}日志|日志.{0,30}(?:崩溃|异常|oom|消费失败|重启)/iu.test(text);
  const incident = /内存(?:溢出|耗尽)|堆栈?溢出|栈溢出|服务(?:崩溃|异常退出|启动失败|[^，。；;\n]{0,8}(?:异常|频繁|一直|反复)重启)|消息(?:消费失败|消费异常|丢失|投递失败)|丢消息|数据库(?:报错|异常|死锁|连接失败)|性能异常|outofmemoryerror|stackoverflowerror|\boom(?:killed)?\b|crashloopbackoff/iu.test(text)
    || /(?:为什么|为何)[^，。；;\n]{0,20}服务重启|(?:服务|spring(?: boot)?)(?:为什么|为何|怎么会|又|自动|突然)重启|(?:服务|spring(?: boot)?)重启(?:了|的?原因)|\bwhy (?:did|does|is) (?:(?:the|my|our) )?(?:spring (?:boot )?)?service restart/iu.test(text);
  const logRequest = log || /\b(?:service|spring(?: boot)?|application|consumer)\s+logs?\b/iu.test(text);
  const startup = /(?:服务|java|spring(?: boot)?).{0,15}(?:启动不起来|启动失败|无法启动|启动不了|fails? to start|startup failure)/iu.test(text);
  if ((logRequest && (inspect || repair || /分析|只查/u.test(text))) || (!constructor && (incident || startup) && (inspect || /为什么|为何|怎么回事|排查|分析|只查|\bwhy\b/iu.test(text)))) {
    if (excluded.some(item => item.kind === "prohibited" && /日志/u.test(item.text))
        || /(?:不|别|无需|跳过)(?:再|要|用)?(?:查|看|读|检查|分析|扫描|巡检)?(?:服务|后端|后台|运行)?日志/u.test(text))
      return { reason: "backend-runtime-log-declined", task: null,
        missing: "本轮不读取日志。请提供脱敏异常栈，或说明可核对的源码范围。" };
    const task = repair ? { ...TASK_TYPES["fix-bug"] } : {
      ...TASK_TYPES["fix-bug"], name: "后端运行日志巡检", mode: "readonly", rules: [], javaGates: [],
      tools: ["troubleshoot"], steps: [
        "1. 确认项目内日志相对路径，未指定时先询问，不连接在线服务",
        "2. troubleshoot --file <项目内日志> --run-id <id> --json 或 wls_be_troubleshoot({ logFile, runId })，只查最近 1 MiB",
        "3. 对照窗口、行号和信号复核运行证据；未命中不证明系统健康，修复和回归另行验证",
      ],
    };
    return { task: { ...task, evidenceChecks: ["runtime-log"] }, reason: "backend-runtime-log-investigation" };
  }
  return null;
}

function failureSignals(text) {
  const dependencyFailure = /jenkins|maven|构建|编译/iu.test(text) && /缺少|找不到|无法解析|(?:编译|构建)失败|cannot find symbol|nosuchmethoderror/iu.test(text);
  const missingValue = /(?:接口|dto|json|请求|响应|后端)/iu.test(text) && /未填|没填|未录入|未传|缺省|\bnull\b/iu.test(text)
    && /(?:回显|返回|变成|转成|显示|填成|补成|默认)(?:成|了|为|是|成了)?\s*0(?!\d)/u.test(text);
  const failedApi = /(?:接口|\bapi\b).{0,12}(?:失败|异常|报错)|\bapi (?:failed|failure|errors?)\b/iu.test(text)
    && /只读|排查|分析|定位|检查|复盘|诊断|\b(?:diagnose|investigate|inspect|read[- ]only)\b/iu.test(text);
  return { dependencyFailure, missingValue, failedApi };
}

function syncSignals(text, readback) {
  const delivery = /(?:消息|消费[者端]?|死信|入站|inbox|outbox|dead[- ]letters?|\b(?:dlq|consumers?|consumption|messages?|redelivery)\b)/iu.test(text)
    && (readback || /死锁|卡死|积压|死信|幂等|不重试|重试(?:耗尽|次数用完)|没消费|未消费|重复(?:入库|落库|消费)|\b(?:stuck|deadlock|backlog|exhausted|duplicate|redelivery)\b/iu.test(text));
  const watermark = /水位|游标|\bwatermark\b/iu.test(text) && /增量|同步|漏(?:数|行|单)|不推进|停滞|重复|分页|stuck|missing/iu.test(text);
  return { delivery, watermark };
}

function diagnose(text, excluded) {
  const inspect = /检查|校验|巡检|排查|定位|诊断|查看|[查看](?:一?下|一看)|找(?:一下|下)?(?:原因|根因)|看看|核对|复核|审计|审查|(?:怎么|如何)处理|\b(?:review|inspect|check|diagnose|investigate|troubleshoot|audit)\b/iu.test(text);
  const repair = /修复|修正|解决|修好|\bfix\b/iu.test(text);
  if (/日志(?:表|模型|字段|实体)|单测|单元测试|测试用例|回归用例|回归测试|生成.*测试|\bregression tests?\b/iu.test(text)) return null;
  const readback = readbackIntent(text);
  const { delivery, watermark } = syncSignals(text, readback);
  const constructor = /spring|bean|装配|注入/iu.test(text) && /构造器|构造函数|autowired|\bconstructors?\b/iu.test(text);
  const runtime = runtimeInvestigation(text, excluded, inspect, repair, constructor);
  if (runtime) return runtime;
  // Symptom-only requests may select evidence, never a write. The action
  // policy separately preserves questions, plans and prohibitions.
  const implement = /新增|增加|改造|开发|实现|生成|重构|接入|\b(?:build|create|implement)\b/iu.test(text);
  const inspectSync = (delivery || watermark) && !implement;
  if (!repair && readback && !inspectSync && !implement) return {
    reason: "backend-write-readback-investigation",
    task: { ...TASK_TYPES.audit, name: idempotencyReview(text) ? "幂等性与重复提交回读核对" : "提交与跨模块回读核对", rules: ["B1", "B5", "B18", "B20", "B21", "B26", "B29"],
      standards: ["05", "06", "07", "10", "11", "29"], javaGates: [], tools: ["validate"],
      steps: ["1. 列出本次提交的业务主键、已确认字段与受影响模块，逐个指定回读入口",
        "2. 在写入方和关联模块执行 validate，核对事务、写条件与字段映射。运行结果单独验收"] },
  };
  const { dependencyFailure, missingValue, failedApi } = failureSignals(text);
  if (repair || !(inspect || inspectSync || failedApi || dependencyFailure || (missingValue && /分析|解释/u.test(text)))) return null;
  return evidenceReview(text, { delivery, watermark, readback, dependencyFailure, missingValue, failedApi, constructor, inspect });
}

function evidenceReview(text, { delivery, watermark, readback, dependencyFailure, missingValue, failedApi, constructor, inspect }) {
  if (/feign|resttemplate|httputil/iu.test(text)) return {
    reason: "backend-integration-review-intent",
    task: { ...TASK_TYPES["integration-adapter"], name: "跨服务调用与事务排查", tools: ["validate", "review"],
      steps: ["1. 从事务入口跟踪实际 Feign / HTTP 调用链，核对超时与失败语义", "2. 对包含客户端声明与调用方的模块执行 validate，核对 B20、B21 和未解析路径", "3. 联调、远端落库与回滚语义须另取运行证据，静态检查不能证明同步成功"] },
  };
  const audit = (name, rules, standards, verify, skills = ["convention-audit-be"], base = TASK_TYPES.audit) => ({
    reason: "backend-change-readiness-investigation",
    task: { ...base, name, rules, standards, skills, javaGates: [], tools: ["validate"],
      steps: ["1. 核对涉及的源码、变更基线和实际交付范围", "2. validate <目标模块> --rules " + rules.join(",") + " --run-id <id>，同时核对 change-readiness", "3. " + verify] },
  });
  const cursorCheck = "验证同时间多条记录跨页、延迟到达、失败重试与重启后的连续性。按实际排序键和提交边界核对，不重置线上水位。";
  if (delivery) return audit("消息消费与重试排查", ["B5", "B18", "B20", "B21", ...(watermark || readback ? ["B26"] : []), "B33"], ["05", "06", "22", "30"],
    "按同一业务键核对锁归属、实际写入行数、ACK、重试上限和死信恢复路径。用独立样本验证重复消费和单条失败不阻塞后续。不自动重放。" + (watermark ? cursorCheck : ""),
    ["integration-adapter-be", "convention-audit-be"], TASK_TYPES["integration-adapter"]);
  if (watermark) return audit("增量同步水位检查", readback ? ["B18", "B26", "B33"] : ["B26", "B33"], ["06", "30"], cursorCheck);
  if (/分页|翻页|pageSize/iu.test(text) && /重复|漏(?:数|行|单)|排序不稳定|总数不符|少数据/u.test(text))
    return audit("分页重复与漏行排查", ["B26", "B29"], ["06", "07"], "对照相邻页的业务主键、排序、筛选和总数。用相同排序值跨页的数据核对实际响应，静态校验不能证明无重漏。");
  if (missingValue)
    return audit("接口空值与零值核对", ["B26", "B32"], ["04", "06", "07", "11"], "对照同一条记录的请求、入库值和响应。分别构造未传、null、0 和有效值，按契约判断，不自动用 0 补空。");
  if (/(?:重量|质量单位|重量单位|称重)/u.test(text) && /(?:公斤|千克|吨|\bkg\b|\bt\b)/iu.test(text)
      && /换算|折算|转(?:换|吨|公斤|千克|kg|t)|倍|精度/iu.test(text))
    return audit("重量单位与精度核对", ["B26", "B32"], ["06", "07", "11"], "先核对项目约定、源字段单位和精度，再对照原始输入、存储、接口与回显。验证空值、零值和小数，未声明单位时不推测换算关系。");
  if (/(?:dto|反序列化|json)/iu.test(text) && /收(?:到|成)?(?:了)?(?:空|\s*null)|字段丢失|绑定失败|字段未映射|取不到/iu.test(text))
    return audit("请求字段绑定检查", ["B26", "B32"], ["04", "07", "11"], "核对脱敏请求与实际绑定字段，包括命名策略、缺省、显式 null 和 0。用真实序列化配置验证，不能将未录入值填成 0。");
  if (/(?:事务|transaction).{0,12}(?:回滚|rollback)|(?:回滚|rollback).{0,10}(?:事务|transaction)/iu.test(text))
    return audit("事务回滚与重试核对", ["B5", "B18", "B20", "B21"], ["05", "06", "22"], "按实际事务边界注入单次失败，核对本地回滚、远端是否已写入和相同业务键重试结果。静态检查不证明已回滚，不重放线上消息。");
  return reviewBackendBoundary(text, { dependencyFailure, failedApi, constructor, inspect }, audit);
}

function reviewBackendBoundary(text, { dependencyFailure, failedApi, constructor, inspect }, audit) {
  if (constructor
      || /(?:java|后端)\s*(?:服务|service|组件)[^，。；;\n]{0,12}(?:双|多(?:个)?|两个)构造(?:器|函数)/iu.test(text))
    return audit("Spring 构造器装配检查", ["B28", "B34"], ["05", "14", "29"], "补充真实 Spring 上下文启动证据，mock 单测不能证明装配成功");
  if (/\bjar\b|公共包|依赖包/iu.test(text) && (dependencyFailure || /版本|不一致|私服|发布|不匹配|不同步/u.test(text)))
    return audit("公共依赖与消费版本检查", ["B27", "B32"], ["15", "29"], "核对消费端干净环境实际解析的坐标、哈希和编译结果，B27 只检查 BOM 锁定，不能证明私服可获取");
  if (/mapper|mybatis/iu.test(text) && /(?:更新|影响|写入)(?:的|影响)?行数|受影响的?行|(?:affected|updated)[ -]rows?|row count/iu.test(text))
    return audit("Mapper 写入行数检查", ["B18"], ["06", "29"], "沿调用方核对 Mapper 返回值是否被丢弃。区分单条、批量、幂等重试，按业务预期核对零行和多行分支，不能假定所有写入都应影响一行。");
  if (inspect && /mapper|mybatis|\bsql\b/iu.test(text) && /重复(?:投影|列|别名)|(?:投影|列名?|别名)重复|双花括号|绑定失败|参数绑定|稀疏参数|渲染错误|语法错误|duplicate (?:columns?|aliases)/iu.test(text))
    return audit("Mapper 查询列映射检查", ["B26"], ["06", "29"], "核对 SELECT 投影、INSERT 列与值、参数占位符和动态条件。用单个可选字段有值、其他为空的样本验证实际 SQL。");
  if ((/\bddl\b|表结构|迁移脚本/iu.test(text) && /漏跑|漏执行|未执行|没执行|同步|环境|sit/iu.test(text))
      || missingColumnIncident(text))
    return audit("数据库变更与环境交付检查", ["B26", "B31"], ["07", "12", "29"], "逐环境核对迁移记录与实际列结构；手动 DDL 需 DBA 确认，静态检查不能证明 SIT 已执行", ["db-migration", "convention-audit-be"]);
  if (failedApi)
    return audit("接口失败排查", ["B1", "B5", "B18", "B20", "B32"], ["05", "07", "11"], "按原始请求、响应码与异常链核对失败位置。没有运行证据时列为待验证，不自动重发。");
  return null;
}

function missingColumnIncident(text) {
  return /\b(?:sit|uat|dev|prod)\b|数据库|数据表|表结构|\bunknown column\b.{0,80}\bin (?:field list|where clause|order clause)\b/iu.test(text)
    && /缺(?:少|失)?列|缺(?:少|失)?字段|列(?:缺失|不存在)|字段(?:缺失|不存在)|\bunknown column\b/iu.test(text)
    && !/excel|csv|表头|报表|导出|导入|前端|表格|(?:接口|响应|请求|报文|返回值|DTO|JSON)(?:中的?|里的?|的)?\s*字段/iu.test(text);
}

function separateTestRequest(text, explicitType) {
  let testing = testGenerationContext(text);
  const apiTests = apiTestRequest(text, testing);
  const coverage = !unitTest.test(text) && coverageReview.test(text);
  const separateTest = !explicitType && (apiTests || coverage) && hasBackendAction(testing.mutationText)
    && !/(?:新增|添加|创建|实现|修改|变更)[^，。；;\n]{0,16}(?:接口|字段|服务)/u.test(testing.mutationText);
  if (separateTest) {
    // Only the independent diagnostic clauses belong to BD. Assertions in a
    // test specification must not create new write or validation obligations.
    text = taskClauses(testing.mutationText).filter(clause => !coverageReview.test(clause)).join("，");
    testing = testGenerationContext(text);
  }
  return { text, testing, separateTest, apiTests };
}

function classifiedPlan(request, explicitType, context, evidence) {
  let { text, testing } = request;
  let result = routeTask(text, explicitType, context, evidence.excluded, testing);
  // Keep the fault and its regression together only when the request
  // explicitly names a separate diagnostic/repair action outside the test.
  if (!explicitType && testing.requested && ["generate-tests", "fix-bug"].includes(result.task?.id)
      && /修复|修正|解决|排查|诊断|定位|\b(?:fix|diagnose|investigate)\b/iu.test(testing.mutationText)) {
    const primary = routeTask(testing.mutationText, null, context, evidence.excluded);
    if (primary.task?.id === "fix-bug" || primary.task && primary.reasons.some(reason => reason.endsWith("-investigation"))) {
      const base = primary.task;
      const tests = getTask("generate-tests");
      const combine = key => [...new Set([...base[key], ...tests[key]])];
      text = testing.mutationText;
      result = { ...primary, task: { ...base, name: base.name + "与回归测试",
        skills: combine("skills"), standards: combine("standards"), tools: combine("tools"),
        rules: combine("rules"), javaGates: combine("javaGates"),
        steps: [...base.steps, (base.steps.length + 1) + ". 用原始故障构造回归，验证修复前失败、修复后通过。保留真实测试和 J8 回执，生成用例不代表执行。"] } };
    }
  }
  return { text, result };
}

function classifyTask(userInput, explicitType, context = {}) {
  const evidence = taskIntent.analyzeTask(typeof userInput === "string" ? userInput : "");
  const request = separateTestRequest(evidence.activeText.toLowerCase().trim(), explicitType);
  const { separateTest, apiTests } = request;
  const { text, result } = classifiedPlan(request, explicitType, context, evidence);
  if (result.task?.rules.length && readbackIntent(text) && ["audit", "fix-bug", "integration-adapter"].includes(result.task.id)) {
    const { steps } = result.task;
    const readbackStep = "用 troubleshoot --readback <项目内脱敏记录.json> --run-id <id> 或 wls_be_troubleshoot({ readbackFile, runId }) 调用 contract.validateWriteReadback，离线核对提交次数、原版本、主键与各模块回读。隔离验证并发、丢响应重放和零行更新。超时先查原记录，不自动重发。";
    result.task = { ...result.task, readbackStep, readbackScope: crossModule.test(text) ? "cross-module" : "record",
      tools: [...new Set([...result.task.tools, "troubleshoot"])], evidenceChecks: [...(result.task.evidenceChecks || []), "write-readback"],
      steps: [...steps, (steps.length + 1) + ". " + readbackStep] };
  }
  if (result.task && separateTest) {
    const kind = apiTests ? "生成接口回归用例" : "核验测试覆盖";
    result.reasons = [...result.reasons, "independent-test-workflow"];
    result.task = { ...result.task, steps: [...result.task.steps,
      (result.task.steps.length + 1) + ". 请用同一 runId 交由 Test 包" + kind + "，单独核对 Test 回执。此处未运行测试，也不代表测试通过。"] };
  }
  // A bare catalogue label may suggest a file to read but cannot determine
  // the intended operation. Do not manufacture a generator or a validation.
  if (result.status === "gap" && !explicitType && text && text.length <= 64) {
    const exact = require("../files/.wl-skills-bd/capabilities.json").skills.items.filter(skill =>
      skill.triggers.some(term => term.normalize("NFKC").toLowerCase() === text));
    if (exact.length === 1) return { ...result, status: "needs-context", reasons: ["catalog-skill-needs-scope"],
      guidance: { id: exact[0].name, skills: [exact[0].name], standards: [] } };
  }
  if (result.task?.id !== "add-field" || !/注释|javadoc|职责说明/iu.test(text)) return result;
  const task = result.task;
  const rules = [...task.rules, "B12"];
  return { ...result, reasons: [...result.reasons, "field-change-with-documentation"], task: {
    ...task, rules, standards: [...task.standards, "03", "19"], javaGates: [...task.javaGates, "J2"],
    steps: task.steps.map(step => step.replace(task.rules.join(","), rules.join(",") + "，补充注释并独立运行 J2")),
  } };
}

function taskDomain(text, context, excluded, testing) {
  const targetEvidence = (context.targets || []).some((file) => /\.java$|(?:^|\/)pom\.xml$|mapper[^/]*\.xml$/i.test(file));
  const foreignTargets = (context.targets || []).length > 0 && context.targets.every((file) => /\.(?:vue|[cm]?[jt]sx?|html?|css|scss|sass|less|svelte)$/i.test(file));
  // 项目技术栈可以补足模糊请求的上下文，不能覆盖本次明确的前端或日常意图。
  const taskBackendEvidence = /后端|java(?!doc)|spring|maven|mybatis|controller|mapper|redis|nacos|kafka|rocketmq|feign|outbox|幂等|重试|重抛|投递|集成可靠性|消费者死锁|死信队列|dead[- ]letter|增量同步水位/i.test(text)
    || idempotencyReview(text);
  const contractReview = /api\.md/iu.test(text) && /核对|评审|审查|对齐|\breview\b/iu.test(text);
  const backendEvidence = taskBackendEvidence || targetEvidence || context.backendProject === true;
  const related = BACKEND_DOMAIN.test(text) || backendEvidence;
  if ((FOREIGN_DOMAIN.test(text) || foreignTargets) && !taskBackendEvidence && !(contractReview && backendEvidence)) {
    return { status: "not-applicable", task: null, candidates: [], reasons: ["outside-backend-domain"], policy: ROUTING_POLICY };
  }
  if (externalTesting(text, excluded, testing, taskBackendEvidence || targetEvidence))
    return { status: "not-applicable", task: null, candidates: [], reasons: ["external-test-workflow"], policy: ROUTING_POLICY };
  return { backendEvidence, related };
}

function externalTesting(text, excluded, testing, backendTarget) {
  // An installed Spring project may also contain UI and API test suites.
  // A regression report or a browser runner is not a Java repair request.
  const testReview = /测试断言|测试(?:脚本|代码|是否|有没有|是不是|覆盖)|(?:有没有|是否)测到|(?:接口|api)\s*(?:测试|回归)(?!用例)|测试报告|\b(?:test assertions?|tests? cover|api tests?|api suite)\b/iu.test(text);
  if (apiTestRequest(text, testing) && !hasBackendAction(testing.mutationText)
      || (testReview || coverageReview.test(text)) && !hasBackendAction(text) && !testing.requested)
    return true;
  if (!backendTarget && /历史.*失败|失败.*记录|复核.*失败/u.test(text)
      && excluded.some(item => item.kind === "prohibited" && /测试|接口回归|playwright/iu.test(item.text)))
    return true;
  if (!backendTarget && !/单测|单元测试|行为契约|新增接口|修改接口/u.test(text)
      && /playwright|浏览器测试|接口回归(?!用例)|\bapi regression\b|测试(?:的)?失败原因/iu.test(text))
    return true;
  return false;
}

function configurationOwnership(text, context, excluded, backendEvidence) {
  const configObject = /配置|部署文件|bootstrap\.ya?ml|application\.ya?ml|Dockerfile|Jenkinsfile|k8s|\.properties\b|\.env\b/iu;
  // A prohibited change may identify the object, but never supplies an action.
  const ownership = /归属|谁(?:来|在|负责)?(?:管|维护|负责)|负责人|由谁管理|归谁/u.test(text);
  if (ownership && !/(?:角色|数据|客户|资源|订单|权限)(?:的)?归属/u.test(text)) {
    const targets = (context.targets || []).filter(require("./change-readiness").configPath);
    const priorObject = excluded.some(item => item.kind === "prohibited" && /改|动|写/u.test(item.text) && configObject.test(item.text));
    if (targets.length || backendEvidence && (configObject.test(text) || priorObject)) {
      const task = { ...TASK_TYPES["config-op"], name: "只读核对配置归属", mode: "readonly",
        tools: [], evidenceChecks: ["configuration-ownership"], steps: [
          "1. 用 --target-file 或 MCP targetFile 指定配置文件相对路径，例如 src/main/resources/bootstrap.yml",
          "2. 对照 .wl-skills-bd/change-evidence.json 的登记与文件指纹，向负责人确认本次授权",
          "3. 运维管理的配置只报告问题，交由运维协调处理，不直接改动",
        ] };
      return { status: targets.length ? "matched" : "needs-context", task, ownershipTargets: targets,
        candidates: [], reasons: ["backend-config-ownership-review"], policy: ROUTING_POLICY };
    }
  }
  return null;
}

function documentationRoute(text, backendEvidence) {
  const fieldChange = taskClauses(text).some(clause =>
    /(?:新增|增加|添加|追加|加|新建|修改|变更|删除|补齐)[^，。；;\n]{0,20}?(?:字段|列(?!表)|属性)/iu.test(clause)
    && !/(?:字段|列|属性)(?:的|中文|业务|说明|补个?|添加|增加|补充|加个?|写|补上|\s)*(?:注释|javadoc|职责说明)/iu.test(clause));
  const commentsOnly = !fieldChange && /注释|javadoc|职责说明/i.test(text) && !/新增.*接口|实现.*(?:接口|功能|逻辑)|修复.*(?:bug|故障|异常)|重构|创建.*(?:服务|模块)/i.test(text);
  if (commentsOnly && !backendEvidence) return { status: "needs-context", task: null, candidates: [], reasons: ["comment-task-needs-java-target-or-backend-context"], policy: ROUTING_POLICY };
  if (backendEvidence && commentsOnly) {
    const baseline = { ...TASK_TYPES.audit, name: "后端注释基础约束", skills: [], standards: ["03", "19"], rules: ["B12"], javaGates: ["J2"],
      steps: ["1. 根据真实模块、业务边界与调用关系补充职责说明，缺少事实单独报告", "2. validate <实际文件> --rules B12 --run-id <id>；格式检查另跑 J2", "3. status --run-id <id> 核对真实覆盖与未验证的语义"], tools: ["validate"], baselineKind: "comments" };
    return { status: "baseline", task: baseline, candidates: [], reasons: ["backend-comment-baseline", "semantic-comment-review-not-proven-by-static-check"], policy: ROUTING_POLICY };
  }
  const businessRequest = taskClauses(text).some(clause => {
    const request = clause.match(/(?:抽取|提取|整理|梳理|定位)[^，。；;\n]{0,32}业务(?:文档|说明|逻辑|流程|规则)|(?:读懂|看懂)[^，。；;\n]{0,48}模块(?:在干什么|是做什么|的作用|的业务)|后端业务沉淀/u);
    return request && phraseHit(clause, request[0]);
  });
  if (businessRequest) {
    if (/(?:新增|新建|创建|增加|修改|重构|优化|修复|实现|删除)[^，。；;\n]{0,24}(?:接口|字段|代码|服务|业务逻辑|方法|模块)/u.test(text)) {
      return { status: "ambiguous", task: null, candidates: [], reasons: ["请分开确认只读业务梳理与代码修改任务"], policy: ROUTING_POLICY };
    }
    return { status: "matched", task: getTask("extract-business-doc"), candidates: [], reasons: ["explicit-business-document-intent"], policy: ROUTING_POLICY };
  }
  return null;
}

function adjustRiskScore(id, score, testing, semantic, text) {
  if (testing.requested && id === "fix-bug" && !taskClauses(testing.mutationText).some(clause => /修复|定位|解决|修正|fix/iu.test(clause) && /bug|异常|失败|空指针|问题|npe/iu.test(clause))) score = 0;
  if (semantic.workflows.has("api-design") && id === "fix-bug" && !/修复|定位|解决|修正|fix/iu.test(text)) score = 0;
  if (semantic.workflows.has("audit") && id === "fix-bug" && !/修复|解决|修正|改掉|改好|\bfix\b/iu.test(text)) score = 0;
  if (semantic.workflows.has("add-field") && id === "config-op" && !/nacos|redis|环境|部署|配置|连接|k8s/iu.test(text)) score = 0;
  // 缓存行为风险由 data-safety 负责，连接/环境问题仍交给 config-op。
  if (id === "fix-bug" && /检查|审计/.test(text) && /修复|fix/.test(text)) score += 3;
  if (id === "data-safety" && /redis|缓存/.test(text) && /ttl|锁|flush|序列化/.test(text)) score += 8;
  return score;
}

function scoreCandidates(text, testing, semantic) {
  const matches = taskIntent.phraseMatcher(text);
  const mutationMatches = testing.mutationText === text ? matches : taskIntent.phraseMatcher(testing.mutationText);
  return TASK_IDS.map((id) => {
    const task = TASK_TYPES[id];
    const scoringText = CONTRACT_MUTATIONS.has(id) ? testing.mutationText : text;
    const match = scoringText === text ? matches : mutationMatches;
    const hits = task.triggers.filter(match);
    let score = hits.reduce((n, t) => n + (t.length >= 3 ? 3 : 2), 0);
    const matrix = KEYWORD_MATRIX[id];
    if (matrix) {
      const verbHit = matrix.verbs.some(match);
      const nounHit = matrix.nouns.some(match);
      score += verbHit && nounHit ? 4 : verbHit || nounHit ? 1 : 0;
    }
    if (id === "generate-tests" && testing.requested) {
      score = Math.max(score, ROUTING_POLICY.minimumScore);
      hits.push(...testing.matchedClauses);
    }
    if (id === "add-api" && !/接口|方法|\bapi\b|controller|查询|导出|保存/iu.test(scoringText)) score = 0;
    const owned = semantic.workflows.has(id) || id === "audit" && semantic.workflows.has("api-design") || id === "new-service" && semantic.workflows.has("scoped-generation");
    if (owned) { score = Math.max(score, 8); hits.push("bounded-workflow-object-and-action"); }
    score = adjustRiskScore(id, score, testing, semantic, text);
    return { id, name: task.name, score, hits };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

function chooseCandidate(text, testing, { backendEvidence, related }) {
  // “编写接口测试用例”的对象是测试，不能因“写 + 接口”变成新增业务接口。
  // 独立的“新增接口并补充测试”保留两个工作流，交给调用方明确组合或分别路由。
  const semantic = semanticWorkflows(testing.requested ? testing.mutationText : text);
  const candidates = scoreCandidates(text, testing, semantic);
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
  if (backendEvidence && /开发|修改|改动|实现|代码/.test(text) && !/未知|不支持/.test(text)) return { status: "baseline", task: getTask("audit"), candidates, reasons: ["backend-baseline-rules-only", "specific-skill-unresolved"], policy: ROUTING_POLICY };
  return { status: related ? "gap" : "needs-context", task: null, candidates, reasons: [related ? "related-task-without-covered-route" : "insufficient-task-context"], policy: ROUTING_POLICY };
}

function routeTask(text, explicitType, context, excluded, testing = testGenerationContext(text)) {
  if (explicitType) {
    const task = getTask(explicitType);
    return { status: task ? "matched" : "gap", task, candidates: [], reasons: [task ? "explicit-task-type" : "unknown-task-type"], policy: ROUTING_POLICY };
  }
  const domain = taskDomain(text, context, excluded, testing);
  if (domain.status) return domain;
  const { backendEvidence } = domain;
  const specific = configurationOwnership(text, context, excluded, backendEvidence)
    || documentationRoute(text, backendEvidence);
  if (specific) return specific;
  const diagnosis = (backendEvidence || missingColumnIncident(text)) && diagnose(text, excluded);
  if (diagnosis) return { status: diagnosis.missing ? "needs-context" : "matched",
    ...(diagnosis.missing ? { missing: diagnosis.missing } : {}),
    task: diagnosis.task, candidates: [], reasons: [diagnosis.reason], policy: ROUTING_POLICY };
  return (backendEvidence && explicitBackendWorkflow(text, testing)) || chooseCandidate(text, testing, domain);
}

function explicitBackendWorkflow(text, testing) {
  if (/避免全仓扫描|集成工具审计/u.test(text) && !/新增|修复|生成代码/u.test(text))
    return { status: "matched", task: getTask("project-context"), candidates: [], reasons: ["project-context-boundary"], policy: ROUTING_POLICY };
  if (/按审计报告改代码/u.test(text))
    return { status: "matched", task: getTask("fix-bug"), candidates: [], reasons: ["fix-from-audit"], policy: ROUTING_POLICY };
  if (!testing.requested && /outbox|集成|抛送|投递|\bmq\b|\bhttp\b/i.test(text) && /审查|审计|核对|梳理|可靠性|幂等|重试|重抛|边界|质量门/i.test(text)) {
    return { status: "matched", task: getTask("integration-adapter"), candidates: [], reasons: ["backend-integration-review-intent"], policy: ROUTING_POLICY };
  }
  return null;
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

// An existing project policy is a review input, never a machine exemption.
// Collect only direct sibling references, without interpreting Markdown as code.
const PROJECT_POLICY = ".github/standards/project-backend-overrides.md";
function projectStandards(root) {
  if (!root || !fs.existsSync(path.join(root, PROJECT_POLICY))) return [];
  const read = relative => {
    const asset = { id: path.basename(relative, ".md"), resourceId: relative, source: "project-policy" };
    try {
      const file = require("./manifest").resolveWithin(root, relative);
      const stat = fs.lstatSync(file);
      if (stat.isFile() && stat.size > 0 && stat.size <= 256 * 1024)
        return { ...asset, file, state: "present", sha256: hashFile(file) };
    } catch { /* Missing or out-of-project references cannot provide evidence. */ }
    return { ...asset, file: null, state: "missing", reason: "project-policy-unavailable" };
  };
  const entry = read(PROJECT_POLICY);
  if (!entry.file) return [entry];
  const references = new Set();
  for (const match of fs.readFileSync(entry.file, "utf8").matchAll(/(?<![\w./\\-])(?:\.\/)?([a-z0-9][\w-]{0,96}-overrides?\.md)(?![\w./\\-])/giu)) {
    const relative = ".github/standards/" + match[1];
    if (relative !== PROJECT_POLICY) references.add(relative);
  }
  return [entry, ...Array.from(references, read)];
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
  const policies = projectStandards(root);
  standards.unshift(...policies);
  const source = policies.length || [...standards, ...skills].some((item) => item.source === "project-override") ? "project-and-package" : "package";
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
  const pipeline = task.pipeline || buildTaskPipeline(task);
  const taskId = task.taskId || task.id;
  const lines = [
    `🎯 任务类型：${task.taskName || task.name}（${taskId}）`,
    `模式：${task.mode}${task.requiresContract ? "（需要 wl-contract.json）" : ""}`,
    "",
    "📋 涉及 Skill：",
    ...task.skills.map((s) => `  - ${s}`),
    "",
    "📖 必读 Standards：",
    `  ${task.standards.join(", ")}`,
    "",
    `🔍 必跑规则子集（${task.rules.length} 条）：`,
    `  ${task.rules.join(", ") || (taskId === "config-op" && task.mode === "readonly" ? "（仅核对归属证据，仍需负责人确认）" : taskId === "config-op" ? "（配置类，由 config doctor 兜底）" : "（无静态 B 规则，按所选工具验证）")}`,
    "",
    `🏗 Java 质量门：${task.javaGates.join(", ") || "（无额外 Maven 门）"}`,
    "",
    "⚙️ 计划步骤（尚未执行）：",
    ...task.steps,
    "",
    "🛠 可用工具：",
    `  ${task.tools.join(", ") || "只读核对，不启动其他工具"}`,
    "",
    "🧭 计划节点（尚未执行）：",
    `  ${pipeline.nodes.map((node) => node.id).join(" → ")}`,
    `  pipelineHash: ${pipeline.pipelineHash}`,
    "",
    "🔐 文件快照（可定位和哈希；模型是否读取尚未验证）：",
    task.preflight ? `  preflightHash: ${task.preflight.preflightHash}` : "  保留同一任务原文，使用 --json 或 MCP wls_be_task 获取文件哈希清单",
  ];
  const policies = task.preflight?.standards?.filter(item => item.source === "project-policy");
  if (task.decision?.status === "matched" && task.decision.suggestedTools?.length)
    lines.splice(2, 0, "可用 MCP（待执行） " + task.decision.suggestedTools.join("、"));
  if (policies?.length) lines.splice(2, 0, "按模块核对项目规范（冲突时先报告，不能自动套用或豁免）：" + policies.map(item => item.resourceId).join("、"));
  if (options.targetFile) lines.splice(2, 0, `目标：${options.targetFile}`);
  return lines.join("\n");
}

module.exports = {
  PROJECT_POLICY,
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
