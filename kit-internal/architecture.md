# wl-skills-bd Architecture Decision Record

> 状态：accepted · 最近增补：0.30.1 · 日期：2026-10-01

## 目标

把后端 AI 工作流从“规范提示词集合”升级为可安装、可验证、可回放的工程闭环，同时保持三条安全边界：不猜业务事实、不盲目覆盖本地修改、不自动执行高风险外部变更。

## 分层

```text
已评审需求 / 可选 design-model 或前端契约 / 数据库约束
                    │
                    ▼
L0 机器事实  JSON Schema + shared delivery profile + rule/module catalog + project policies
                    │
                    ▼
L1 上下文治理  多模块根发现 / 当前模块增量扫描 / 一跳快照 / 源码 API / 关系与预算选择 / 全局身份去重
                    │
                    ▼
L2 确定性核心  install / contract / codegen / impact / review / adapter / policy / supply-chain / pipeline
                    │
          ┌─────────┴─────────┐
          ▼                   ▼
L3 CLI 适配              L3 MCP 适配
          │                   │
          └─────────┬─────────┘
                    ▼
L4 工程产物  Java/XML/DDL/tests/contracts/catalog/docs + standards/skills/quality config
                    │
                    ▼
L5 验证  B1~B34 + J1~J8 + changed-lines + platform evidence + supply chain + package self-check
                    │
                    ▼
L6 人工卡口  DDL/数据、权限发布、环境部署、破坏性 API、业务重构
```

CLI 与 MCP 只能适配同一个 `lib/` 核心，禁止复制业务逻辑形成行为漂移。Markdown 解释机器事实，不能反向覆盖 Schema/Profile/catalog。

## 模块职责

| 模块 | 职责 | 不负责 |
|---|---|---|
| `files/.wl-skills-bd/` | contract/collaboration/rules Schema，Profile，兼容矩阵，规则目录 | 业务工程源码 |
| `lib/installer.js` | manifest、增量更新、漂移、清理、备份 | 猜测文件归属 |
| `lib/contract.js` / `lib/profile-policy.js` | JSON Schema、跨字段语义校验及 ID/审计列单一策略 | 自然语言需求解析 |
| `lib/contract-compat.js` | crud/schema-mirror/integration-projection 分类、只读描述符和存量迁移事务 | 把镜像/投影伪装成 codegen 契约或猜未知所有权 |
| `lib/contract-seed.js` | 从 DB Spec 抽取可证明的契约种子并显式列出未决项 | 猜测 API、权限、写策略或业务语义 |
| `lib/codegen.js` | 17+N 产物、planHash、业务保护区、Flyway 不可变、冲突、事务回滚与完成度证据 | 执行 DDL |
| `lib/collaboration.js` | manifest 渲染，前端/OpenAPI/权限差异 | 修改前端或权限平台 |
| `lib/be-rule-plan.js` / `scan-context.js` / `be-rules.js` | B1~B34 前置执行计划、最小文件发现、共享内容缓存、端点与问题证据 | 先跑全量再过滤或自动修复 |
| `lib/source-index.js` | 契约/迁移显式根的统一事实索引、内存/持久化缓存与指纹失效 | 扫描整个项目、信任损坏缓存或猜测业务表 |
| `lib/db-snapshot.js` / `lib/db-drift.js` | 快照双向漂移、缺表/缺列、精确列审批回执、事务化幂等账本 | 连接数据库或执行 DDL |
| `lib/safe-fix.js` | B3/B5 条件安全修复、备份、恢复、复扫 | 业务语义重构 |
| `lib/quality-gate.js` / `lib/review.js` | Git 变更、历史基线、有期限豁免、规则覆盖、项目检查与 JaCoCo 全量/变更行覆盖率的统一决策 | 用 partial 冒充 full，或把未配置能力算作通过/失败 |
| `lib/integration-adapter.js` | 读取项目声明的平台依赖/API/配置/测试/运行证据，计算适配成熟度；只从项目 recipe 新建实现文件 | 内置 MQ SDK、覆盖平台封装、连接 Broker 或宣称生成文件已经可运行 |
| `lib/policy-assertions.js` / `lib/supply-chain.js` | 显式激活项目边界断言与依赖/BOM/仓库策略；提供受证据约束的精确修复 | 根据关键词猜项目规范、隐式新增阻断或自动升级依赖 |
| `lib/repair.js` | 把发现项确定性分为安全自动修复、补丁建议、平台模板和业务人工修复 | 把建议升级为写权限或自动修改业务语义 |
| `lib/doctor.js` | 工具链/Profile/门禁/租户证据 | 安装 Maven 或修改 POM |
| `lib/config-*.js` / `lib/env-matrix.js` | 配置骨架、矩阵、迁移计划、Secret/Bean 覆盖/Actuator/错误详情体检、脱敏修复与 TCP 探测 | 写 Nacos/数据库/K8s 或自动部署 |
| `lib/write-guard.js` / `lib/file-transaction.js` | 多环境 fail-closed 护栏及通用 planHash/确认/原子写/回滚事务 | 绕过人工授权或写外部平台 |
| `lib/permission-export.js` | 权限导出计划/回滚 | 发布权限到平台 |
| `lib/task-router.js` | 只读识别任务并选择 Skill、Standards、规则子集与统一安全写链 | 直接修改源码或绕过 codegen/safe-fix/config |
| `lib/pipeline.js` | DAG 校验、pipelineHash、节点状态、只读重试/超时与写节点确认 | 自动扩大写权限或重试有副作用操作 |
| `lib/workspace.js` / `lib/catalog-config.js` / `lib/project-catalog.js` / `lib/context-planner.js` | 模块根发现、契约候选过滤、源码 API 观测、当前模块目录、全局去重、一跳快照和文件/字节/token 预算 | 隐式全仓扫描、合成镜像 CRUD 或读取关联模块源码目录 |
| `lib/impact-analysis.js` | 指定模块字段的存储/Java 边界、所有权、迁移链与精确引用证据 | 数据库写入、业务语义猜测或隐式全仓扫描 |
| `lib/integration-contract.js` | 逻辑 ID 与投递闭环校验、稳定 ID/PayloadHash 重复实现审计 | 自动选择业务算法或改写业务工具 |
| `lib/commit-policy.js` | type/scope/subject 与 Git range 校验、Hook 接入诊断 | 分支策略、自动提交或仓库保护配置 |
| `files/.github/java-quality/` | J1~J8 Maven 质量能力 | 替代业务测试/人工评审 |
| `mcp/` | 严格入参 Schema、根目录边界、统一结果预算/游标和 stdio 协议 | 第二套执行器或无限制注入上下文 |

