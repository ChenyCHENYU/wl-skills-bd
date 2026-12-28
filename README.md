<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ChenyCHENYU/wl-skills-bd/main/assets/wl-bd-logo-dark.svg">
    <img alt="WL · World Leading · skills-bd" src="https://raw.githubusercontent.com/ChenyCHENYU/wl-skills-bd/main/assets/wl-bd-logo.svg" width="100%">
  </picture>
</p>

<p align="center"><strong>把 Java 后端的工程规范、业务契约、代码生成和质量检查接成一条可验证的交付流程。</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@agile-team/wl-skills-bd"><img src="https://img.shields.io/npm/v/@agile-team/wl-skills-bd?color=886331" alt="npm" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node-%E2%89%A522-526A81.svg" alt="Node" /></a>
  <a href="https://github.com/ChenyCHENYU/wl-skills-bd/blob/main/files/.github/java-quality/README.md"><img src="https://img.shields.io/badge/Java-8-886331.svg" alt="Java" /></a>
</p>

## 解决什么问题

| 场景 | 提供的能力 | 你能看到的结果 |
| --- | --- | --- |
| 开发靠口头约定 | 后端规范、任务路由、项目 Profile | 当前任务要读什么、检查什么、还缺什么 |
| 接口、数据库与实现不一致 | 契约校验、代码生成、字段影响和前后端对账 | 差异定位、生成计划、待确认的业务疑点 |
| 问题等到构建或上线才出现 | B 规则、Git 变更审查、Java 质量门模板 | 文件、行号、严重度、修复建议及真实检查范围 |
| 修复依赖 AI 反复改代码 | 确定性修复、计划确认、备份、回滚与复扫 | 可审阅的前后差异，失败可恢复 |

适用于**已接入的 Java 8 / Spring Boot 2 后端工程**。当前已验证的生成 Profile 是 `jh4j3-openapi3`：jh4j-cloud 3.1、MyBatis-Plus、OpenAPI 3。其他技术栈需先核对兼容矩阵，不根据项目名称套用。

关键集成可在 `quality-gate.json` 用 `requiredIntegrationBindings` 固定交付范围：缺绑定、治理声明、实际调用或当前测试证据时阻断。既有公共接口直接复用优先，必经链路不能默认关闭后静默成功；确需 outbox 时另验证驱动、停机恢复和未知结果。参见[集成治理示例](files/.wl-skills-bd/integration-governance.example.json)和[失败场景与证据指南](files/.github/guides/integration-failure-contracts.md)。旧项目未采用时保持兼容，不能据此声称关键链路已验证。

**确认技能是否生效：**

- GPT、GLM 等模型由 Codex、Claude Code 或具体 VS Code 插件读取项目入口；模型名称本身不代表已加载技能。
- 先在实际项目根运行 `npx --no-install wl-skills-bd doctor-host --host codex --json`，按实际宿主调整 `--host`；这是入口诊断，不能代替一次真实调用。
- 支持原生技能时可说：`$wl-skills-bd 请在 <项目绝对路径> 中 <完整任务>`；不支持该语法时，让 Agent 先读取 `.agents/skills/wl-skills-bd/SKILL.md`。
- 首条进度应展示真实 `notice.summary`（旧版 `notice`），交付用 `npx --no-install wl-skills-bd status --run-id <runId> --json` 核对执行与待检查项；自动选择取决于宿主，不能据安装承诺每次隐式任务都会触发。

`doctor-host` 的 `discoveryCoverage` 会并列展示当前项目五包的安装版本、原生入口候选、需复核项与缺失入口。候选表示元数据可解析；本地修改、执行器版本、宿主加载和真实执行分别核验，未接入的兄弟包不会自动安装。