## 关键决策

### 契约先于代码

`wl-contract.json` 是资源级生成事实。契约缺外部路径、权限、数据库、迁移恢复或字段语义时阻断，不能用模板默认值掩盖未知事实。Profile 固定框架约定；资源契约只描述业务差异。

严格生成契约固定为 crud。schema-mirror 与 integration-projection 由兼容层只读建模，可进入 Catalog、影响分析与迁移收敛，但不进入 codegen。存量迁移复用文件事务链，任何未决业务事实保持显式 unresolved。

### 当前模块先于全仓

日常开发只扫描目标模块的契约和源码根，项目级视图复用快照。上下游最多一跳，只有契约关系或任务关键词命中的关联契约进入 Context Plan；快照缺失不回退全仓扫描。codegen 绑定当前模块和关联切片哈希，避免无关模块刷新造成计划漂移。

### 直接 Service

当前 Profile 使用 Controller → 直接 Service → Mapper，不生成无业务价值的 `IService + ServiceImpl` 双层。Controller→Mapper 由 ArchUnit J1 阻断。

### 显式租户与乐观锁

请求不得提供 companyId；Service 从 `AuthUtil.getLoginCompanyId()` 取租户；SQL 显式带 `COMPANY_ID`。UpdateDTO 强制 id/revision，详情 VO 返回 revision，写 SQL 同时比较 revision 并递增。

### 高风险变更留人工卡口

DDL 仅生成正向 migration 和人工处置说明。权限发布、环境部署、数据库执行、破坏性 API 与领域重构不在自动 apply 授权内。

### 条件安全修复

内置安全修复白名单只有 B3/B5；项目策略可增加 evidenceRefs 内、字面 before 恰好命中一次的 `safeReplacement`，但不能扩大到业务语义。计划必须可重算，apply 要求 SHA-256 planHash 和明确确认；源码漂移、0 次或多次匹配时整批零写入。写前备份、失败恢复、成功复扫是一个事务边界。

### 平台适配不拥有平台语义

BD 不提供 MQ SDK 或统一 Producer/Consumer 接口。项目/平台团队通过 `integration-adapters.json` 登记真实 Maven 坐标、源码/配置/测试/capability 标记和方向门禁；未配置时状态是 `not-configured`，不扫描依赖名猜实现。recipe 也是项目资源，只允许渲染为不存在的新文件，不能覆盖现有平台封装。编译、测试、容器装配和运行证据继续由项目验证。

### 质量门只执行显式事实和策略

Review 把事实、策略、动作分层：Git/源码/POM/JaCoCo 是事实，`quality-gate.json`、`quality-assertions.json`、`supply-chain.json` 和 adapter descriptor 是项目策略，baseline/recipe/精确替换是受控动作。无策略时只报告事实或 `not-configured`；新增策略不得靠 AI 推断。默认 full 才能证明规则全覆盖，changed-lines 只用于缩小新增风险证据。

### 任务路由不拥有写权限

单点需求先由 `task-router` 缩小规则和执行面，再以契约增量进入既有 codegen。禁止额外维护正则/字符串拼接式 Java patch 内核；否则会绕过 planHash、确认、保护区、幂等、备份和失败整批回滚。

### AI 入口单清单（v0.25）

`capabilities.json`（schemaVersion 2）是 AI 接入的单一机器 manifest：Skill 触发词/状态/风险/安装路径（`installedPath`，目标项目相对）、MCP 工具（含写入分级）、CLI 命令与读取顺序，全部由 `sync-capabilities` 从 SKILL.md/registry/bin 生成，入口文档（AGENTS/CLAUDE/copilot-instructions/_registry）只做指针。`verify-version` 校验 manifest 与 registry/bin 分发一致，`verify-doc-sync` 扫描文档工具计数与编号断档，`lint-skills` 强制 triggers 与 standards 引用可解析。`task` 输出 Pre-flight 证据（必读 standards/skill 文件 sha256 + `preflightHash`），把"宣称已读"变成可对账事实。

### 业务闭环与数据库复核（v0.26）

契约校验把 customOperations 的状态前置/patch 组合成转移图做可达性分析（不可达枚举、空集前置为 error，无终态为 warn），死状态不再静默通过。`codegen plan` 机器枚举 `openQuestions`（空批语义/状态并发/命令防重/导出边界/关联空口径/ALTER 存量数据），确定性生成并计入 planHash；阻断性疑点 apply 需 `--questions-reviewed`——"业务闭环漏洞跟人确认"落为结构化产物而非口头流程。数据库侧：`db review` 提供文档/契约/快照逐字段正向对账，ALTER 影响分析升级为硬门（Catalog 机器分析或 `alter.impactRef` 人工登记），DDL 预览附变更前只读证据 SQL 支撑快速恢复。

### 执行节点粗细固定在可验证边界

标准链使用 discover/context/validate/plan/approval/apply/verify。节点不能细到每个正则或文件写入，避免调度和 token 开销；也不能粗到一个节点同时计划、确认和写入。只读节点允许有界重试/超时；写节点必须显式确认且禁止自动重试。节点输入/输出契约、状态、耗时和 hash 是可回放证据。

### 缓存只加速事实读取

ScanContext 在同一进程按文件状态复用源码内容，Source Index 再提供原子持久化缓存。根配置或文件 dev/inode/size/mtime/ctime 变化立即失效；损坏、权限或只读环境只会触发真实重扫。缓存不是事实源，不得降低 complete/partial 覆盖门。

v0.30.0 将扫描目录读取失败纳入错误诊断，覆盖状态降级为 `partial`，供 review 完整覆盖门阻断。ScanContext 以 64 MiB 总字节数和 2000 项共同约束缓存；Source Index 内存缓存以 32 MiB 和 16 项约束，磁盘缓存继续作为可失效加速层。

v0.30.1 将 Profile/事实源解析和目录读取失败统一纳入完整性诊断；空文件需求直接短路目录发现。规则质量语料按规则分别要求正反例，并核对关键问题的文件、行号和严重度。

### MCP 统一预算