Codex、[Gemini CLI](https://geminicli.com/docs/cli/skills/)、ZCode、Copilot 和 Cursor 可共用 `.agents/skills` 的本包入口，换模型无需增加文件。Claude Code 按需启用原生入口。用 `wl-skills-bd doctor-host --host gemini --json` 检查静态配置，在已审阅并信任的工程内再用 `/skills list` 核对实际发现。

本包 MCP 服务会先显示简短中文调用回执，保留实际 `runId`、工具名与执行、验证状态。部分验证会说明未完成原因。机器调用方优先读取 `structuredContent`，兼容 JSON 保留在后续文本块。工具返回、计划建立、检查通过分别展示，缺少关联检查记录时会明确说明。

为兼容会过滤顶层组合 Schema 的宿主，`tools/list` 与 `protocol describe` 使用同一输入投影，并在 `_meta["wl/schemaProjection"]` 标明非等价、条件仍由服务端验证。首次调用必填字段、模式依赖与续页条件继续按完整契约严格校验；正式写入仍需原预览 `planHash` 和明确确认。

ZCode 用户请使用 `--host zcode`，打开实际项目，在 Settings → Skills 刷新并核对启用；仍未出现时用新会话验证。ZCode 不会递归发现所有子项目，也不会合并子项目 AGENTS；不要为显示五包而复制同名入口。每包说明应把具体用途放在前 250 字符，超 1024 字符会被丢弃。显式选择和自然语言自动选择共用技能清单，自动选择还受元数据预算、当前 Agent 的工具开关与任务匹配影响。[官方技能说明](https://zcode.z.ai/en/docs/skill)

## 后端怎么安装

**Node.js 22+ 运行安装器、扫描器和 MCP，Java 8 / Maven 编译和验证业务代码。** 本包作为开发工具使用，不写入 POM。

以下操作都在**实际后端仓库根目录**执行，聚合工作区不作为业务项目安装。

### 1. 预览接入计划

先在项目本地安装一次依赖。已有本地依赖时只需运行第二行。

```bash
npm install -D @agile-team/wl-skills-bd
npx --no-install wl-skills-bd init --json
```

`init` 默认预览所选客户端的技能入口、MCP 配置和安装清单，不写文件。规范、模板和示例留在包内。复制返回的 `planHash` 用于下一步。纯 Java 仓库只需一次性命令时，可直接用 `npx @agile-team/wl-skills-bd` 运行检查，无需创建前端项目。

### 2. 确认并安装

```bash
npx --no-install wl-skills-bd init --plan-hash <planHash> --confirm
npx --no-install wl-skills-bd check --json
```

确认时保留预览使用的相同参数。`check` 核对受管文件。MCP 默认使用本地依赖，确认结果中的 `configured` 表示已核对服务配置，重载客户端后请查看工具列表。`runtime-missing` 表示项目缺少可用的本地执行器，需先补齐依赖。

### 宿主与资源配置

优先使用项目 `package.json` 的 `wlSkills`；纯 Java 仓库可只创建 `.wl-skills/config.json`，不需要新增 package.json：

```json
{ "schemaVersion": 1, "integration": "compact", "hosts": ["codex", "zcode", "gemini"] }
```

命令行 `--hosts codex,zcode,kilo` 优先于配置；`--editor` 是兼容别名。未配置时默认 Codex 通用入口，不通过现有 `.cursor` 等目录猜测实际宿主。多个宿主共用发现根时仅生成一份 gateway；Claude/Cline/Kiro 按选定宿主生成必要入口。`--hosts all` 必须显式选择，旧 Windsurf 名称兼容为 Devin 通用入口，不再新增 `.windsurfrules`。

**MCP 默认开启。** 新增客户端也会随 `hosts` 一起接入。缺少自动配置协议的客户端会提示手动接入。信任和审批仍由客户端管理。

- 仅给 Gemini CLI 配置 MCP 时，在上方配置中添加 `"mcpHosts": ["gemini"]`。空数组表示不配置服务。Gemini CLI 使用 `.gemini/settings.json`，无需额外的 `GEMINI.md` 或 `.gemini/skills`。
- 显式设置 `"mcp": false` 或使用 `--no-mcp` 会保留关闭偏好。恢复旧项目时先运行 `wl-skills-bd update --mcp --json`，再运行 `wl-skills-bd update --mcp --plan-hash <planHash> --confirm`。若已指定 `mcpHosts`，恢复后仍遵循该范围。

MCP 归属集中在清单 `managedMcp`，不再与普通文件重复登记。切换宿主、关闭 MCP 和 `clean` 仅移除本包经哈希核验的节点；用户同名服务、配置注释和修改内容保留，`--force` 也不重新认领。原生配置、项目配置和清单沿用同一个预览 `planHash`、写前重算与事务回滚；配置存在只证明静态接线，连接与工具发现仍需在宿主中实际验证。

`--integration expanded` 可显式导出完整包资源；默认 compact 按 task 返回的实际物理路径读取本版本 npm 资源，项目原路径覆盖项优先，回执记录包版本和内容哈希。保持内部相对目录后，技能间引用仍从同一包解析。

从旧版本 `update --integration compact` 会提供新增、保留、移除及冲突预览，只移除 manifest 拥有且未修改的副本，用户修改与其他包贡献继续保留。旧 manifest 和运行记录向后读取；新的安装清单、运行记录、代码生成清单、备份、缓存和 DDL 台账统一写入 `.wl-skills/state/bd/`。项目 profile、契约、实际配置、凭据和业务文档保持原位，未擅自搬迁或删除。共享 `.wl-skills/state/.gitignore` 仅忽略各包的 runs、cache、backups；manifest 可提交，保留团队已有忽略行，clean 不删除该共享文件。

POM 直接引用的 `.github/java-quality` 配置继续保留，支持 Maven 子模块；动态质量目录引用采取保守保留。安装器不自动迁移 POM；新项目质量门应按包内 Maven 模板显式接入并运行 `mvn verify -Pwl-quality`。

### 3. 看第一份结果

```bash
npx @agile-team/wl-skills-bd doctor --json
npx @agile-team/wl-skills-bd validate . --json
```

`doctor` 暴露 JDK、质量门、配置与契约缺项；`validate` 执行后端规则，返回问题位置、建议和覆盖情况。出现 `partial` 时先补齐缺项，不能把未检查范围算作通过。

## 一个场景：提交前发现 SQL 问题

以订单模块为例，Mapper 中出现 `SELECT *`，字段增加后容易产生多余传输和映射风险。

| 步骤 | 工具做什么 | 验收点 |
| --- | --- | --- |
| 识别任务 | `task` 确认目标、规范和规则，返回 `runId` | 编辑前能看到实际 `notice` 和待检查项 |
| 定位问题 | `validate` 的 B3 定位 SQL 行 | 报告指出文件、行号及修复建议 |
| 预览修复 | `fix plan <Mapper路径> --rules B3 --json` | 有安全、显式且别名匹配的 `BaseColumns` 才提供确定性替换 |
| 确认执行 | 同目标 `fix apply` 携带 `--plan-hash <hash> --confirm` | 脚本写入、备份并复扫；不满足前置条件则留人工处理 |
| 复验交付 | 同 `runId` 再 `validate` 并查询 `status` | 问题前后可对比，范围明确；继续完成 Maven 与业务验收 |

```bash
# 路径替换为项目实际文件；runId 使用 task 返回值
npx @agile-team/wl-skills-bd task --input "修复订单 Mapper SQL 问题并复查" --target-file src/main/resources/mapper/OrderMapper.xml --json
npx @agile-team/wl-skills-bd validate src/main/resources/mapper/OrderMapper.xml --rules B3 --run-id <runId> --json
npx --no-install wl-skills-bd status --run-id <runId> --json
```

从项目内运行 `task`、`route` 或 `explain` 时，也可以直接用 `--target` 指定已有文件。Maven 反应堆内的文件沿已确认的聚合与父 POM 关系判定，独立子工程按自身接入状态处理。

脚本负责可证明安全的机械修改，AI 解释差异与业务语义；权限、租户、SQL 语义和业务算法仍需审阅。单条规则通过只证明这次检查范围，未执行的规则、Java 构建和运行验证会保留未验证状态。

新建接口、加字段或增加业务命令走另一条同样明确的链：**更新契约 → 校验 → 预览生成 → 确认写入 → 前后端对账 → 编译测试 → 运行验收**。详见 [代码生成流程](files/.github/guides/codegen-workflow.md) 与 [业务交付闭环](files/.github/guides/business-closure-playbook.md)。

列表翻页异常或响应字段不符时，用 [分页请求与响应核对](docs/public-api.md#分页请求与响应核对) 比较同一笔请求与返回值。可直接使用项目的 Robot 分页契约或 BD 生成的公司协作契约，回执只保留差异位置与建议。提交后出现旧数据、重复保存或关联模块不同步时，用[提交与跨模块回读](docs/public-api.md#提交与跨模块回读)核对写入次数、主键、时序及字段映射。已有脱敏样本时运行 `npx --no-install wl-skills-bd troubleshoot --readback evidence/save.json --run-id <id> --json`。MCP 传 `wls_be_troubleshoot({readbackFile:"evidence/save.json", runId})`。回执只说明样本核对结果，真实联调单独验收。

故障诊断与修复时，可用 `npx --no-install wl-skills-bd troubleshoot --file logs/app.log --target <项目根> --run-id <id> --json` 检查指定的本地日志。MCP 用 `wls_be_troubleshoot({logFile:"logs/app.log", runId})` 关联到当前任务。工具完成巡检时，严重信号仍标为验证失败。只读取最近至多 1MiB，返回异常分类、行号及证据哈希，不返回日志正文、不创建监控任务。未命中、读取截断或日志缺失均不能证明系统健康；根据真实根因修复后还需复验日志和业务状态。

B33 检查按时间分批读取时可能出现的重复和漏读，包括对字符串时间做转换的查询。即使已有 `ORDER BY 时间, ID`，也要核对下一批的过滤条件是否使用了同一组键。用同一秒超过一页、下一秒 ID 更小、半途重启的样本复验。按业务确认时间精度、唯一性和迟到数据处理，工具不会自动重置水位或重放消息。

### 直接描述故障

| 用户原话 | 先核对什么 | 怎样确认修复 |
| --- | --- | --- |
| 消费者死锁，重试后还是积压，查一下 | 消费锁、重试上限、单条失败是否阻塞后续 | 用隔离样本复现失败、恢复、重复投递，核对业务数据和确认状态 |
| 更新了零行，为什么还返回成功 | B18 核对 Mapper 返回值和调用方 | 应命中时验证失败分支。允许幂等跳过时，回读确认最终状态 |
| 排查 Mapper 参数绑定失败 | B26 核对双花括号、列映射、动态 SQL 括号 | 渲染全量与稀疏参数，核对字段绑定和实际 SQL |
| 排查增量同步水位不推进、分页漏行 | B33 核对批次边界和排序键 | 在同一时间点放入超过一页的数据，验证中断续跑无重漏 |

在已接入项目中，MCP 用 `wls_be_task({ mode: "route", input: "<原话>" })` 只读判定。实际任务用 `mode: "task"` 记录。核对 `selectedSkills`、`requiredChecks` 和可选的 `suggestedTools`。执行后用同一 `runId` 查询 `mode: "status"`。收到建议不代表调用成功。

若项目有 `.github/standards/project-backend-overrides.md`，预检会列出它及同目录直接引用的 `*-override.md`。按文件中明确的模块范围采用项目口径。文档本身不能取消扫描规则，发现冲突先报告，禁止根据模板擅改租户、软删除、单位和默认值。

## 项目与流水线怎么配合

| 层面 | 接入方式 | 成功标志 |
| --- | --- | --- |
| 开发与 AI | `init` 安装入口；任务开始判定，结束复扫并读 `status` | 有真实工具记录和检查文件，缺项明确显示 |
| Git 变更审查 | `review run --base <基线分支> --json`；按项目配置接入钩子或 Gate | 区分新增问题、历史基线和有效豁免 |
| Java 静态分析 | 审查后将包内 Maven Profile 接入父 POM，使用 `wl-quality-audit` | 各适用模块产出真实 Checkstyle / PMD / SpotBugs 报告 |
| 单元与架构测试 | 独立使用 `wl-quality-unit`；已批准严格规范可使用 `wl-quality` | 编译、必测用例和覆盖率有独立结果 |
| 统一门禁与通知 | 按需由 Gate 调用本包并汇总原生报告 | 钩子、CI、报告与群通知按接线实际触发 |

BD 提供后端规则与执行器；**Gate 负责跨包编排和质量闭环**。两者都可独立使用。Java Profile 需先审查 POM 差异、模块范围和测试集合，再在隔离 Runner 验收；不要把静态报告成功当作构建、测试和业务已通过。接入命令见 [Java 质量门](files/.github/java-quality/README.md)。

外部集成可声明步骤前提、调用顺序、未知结果、载荷容量及失败场景。严格策略核对真实 JUnit 与当前输入指纹；可选交付检查识别缺失 profile、跳过门禁和漏交文件。旧策略保留静态匹配语义，未配置项如实显示。配置与测试模板见 [集成失败场景与交付证据](files/.github/guides/integration-failure-contracts.md)。

安装入口不等于所有宿主已自动执行。首次接入用一条可定位问题验证“触发 → 报告 → 修复 → 复扫”；日常执行交给已配置的 AI 宿主、钩子和流水线。

### 项目差异与结果核对

项目自有预设同时声明 `status: "audit-only"` 和 `codegenEnabled: false` 时，可在静态审计中使用小写软删除列名。检查采用规范化的列名匹配，保留原文件、取值与冲突检查。此类预设只提供审计，`doctor` 区分审计可用和生成能力，未验证完整交付时不会报告通过。框架权限、响应结构和实际构建以项目契约和独立测试为准。

**外部项目接入**。非 JH4J 的仅审计预设可用 `wl-skills-bd route "新增接口" --json` 检查 `decision.audit`。任务沿用项目实现方式和原始 B 规则，契约不能改选公司预设开启代码生成。`doctor` 对照项目 POM 与工程内直接引用且坐标一致的父 POM。静态版本声明无法替代实际构建，未知版本保留待核验。

**Robot_Cloud 验收**。识别 `robot-boot数字-audit` 预设、已声明的 `check:bd` 和现有策略文件后，核对 `contracts/system` 中的成功码和分页字段。先核对项目脚本，再将 `WL_TASK_RUN_ID` 设为当前任务编号，运行 `bun run check:bd`。Java 变更按项目要求执行 `scripts/verify.sh`。用同编号查询 `wl-skills-bd status`，查看原始 B1、项目权限策略、接口契约和构建报告。若提示 HTTP 契约测试待核验，可按 `contractIssue` 定位契约，检查本次测试是否加载了当前版本。BD 不会自行启动项目脚本。详见[项目证据说明](docs/public-api.md#原生项目证据)。

若 `RBD_INPUT_SCOPE` 失败，先查输入清单增量。旧版 `scripts/tooling/robot_policy.mjs` 的 `inputInventory` 可能把检查自己生成的回执当作源码。项目维护者可在原排除列表中追加精确路径 `.wl-skills/state/bd/runs`，保留项目配置、规则与基线，然后重新判定及复验。不要排除整个 `.wl-skills` 或忽略其他输入变化。

- **改软删除列或取值**。在 `.wl-skills-bd/profile.local.json` 配置一次，如 `{"schemaVersion":1,"profileId":"jh4j3-openapi3","softDelete":{"column":"REMOVED_FLAG","activeValue":0,"deletedValue":4}}`。沿用实际 profileId，Java 字段仍为 `deleteFlag`。旧 `rules.local.json` 的成对取值继续生效，遇到显式 profile 值冲突会报告配置错误。
- **看模块采用的规则**。模块继承项目阈值，只能收紧。旧模块可单独覆盖软删除值，项目显式锁定时除外。查看扫描 JSON 的 `execution.policy`，多模块看 `modules[].execution.policy`。`doctor` 提示本地环境值冲突及文件位置，Nacos 等远程配置须在对应环境核对。
- **整理已有后端的业务文档**。用 `wl-skills-bd task "提取 order 模块业务文档" --run-id order-doc` 确认模块，再执行 `wl-skills-bd context plan --module order --run-id order-doc`。查看 Java 声明、Mapper 语句和行号。缺少快照时按提示先预览刷新计划。详见[业务来源定位与复核](files/.github/skills/core/business-doc-extract-be/USAGE.md)。

## 按需深入

| 需要 | 入口 |
| --- | --- |
| 全部任务、规则与日常操作 | [使用指南](files/.github/guides/usage.md) · [任务目录](files/.github/standards/26-task-driven.md) · [规范清单](files/.github/standards/index.md) |
| 契约、数据库与前后端联调 | [生成流程](files/.github/guides/codegen-workflow.md) · [协作契约](files/.github/guides/frontend-backend-contract.md) |
| Java 工具与 Maven 配置 | [Java 质量门](files/.github/java-quality/README.md) · [Maven 模板](files/.github/java-quality/maven-snippets/README.md) |
| AI / MCP、协议与维护 | [MCP 工作流](files/.github/guides/mcp-workflow.md) · [公开 API](docs/public-api.md) · [维护契约](docs/maintenance-contract.md) |
| 接入边界、范围配置与版本更新 | [项目范围](docs/project-scope.md) · `wl-skills-bd update / diff / doctor-host` |

## WL 系列

**WL · World Leading**。各包按职责独立接入，已接且适用的包可共享任务 `runId`。

| 包 | 职责 |
| --- | --- |
| [skills-gate](https://github.com/ChenyCHENYU/wl-skills-gate) | 项目接入、钩子与 CI 门禁、报告闭环 |
| [skills-kit](https://github.com/ChenyCHENYU/wl-skills-kit) | PC 前端工程与代码规范 |
| [skills-ui](https://github.com/ChenyCHENYU/wl-skills-ui) | UI 一致性、扫描与确定性修复 |
| **skills-bd** | Java 后端契约、生成与质量检查 |
| [skills-test](https://github.com/ChenyCHENYU/wl-skills-test) | 测试规划、执行与验收证据 |
| [skills-design](https://github.com/ChenyCHENYU/wl-skills-design) | 需求、设计与交付文档 |

### 事故复发的变更交付检查

B34定位真实Spring组件的多构造器装配风险。`validate`与`review run`还自动检查本次Bean、公共JAR、DDL与配置变更的本地交付证据；未验证不得冒充就绪。见[可执行检查与证据格式](files/.github/guides/change-readiness.md)。真实Spring上下文验收、私服依赖可获取性、逐环境DDL快照分别取证；配置归属未知时apply零写入。升级项目执行器并让CI实际执行检查、使用失败退出码阻断，不能只阅读新版文档。