所有工具默认摘要并共享数组/字节预算。Catalog 额外提供 section/cursor，在进入 MCP 通用预算前先裁剪事实。大结果仅在当前 MCP 进程短期保存，用绑定工具的 cursor 续取；不写项目、不重新执行 handler。响应报告原始/返回字节和 token 估算，CI 固定 MCP 与 Catalog 摘要输出上限。

v0.30.0 增加游标存储 32 MiB 进程总预算（单项仍为 8 MiB），并验证 CLI `mcp` 与直接运行 server 的 stdio 行为一致。

v0.30.1 对最终 MCP JSON 和游标页执行硬字节预算，Catalog 全文只保留一份结构化数据；JSON-RPC 单条请求错误不会使消息队列停摆。

### 安装与清理复用确认链（v0.30.0）

`init/update/clean` 默认只预览。计划哈希绑定项目根、源资产/manifest 哈希、目标文件动作与当前哈希；执行必须提供同一哈希和显式确认，写前重新计算，漂移时整批零写入。安装文件由通用原子写组件落盘；安装、代码生成和清理共享文件事务 journal/恢复基础能力。清理保留成功备份，失败恢复先前文件与 manifest。Flyway 迁移冲突不属于可强制覆盖的普通本地文件，`--force` 始终不能绕过不可变门。

v0.30.1 增加每个目标文件写入/移除前的哈希复核和写后校验，代码生成状态文件也进入计划哈希；已发生的本地并发修改不能被后续动作覆盖。

### PMD 版本隔离

默认 J3 使用 PMD 7；P3C 2.1.1 依赖 PMD 6，只能在 `wl-p3c-legacy` 单独非阻断运行。二者同进程混装会引入运行时 API 冲突。

## 与 wl-skills-kit 的协作

前端负责页面/API_CONFIG/菜单字典权限消费，后端负责 Controller/Service/Mapper/DDL/测试和服务端权限注解。双方都能从需求独立工作，通过共同 delivery profile 和 `wl-api-contract` 对齐：

- 外部 API 根路径与五个操作的 HTTP 方法/路径；
- query/path/request/response 字段；
- `ApiResult` 的 `code=2000`，分页 `data.records/data.total`；
- page/detail/create/update/remove 权限码；
- revision 的详情→更新闭环。

后端不会直接写前端仓库，通过 `contract diff` 暴露差异，由各自工程按职责修正。

### 受保护业务区

生成器不伪造 export、relation 或业务命令的交付完成度。确定性命令可生成原子写实现，但在真实 `@Test` 方法中同时存在服务调用与断言/验证之前仍为 draft；注释、方法名或空测试不作为证据。

## 状态与污染控制

- 安装与生成 manifest 只记录受管文件和哈希；
- 本地备份/临时状态位于 `.wl-skills-bd/.state/`，扫描器排除该目录；
- npm `files` 白名单只发布运行所需的 `bin/files/lib/mcp` 与公开文档；
- repo 自检、测试和内部 ADR 不进入发布包；
- 行尾、编码和格式由 `.gitattributes`、`.editorconfig` 和 Spotless 固定。

## 验证策略

| 层 | 验证 |
|---|---|
| 包一致性 | version/计数/MCP 名称/模板/Schema/文件白名单 |
| Node 核心 | 安装、契约、生成、协作、报告、安全修复、配置、任务路由、CLI、MCP 测试 |
| 精益质量 | 正反例 precision/recall、规则执行组缩减、P95、缓存命中、MCP 与 Catalog 摘要字节/token 预算 |
| Java 生成 | Java 8 编译夹具 |
| Maven 门禁 | Java 8 真实执行 ArchUnit/Checkstyle/PMD/SpotBugs/Spotless/JaCoCo；实际扩展契约生成源码再过 Checkstyle/Spotless/PMD |
| 发布物 | `npm pack --dry-run` 内容审计 |

## 已知边界

业务文档抽取可定位当前模块的 Java 声明和 Mapper 语句，业务含义仍需人工核对。复杂数据回填仍需补充实现。

行为测试通过 `test gen/scenarios` 生成，环境配置由 `config` 命令族处理。数据库与集成审计只读，不连接数据库，也不自动修改业务算法。没有对应执行器的能力不得宣称自动 apply。
