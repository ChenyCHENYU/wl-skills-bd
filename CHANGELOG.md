# Changelog

## [0.47.2] — 2026-12-31

- B10 与 Java Standards 按同一方法边界计数，覆盖无访问修饰符、泛型、跨行声明及注解。默认上限仍为 80 行。
- 实体契约不可用时，B7、B17、B18 对缺少依据的检查保留阻断并提示核对契约位置。无有效 WHERE 的写入仍按违规处理。
- 仅在有效过滤条件中认定公司隔离。核对按契约选择物理删除时的更新版本条件。

## [0.47.1] — 2026-12-31

- 精简独立技能入口，按项目和任务选择能力。支持 WorkBuddy、TRAE 和通用技能目录。
- 单包切换宿主不修改其他包的选择。诊断区分技能可发现、工具配置、实际调用与验证结果。

## [0.47.0] — 2026-12-29

- 新增 `java doctor --hook`，检查本机工具、POM、规则、活动 Git 目录、脚本内容和执行权限。未启用或自定义入口未核实时明确提示。
- `fix advise --staged` 按实际暂存内容返回文件、行号、来源、建议和复验步骤。提交检查直接复用同一次扫描的建议，不写第二份 Gate 报告。
- 保留 B3、B5 源码修复的确认流程。需人工判断的修改和可选的 Spotless 格式整理分开显示，不自动修改工作区或暂存区。
- 提交说明校验优先采用 quality-tools 中的项目版本，再尝试根目录、工具源码和全局入口。新增真实 Git 暂存检查、修复及复扫回归。
- 提交错误提示和生成的提交说明读取相同的项目配置。关闭两段式要求后采用 `type(scope): message`，未设置时保留原有格式。

## [0.46.0] — 2026-12-29

- 新增 Java 8 Maven 工程接入预览、确认写入、IDE 配置、可选提交前脚本和暂存快照自查。已有工程需显式接入。
- 已接入工程在生成预览阶段先格式化临时副本，执行 Checkstyle、PMD 与 BD 文件级规则。写入时重新验证检查结果与计划摘要。
- 对齐 Gate 0.15.0 的源码阻断项，补齐 BrokenNullCheck。按文件和行归并同类提示，保留原结果。
- 修正实体首字段注释、分页省略与显式空值的契约说明及检查，完善生成测试。

## [0.45.0] — 2026-12-29

- 实体契约分别选择公司隔离与删除方式，生成计划和 B7、B17、B18 按所属实体核对。普通提交标题上限统一为 100 个字符。

## [0.44.0] — 2026-12-28

- 支持按预期路由核对多模块回读。仅受理、重复查询和缺少关联结果均不能证明提交完成。
- 识别转换后的时间游标、消息退回和重试耗尽。分开处理现象排查、测试覆盖和实际代码修改。

- 根据真实故障补充消费积压、增量水位、Mapper 参数绑定与零行假成功的诊断入口。项目覆盖说明参与预检和回执失效判断。
- B18 追踪直接委托给 Mapper 的单笔更新结果。B26 检查双花括号和可选字段为空时失衡的括号。实际业务语义及复杂动态 SQL 仍需复验。

- 按项目选择后端约束，分开处理企业项目与 Robot Cloud 的接口、持久化和质量检查。
- 生成的受管更新校验原始版本并递增，检查更新行数。B18 识别缺失的并发保护和不完整的结果判断。
- 按实际请求、业务响应及跨模块回读核对写入效果。区分重复发送、更新未生效、结果待核对和已验证。
- `troubleshoot --readback` 和 `wls_be_troubleshoot` 接受项目内脱敏样本。要求跨模块时分别核对写入方和独立关联路由，按同一任务记录待验证、失败和复验结果。
- 细分运行日志、公共 JAR 编译失败和 Mapper 重复投影的排查入口。新增项目规则、预设和忽略清单后提醒重新规划。
- 加强真实构建、Spring 上下文、JUnit 行为断言与数据库迁移证据核对，避免离线缓存、无效断言、失败重试和 SQL 可执行注释影响验收结论。

## [0.43.1] — 2026-11-30

### 新增与修复

- 将实际数据库导出的平展行或分组结构转换为漂移核对和逐环境验收共用的快照。转换保留采集端提供的环境、目标标识、时间与列注释，支持将 SQL 导出的 0/1 转成 JSON 布尔值。
- Maven 证据采集复用现有执行回执，核对消费端编译、测试、实际下载制品和私服坐标，并与既有变更证据合并。过期、缺失或调包的证据保持未验证。
- 收紧 Spring 正向装配与集成场景断言，拒绝同名替身、空断言和仅用于提示文案的参数。DDL 验收绑定模块或项目声明、Git 基线、每环境发布登记和实际快照。
- B26 单文件检查就近核对同模块 Java Mapper，保留本地可证实的重复投影告警，注册和跨文件资源加载留待完整模块验收。B20 报告单独标明调用链覆盖。
- 规范 Maven 文件目标接入及任务回执核验，补充实际 Java 和隔离环境回归。

## [0.43.0] — 2026-11-06

- B34 与审查执行回执核对 Spring 多构造器、发布依赖和逐环境 DDL 等交付条件；缺少 Git 变更基线时明确阻断。
- 识别搬迁后仍指向旧目录的本包受管 MCP 配置，给出新项目内的更新预览；保留自定义配置，应用仍需匹配预览 planHash。

- 复用 troubleshoot 增加显式本地日志有界巡检：CLI `--file` 与 MCP `logFile` 同源分类严重异常，返回行号与哈希，不返回正文、不轮询；明确零计数和否定摘要不报故障，未命中不代表健康。
- B33 对 MyBatis 有限批次的非唯一时间单游标分页发出人工复核告警，覆盖同水位超过批次后的重复与遗漏风险；复合游标、唯一 ID、offset 和明确待处理集合不机械改写。
- 故障修复与集成技能增加关键节点日志核查、相同时间跨批推进和真实出队恢复验收；已声明 outbox 的执行证据补充完成回写失败/零行场景，保持既有 Feign 复用与最小实现优先。
- 纠正新写接口一律加默认关闭开关的要求；既有 Service/Feign/DTO 直接复用优先，按校验所有者区分必填条件与可补充信息，不以跨服务为由自动增加 outbox、锁或路由预检。
- B20 保留跨 Bean NOT_SUPPORTED 的同步远调链，明确外层事务尚未结束；覆盖包级注入、类级事务和真实 afterCommit，NEVER 与挂起分别处理。
- quality-gate 可用 requiredIntegrationBindings 固定关键链路；缺绑定、治理声明、精确调用点或当前执行证据时阻断，不能被基线、豁免或告警严重度配置隐藏。
- behavior 增加 delivery、activation、guards；outbox 要求驱动/恢复/时限与故障恢复场景，禁止关闭时静默成功和无依据代做提供方业务裁决。
- binding.callSites 检查实际 Java 方法与登记调用、调用前返回路径及项目指定参数的常量覆盖；注释和字符串不能充当调用，未知范围保持待核验，最终效果另用状态型测试与 JUnit 指纹验证。
- 关键外部写要求远端状态、提供方拒绝、重复及未知结果场景；决策、驱动、恢复和批准的无调用分支依据纳入执行证据指纹，已有未采用策略的项目保持兼容并如实显示未验证。

## [0.42.1] — 2026-10-21

- MCP 原生配置统一共享规划器与 managedMcp 归属，保留 planHash 预览确认、写前重建和事务回滚；移除不再使用的静态模板。
- 公开同源 MCP 入口与宿主布局，诊断本包服务项及实际启动目标，静态配置不冒充宿主加载或连接。

- 原生 gateway、本地执行器与离线同版本缓存策略对齐，Copilot 入口收为薄壳，按 task 返回物理路径读取规则。
- 公开协议目录复用 capabilities 元数据读取器，正确输出多行技能说明与实际资源路径；programmatic 仅来自真实 executor 映射。
- MCP 采用共享 Schema 校验，宿主名称与入口完整性诊断同源；MCP 配置请求与连接证据分别展示。

- 安装默认改为 compact：规范、Skill 正文、模板、schema、示例和适配生成器保留在 npm 包内，只为配置选中的宿主生成最小入口；`--integration expanded` 保留显式导出模式。
- 统一 `wlSkills` 配置与 `--hosts` / `--editor` 优先级，多宿主共用 gateway 时去重；不从目录存在推断活跃宿主，MCP 改为显式选择，旧 Windsurf 名称兼容通用 Devin 入口。
- task/preflight/doctor/规则快照统一解析项目覆盖项及当前执行版本的包内资源，输出物理路径、包版本与内容哈希；exact-version npx 无需项目复制完整技能树。
- 新状态统一写入 `.wl-skills/state/bd/`，兼容旧 manifest、运行记录、代码生成清单与 DDL 台账；compact 迁移只清理未修改的受管副本，事务失败恢复旧文件和归属记录。
- 保留项目实际配置和 Maven POM 仍引用的质量规则，工具状态与备份从业务扫描中排除，避免复扫把历史备份误报为当前代码。

- 为显式选定的 Codex、Claude Code、Cline、Roo、Kilo、ZCode、Kiro 和 Cursor 提供同一任务 gateway 薄入口；业务 Skill 仍按需读取 canonical 来源，不复制整套流程。
- ZCode 兼容版复用通用 `.agents/skills` 入口，不再额外生成 `.zcode` 副本，避免重复技能元数据与同名调用歧义；诊断仍识别已有原生入口。
- 原生技能描述改为中文能力前置，补充显式调用、真实项目路径与首次工具回执提示；明确组合步骤可复用 runId 分阶段处理，只询问上下文无法确定的实质选择。
- task/status 增加可读的 notice.summary、usageChain 和 nextActions，区分路由、宿主发现、内容读取、实际执行和校验；没有宿主或模型读取事件时继续标为未验证。
- doctor-host 按实际宿主及插件别名诊断入口、MCP 配置与版本；GPT、GLM 或笼统 VS Code 名称返回需要指定宿主，不再回退猜测已就绪；静态文件不冒充加载或连接证据。
- 安装、更新与清理跟踪本包新增宿主入口，保留用户改动、外来技能和其他包的贡献；README 增加诊断、显式调用及同 runId 回执的快速核对方式。

## [0.42.0] — 2026-10-21

- B20 按明确的 Transport/Feign 类型和有预算的委托链检查事务副作用；覆盖类级事务、自调用与 afterCommit 边界，显示有限解析范围。B5 识别纯事务委托，外部编排及未解析委托不再机械补事务；同一 Catalog 模块使用项目配置及明确模块覆盖，避免丢失实际软删口径。
- B17 检查 SQL 执行参数、常量别名及有界本地封装，避免把负向断言、绑定值、注释和说明字符串误报成删表。测试源码的实际清理操作保留隔离性待核验提示，生产危险 SQL 继续阻断。
- 增加项目自有 source-documents 类型注册，分离台账、历史快照、API/集成协议与当前单表事实；政策漂移使缓存失效，损坏或冒充元数据的实体契约继续阻断。
- 集成契约可选 behavior，声明步骤、前置、未知结果、幂等性、字节/字段容量、数量单位、时间和映射来源，并核对最低失败场景。
- 适配器可选执行证据校验：实际 JUnit testcase、场景映射、报告/输入指纹和新鲜度；旧配置明确标为 static-markers，注释不再冒充接线。提供本轮执行证据采集辅助函数，不执行任意命令。
- review 可消费项目 delivery-policy，核对 Maven profile、实际目标、Java/编译版本、JUnit、完整输入与可选交付产物/Git清单。执行证据缺口不能由基线或豁免伪装通过；默认不强制启用、不改业务 POM、不部署。
- 增加 Java8/JUnit 非幂等两步协议测试模板、真实正反实现验证及失败场景指南；Skill 按需引用，项目业务常量不进入通用规则。任务新鲜度纳入本包实际策略文件。

## [0.41.1] — 2026-10-15

- 重写 README：按实际能力梳理定位、接入步骤、使用场景与验证入口，完整细节保留在对应手册。
- 统一 World Leading 精密工业系列 Logo，提供深浅色版本并纳入 npm 发布内容。

## [0.41.0] — 2026-10-13

- MCP 共享请求校验拒绝非法 JSON-RPC 帧和原型工具名；错误不终止服务，合法通知不应答，`id:null` 请求正确回执。

- MCP 注册表补完整副作用声明，tools/list、公开目录与安装快照同源；补齐真实输入 Schema，区分 task/validate 的本包记录、只读模式及计划确认业务写入，不再全部标 guarded 或把记录任务标 readonly。
- 聚合工具工作区只有 workspaces 声明但无真实 Maven/Vue 或显式平台事实时，返回 needs-context；不把父安装或包工具依赖当作业务项目采用。共享支持按单源快照同步，单包仍独立。
- CLI 命令分发、帮助、公开协议目录与安装 capabilities 改为同一份完整目录；补齐遗漏的业务治理/质量审计入口及帮助、版本、协议命令，纠正 check/codegen/task 的参数和副作用口径。
- 目录门禁逐项核验真实 handler、命令/别名接线、参数和副作用；没有 handler、重复入口或安装快照漂移均拒绝，避免只凭数量判通过。
- CLI 帮助从真实任务目录动态输出数量与类型，补齐旧帮助遗漏的 5 个任务。
- README、任务规范和技能注册表的当前任务目录从同一 TASK_TYPES/catalog 生成，doc-sync 增加逐字节防漂移门；保留初始版本的历史说明与未实现语义能力缺口。

## [0.40.0] — 2026-10-12

- PMD7 精选扫描增加显式 Locale、硬编码密钥和固定 IV；对应生成任务读取质量与防护规范。
- 复核 Spring 构造注入、DTO 可变边界、共享静态集合与配置拒绝启动；纠正 Arrays.asList 仅固定长度的口径，禁止一刀切抑制 EI_EXPOSE_REP2。
- 独立 Java8 临时工程验证真实 PMD 正反例、SpotBugs 可变暴露与 locale/集合行为，并纳入发布门禁；新增按场景的规则决策说明。

- 2026-10-12 补充低 token 执行说明：确定性工具与 AI 上下文分开统计；MCP 摘要/续取只供阅读、完整覆盖仍用于门禁；估算 token 不作为实际计费凭证。

- B32 区分请求反序列化入口与返回模型待核实风险，避免为仅序列化 DTO 强制增加 setter/无参构造；保留真实契约测试要求。
- B30/注解定位忽略字符串和注释中的声明边界；只识别顶层 value/path 参数，保留路径变量及路由字面量中的 value=/path=，避免丢失类级前缀。
- Maven 增加 wl-quality-audit 与 wl-quality-unit 独立模板；严格 profile 保留；单元白名单排除 Flow/Integration/IT/MQ 等测试、零用例失败。
- 规则路径绑定多模块仓库根；临时 Java 8 夹具验证真实单元执行及外部/未归类哨兵不运行；同步共享 README、模板和当前规则说明。

## [0.39.0] — 2026-10-11

- 增加 executor-invoke-v1 结构化检查入口，复用本包原执行器并保留旧五操作。
- 完整参数 Schema、真实任务身份、项目路径和取消/输出限额失败收尾。
- 共享快照来源哈希与离线防漂移门禁；正常升级和混合版本验收脚本/CI。
- 同步独立维护、Harness 兼容与公开 API 边界说明。
- 运行依赖 Ajv 固定升级至 8.20.0，修复 GHSA-2g4f-4pwh-qvx6；其余运行与开发依赖锁定图保持不变。

## [0.38.0] - 2026-10-11

- Java 项目接入与当前任务领域分开；纯前端文本或目标不借 Java 项目事实触发后端规则。
- 值参数支持 pair/等号并拒绝缺值、空值和冲突；validate 多位置参数或未知参数零记录拒绝。
- 解释、方案/步骤、背景引用与禁止检查的动作判定收敛；任务意图仍不授予业务写入权限。
- notice 与 result.integration 暴露实际版本对齐，漂移返回 gap/ready=false；只读任务输入变化需重新判定，修改任务允许同 runId 复扫。
- 本包外部依赖的只读证据核实身份与真实边界，累计快照预算和 Schema 同步，保持零兄弟包/Harness 运行时依赖。


## [0.37.0] - 2026-10-11

- 区分当前请求、否定动作与历史引用，增加动作模式；解释/规划不自动检查，意图不作为业务写入授权。
- 公开协议保持 v1 和原有字段，增加带 Schema 的 result.integration、规则身份与包自有只读执行器目录。
- 编辑器 gateway 展示真实动作与规则回执；补充独立包语料、统一契约和执行边界回归，无兄弟包/Harness 依赖。
- 注释任务排除否定的接口/功能动作；只有称谓而无后端事实时请求上下文。


## [0.36.0] - 2026-10-11

- 任务路由前校验目标项目自身接入与平台；未接入/移动端零规则零任务写入，不继承父安装。
- 最近项目边界与跨项目拆分、独立包禁用、严格范围Schema、notice/doctor/status范围与过期证据。
- 原生及编辑器入口收窄适用描述；补充单包、移动端、开源未接入、工作区、异常配置和Maven模块回归。

本文件遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 SemVer。

---

## [0.35.1] - 2026-10-10

- 修正 AGENTS 与 README 仍残留的 task“只读”口径：task 仅持久化本包观测计划；route/explain 严格只读，均不自动执行业务写入。原生入口和 MCP 版本继续固定为本次安装版本。

## [0.35.0] - 2026-10-09

- 统一可见 notice（包版本/判定/技能或基础约束/规则/目标/runId/待检查项）、开始与收尾提示、规范与执行器版本漂移诊断；保持单包使用与宿主证据未验证口径。
- 补注释基础 B12/J2、目标 Java 文件判定、集成审查与业务文档意图边界；配置生成遵循有效 profile.local 软删值。

## [0.34.0] - 2026-10-09

- 后端注释规范 §9 收敛单一事实源，明确结构、格式与业务语义的检查边界。
- Service/Mapper 生成产物补模块、租户、事务、版本与重复请求边界，纠正过时 lambdaQuery 注释。
- B12 拒绝空/仅标签的 Javadoc，豁免继承 Override 与纯属性访问器，不豁免有业务调用的同名方法。
- Checkstyle 纯属性豁免及 Java 8 真实缺文档/缺返回标签负例，保持单包完整可用。

## [0.33.0] - 2026-10-08（公开集成协议与输入校验收口）

### Added

- 新增公开集成协议 describe/request 统一信封：外部宿主与适配器仅依赖公开入口获取能力清单与路由语料；`doctor-host` 修复 `--host` 透传。
- `taskTypes` 与真实安装技能分离：能力清单只反映实际存在的 Skill，不再把类型枚举当作已装技能。

### Fixed

- 输入校验补齐：context null、空 targets 等边界输入返回可解释拒绝；type-only 判定结果保留，不误删合法输入。

## [0.32.0] - 2026-10-07（任务判定与真实验证回执）

### Added

- 新增独立 task/route/explain/status/doctor-host 与 Codex gateway；13 个 Skill 全部可解释路由，含阈值、分差、负向领域、基础规则、歧义、输入缺失和 gap 建议。
- 实际 CLI/MCP validate/review 记录 runId、输入与规则/Profile 快照及检查覆盖；状态区分执行、验证、新鲜度和未验证的宿主发现/模型读取，同一用户任务可复用 runId 跨独立包关联。

### Fixed

- 任务 Pipeline 仅表示尚未执行的计划；缺 canonical 文件或必要契约输入时不能 ready，业务文档骨架显示验证能力缺口。
- canonical 标准与 Skill 按本包精确路径定位，不借用其他包同编号或同名文件；陌生 gateway 安装冲突零写入，force 不认领或覆盖用户内容。
- Pre-flight 自述标为模型声明，文件哈希不再冒充模型已读取证据；原有 planHash、确认、环境、回滚与正式 Java/Maven 质量门保持生效。

## [0.31.0] - 2026-10-07（共享资产保护与独立组合协议）

### Added

- 新增独立能力边界声明和公共 API Schema 快照；完整发布 `assurance`、`completion.assuranceMissing` 与关系查询结构，支持真实后端和前端独立生成物。
- 新增共享 Markdown、JSONC MCP、预存内容引用、旧整文件迁移、路径预检及真实 CLI 空文件生命周期回归。

### Fixed

- 共享 Markdown 仅更新或撤销 `wl-skills-bd` 区块，manifest 记录本包贡献哈希；MCP 按本包服务键合并，保留其他服务、注释、尾随逗号与原始节点文本。
- 预存相同内容仅引用，预存空文件在清理后仍存在；旧记录缺少文件存在性基线时保守保留。清理保留用户修改与引用记录，后续安装不能重新认领覆盖。
- `--force` 只能更新可信记录中的本包贡献，不能覆盖用户或其他包内容；项目 Delivery Profile、环境和业务配置不会被强制升级重置。
- 安装规划预检目标文件与所有祖先类型，冲突整批零写入；旧版整文件只有在可信哈希匹配时才迁移为托管区块。

### Changed

- 公共 Schema 校验结构与明确字段，项目 Profile 校验 HTTP、分页等实际语义；不把 BD 的分页、重试及生产预算强加给其他生产者。
- 发布覆盖率统计纳入本包 JSONC 支持代码，并排除自带第三方 parser；各包仍内置独立快照，不新增跨包运行依赖。

## [0.30.1] - 2026-10-01（精准诊断与结果预算）

### Fixed

- B29 分页 Profile 损坏、B31 契约目录不可读或 Catalog 模块配置损坏时输出诊断并将规则覆盖降为 `partial`；数据库漂移对账遇到不完整事实源也阻断。混放目录中的集成协议不再误判为数据库契约。
- MCP `severity` 筛选不再掩盖全局错误；不完整覆盖不再报告 `passed`；畸形 JSON-RPC 请求不再导致 stdio 服务退出。
- MCP 嵌套结构和游标页最终输出遵守 `maxBytes`；Catalog 全文与生成测试源码不再同时放入文本和结构化结果。
- 安装、清理和代码生成在各文件写入前核对计划快照，生成状态文件纳入计划哈希；中途漂移触发回滚。

### Changed

- 无文件发现需求的规则跳过目录遍历；质量语料扩大到 65 例，32 条规则均具备正反例，另检查定位、严重度、冷热缓存和实际读取量。
- 发布验证只运行一次带覆盖率的全量测试；保留独立的快速 `npm test` 命令。

## [0.30.0] - 2026-09-30（写入安全与扫描完整性）

### Fixed

- 已有 Flyway 迁移与生成内容冲突时，即使 `codegen apply --force` 也整批零写入；补充强制覆盖回归。
- 安装计划执行前重新核对源资产、目标文件和 manifest，阻断计划生成后新增/修改文件造成的覆盖；`clean` 同样检测漂移并在失败时回滚。
- 规则扫描目录无法读取时输出错误诊断并标记 `coverage.status=partial`，避免空扫描被误认成完整通过。
- `wl-skills-bd mcp` 真正启动 stdio 服务；修复分发指南中 16/17 个 MCP 工具的过期计数。

### Changed

- `init/update/clean` 默认预览，写入需要同一 `planHash` 与 `--confirm`；安装和生成共享事务回滚基础能力，安装目标改为原子写。
- ScanContext、Source Index 和 MCP 游标存储增加进程总字节预算；文档同步检查覆盖分发架构和使用指南。
- CLI `--json` 写入结果同时返回计划、执行状态和备份编号；增加写入漂移、扫描失败、MCP 入口与缓存预算回归。

## [0.29.0] - 2026-09-24（业务生成与迁移执行闭环）

### Added

- 严格契约新增 `generation` 来源元数据、`businessKeys[]` 业务去重规则和批量操作 `batchPolicy`；Schema、语义校验、上下文和 Service 模板全链消费。
- Service 生成新增/修改归一化、租户+有效数据查重、更新排除自身，以及 selected-only 的最少条数/一致字段/不同分组门禁。
- 新增 `business-generation-policy` 回归测试和业务闭环手册，覆盖技术化提示、whole-group 范围、模板生成及失败路径。

### Changed

- service/entity/api-design/db-migration/unit-test Skills 与 05/07/12/14/28/29 Standards 统一字段长度、测试身份、查询三态、实际制品哈希和一次性内网执行包口径。
- Flyway 明确为迁移唯一写入者；禁止手工 DDL 后补录 history，部署制品以实际文件 SHA-256 为准，不用“同源码”替代。

### Fixed

- 防止错误业务键、只校验新增不校验修改、批量操作扫描未选记录、软删除重建冲突和通用技术提示进入生成结果。
- 防止无租户账号、错误读路径、缺少查询重置场景或非确定性重构建 jar 造成伪缺陷与错误放行。

## [0.28.0] - 2026-09-20（跨服务 JSON DTO 反序列化门禁）

### Added

- 新增 B32：跨服务 request/response DTO 只有有参构造且缺少无参构造、`@JsonCreator` 或 Jackson builder 配置时阻断。
- 新增危险全参不可变 DTO、JavaBean DTO、显式 `@JsonCreator` 和内部值对象四类正反回归，并纳入准确率基准。

### Changed

- VO/PageVO 模板显式增加 `@NoArgsConstructor`；实体生成与测试 Skill 要求真实 ObjectMapper 序列化→反序列化往返验证。
- add-api、fix-bug、new-service、refactor 与 audit 任务纳入 B32，能力清单升级为 B1~B32。

### Fixed

- 防止提供方事务已提交并返回 JSON、调用方却因 DTO 无 Jackson 构造入口解析失败，继而误报失败和重复重试。

## [0.27.0] - 2026-09-19（数据库字段命名治理）

### Added

- 新增数据库 `is_` 与 Java `isXxx` 字段禁令：需求镜像由 B31 明确告警，受管契约、ALTER 新增字段和代码生成强阻断，并给出 `*_flag`/`xxxFlag` 建议。

### Changed

- 默认软删治理字段统一为 `DELETE_FLAG/deleteFlag`，同步 Profile、Schema、模板、规则、Skills、Standards 与示例。
- contract migration 仍可显式删除旧 `is_` 列，保证存量字段可按分阶段迁移安全退役。

### Fixed

- 修复需求文档含 `is_` 字段时仍可能被照抄建表，以及生成代码 getter/setter 与序列化属性存在歧义的风险。
- 修复 Java 质量 Maven 夹具未携带“业务疑点已评审”标志而被自身生成门禁误拦的问题；生产生成门保持不变。

## [0.26.0] - 2026-09-16（业务闭环与数据库复核）

### Added

- 新增状态机闭环校验：契约校验把 customOperations（stateTransition/command/batch）的状态前置与 patch 组合成转移图，从 initialValue 做可达性分析；不可达枚举值与永不可触发的空集前置为 error，无终态循环流程为 warn 交人工确认。
- 新增 codegen `openQuestions` 业务疑点确认门：plan 机器枚举契约未声明的边界（空批语义、状态并发、命令防重、导出边界、关联空口径、ALTER 存量数据、交付级别），确定性生成并计入 planHash；阻断性疑点未确认时 apply 零写入，需 `--questions-reviewed`（MCP `questionsReviewed`）。
- 新增 `wl-skills-bd db review <contract> [--snapshot] [--output]`：文档镜像/契约/线上快照逐字段正向对账报告（类型含长度/可空/默认值/注释）；codegen plan 的 `databaseSource.reconciliation` 暴露同一汇总。
- 新增 `wl-skills-bd db snapshot-template [--database] [--output]`：DBA 快照导出 SQL（MySQL information_schema / Oracle USER_TAB_COLUMNS）与 JSON 格式指南。
- ALTER 的 DDL 预览报告自动附"变更前证据采集 SQL"（只读结构 + 行数留底），支撑出问题后的快速回溯恢复。

### Changed

- ALTER 影响分析升级为机器硬门：配置 Catalog 的项目由 codegen 自动执行逐列 `impact` 分析并留 reportHash 证据；未配置 Catalog 时必须登记 `alter.impactRef`（人工 impact field 结论/工单），否则 plan 直接阻断。contract.schema.json 同步登记 `impactRef`。
- `codegen plan` 文本输出增加 ALTER 影响摘要与待确认疑点清单；apply 失败输出 hint 与疑点明细。

### Fixed

- 状态机字段此前只校验"枚举 + 初始值"，无法发现业务闭环漏洞（死状态、缺终态、不可触发操作）；字段长度/类型对账此前只有"违规才报"的 B31 列表，缺少 apply 前的正向逐字段复核产物。

## [0.25.0] - 2026-09-16（AI 精准接入：能力清单、Pre-flight 证据与入口防漂移）

### Added

- 新增 AI 单一机器能力清单：`capabilities.json` 升级为 schemaVersion 2 的 agent manifest，13 个 Skill 携带触发词（`metadata.triggers`）、状态、风险与目标项目安装路径（`installedPath`，修复安装后 `files/` 前缀死链），并索引 MCP 工具（含写入分级）、24 个 CLI 命令与推荐读取顺序。
- 新增 `wl-skills-bd capabilities [--json] [--section <part>]` CLI 命令与 `wls_be_capabilities` MCP 只读工具（工具总数 17 → 18），AI 一次调用即可拿到 skills 触发词/路径、规则范围、工具与命令索引，替代 4 文件 474 行 bootstrap。
- 新增任务 Pre-flight 证据：`task`（CLI `--json` 与 MCP structuredContent）输出任务必读 standards/skill 文件的 sha256 清单与 `preflightHash`，"宣称已读取"可被机器对账，不再只是自我报告；项目未安装对应文件时如实标记 missing。
- `initialize.instructions` 写明五步接入约定（能力清单 → task 路由 → 只读直调 → 写确认协议 → cursor 预算）。

### Changed

- 重写 `files/AGENTS.md` 为"清单 + 10 条不变式 + 指针"模式：修复三个重复编号 8 的漂移，版本化历史约束收敛到 standards/Skill，入口不再维护平行长列表；CLAUDE.md 与 copilot-instructions.md 同步以 capabilities manifest 为第一读取入口。
- MCP 工具数 17 → 18；README、AGENTS、Copilot/Claude 入口、Skills 注册表、MCP 工作流指南与内部文档同步能力边界。

### Fixed

- `capabilities.json` 中 Skill 路径带仓库 `files/` 前缀导致目标项目内按图索骥全部断链的问题：新增 `installedPath`（目标项目相对路径），机器清单安装后可直接使用。
- `verify-version` 新增 capabilities.mcpTools/cliCommands 与 registry、bin 分发的一致性校验；`verify-doc-sync` 新增文档 "N 个 MCP" 数量漂移扫描与 AGENTS.md 有序列表编号断档检查（此前三个 8 无任何门禁能发现）；`lint-skills` 强制 `metadata.triggers` 存在且 standards 引用断链零容忍。

## [0.24.0] - 2026-08-31（变更审查、平台适配与精准修复）

### Added

- 新增 `review run/baseline`，把 Git 变更、B 规则、历史基线、有期限豁免、项目断言、平台适配、供应链和 JaCoCo 全量/变更行覆盖率汇总到同一确定性质量门；partial coverage 默认不能冒充完整审查。
- 新增项目自有 `integration-adapters.json` 与 `integration-adapter-be` Skill。平台团队声明真实 Maven 坐标、Producer/Consumer/配置/测试/capability 证据和方向门禁；未配置时返回 `not-configured`，BD 不选择 MQ SDK、不连接 Broker、不覆盖平台封装。
- 新增 `quality-assertions.json` 和 `supply-chain.json`，分别承载项目显式 HTTP/幂等/并发边界及依赖收敛、BOM、禁用坐标、仓库策略；无配置时不隐式新增阻断。
- 新增 `fix advise` 修复分级，以及项目 recipe 新文件生成和项目断言精确替换的 planHash/确认/事务写链；0 次或多次匹配、写前漂移、受保护环境和复验失败均阻断或回滚。
- 新增 standards/30、4 份机器 Schema/示例配置和 `wls_be_review` MCP 工具，CLI/MCP 继续复用同一核心。

### Changed

- MCP 工具数 16 → 17，Skills 12 → 13，Standards 29 → 30；README、AGENTS、Copilot/Claude 入口、Skills 注册表、使用/MCP 指南与内部架构同步能力边界。
- MCP Schema 校验器支持联合 `type` 与 Schema 形式 `additionalProperties`，确保项目变量映射仍经过严格类型校验。
- 安全修复文档从“全部非 B3/B5 人工”细化为内置白名单、项目批准精确替换、平台模板和业务语义人工四类，未扩大隐式写权限。
- Review 输出不再为每个模块重复 31 条规则列表；规则覆盖只列一次，模块证据按问题优先压缩并受 limit 约束，100 模块摘要约 1411 tokens，纳入 `eval:quality` 回退门禁。

### Fixed

- MQ 依赖或配置关键词不再自动触发平台假设；只有项目 adapter descriptor 的字面证据参与成熟度判断，避免不同平台封装产生误报和规则漂移。
- Review 明确区分新增、历史、豁免和过期豁免，并把 warning 预算、规则完整覆盖与覆盖率缺口纳入同一最终决策，避免局部扫描或基线掩盖新增风险。
- 多模块 `review --module` 现在把 B1~B31 真实扫描范围限制到目标模块，而不只是过滤平台断言；未知模块 fail-closed。炼钢分支只读 canary 证明仅扫描 `pl`，且前后工作区无变化。
- 项目级 review baseline 拒绝 `--module` 切片，避免用单模块 fingerprint 覆盖其他模块历史基线；基线仍强制完整规则覆盖且不吸收损坏的策略/覆盖率基础设施错误。
- Review 门禁 fingerprint 改为 source/rule/file/message/同类序号的稳定身份：无关行号移动不再制造“新增问题”，同文件新增第二个相同违规仍会获得独立 fingerprint。

## [0.23.0] - 2026-08-31（多模块、存量契约、字段影响与集成治理）

### Added

- 新增 Catalog 驱动的多模块根发现；doctor、配置体检和后端规则按模块执行，聚合根仅汇总结果，避免单体工程假设造成误报。
- 新增 `crud/schema-mirror/integration-projection` 契约分类、兼容描述符与 `contract inspect/migrate`；存量迁移复用 planHash、受保护环境、备份、原子写和失败回滚。
- 新增 `impact field`，在显式模块内关联字段/列、物理容量、Java 校验边界、数据所有权、Expand/Backfill/Contract 迁移链及文件行号证据。
- 新增逻辑 ID 与集成投递机器契约；校验算法版本/规范化/长度、生产者/消费者/载荷版本、排序、重试/确认/死信/重放、操作与错误码引用，并提供重复 StableBusinessId/PayloadHash 审计。
- config doctor 新增 Bean 覆盖、Actuator 全端点/配置值暴露与错误详情泄露检查，同时支持 `.properties` 解析。

### Changed

- Catalog 只把契约形状 JSON 作为资源，API 以 Controller 源码实际注解为准；镜像/投影不再合成 CRUD。默认 show 改为摘要，并支持 section/limit/cursor。
- 现有 16 个 MCP 工具扩展契约分类/迁移、字段影响、集成检查与目录分区能力，不新增重复执行器；CLI/MCP 继续复用同一 `lib/` 核心。
- 契约 Schema、Standards、Skills、AGENTS、使用指南、架构文档和 README 同步三类契约、字段影响、集成闭环与安全配置边界。
- 质量评测新增 1000 资源 Catalog 摘要/token 和默认分页门禁；移除文档中未实现的 `config diff` 承诺及默认 Bean 覆盖配置。

### Fixed

- 非字符串配置标量不再被误判为明文 Secret；多模块工程不再因根目录缺 bootstrap/pom 或重复扫描子模块产生噪声。
- DB Spec 可委派到文档索引声明的机器镜像；B31 只在工程存在数据库治理事实时启用。
- 字段影响仅比较直接关联 Entity/DTO 的同名字段，避免跨表同名字段导致长度误报；整数显示宽度归一化不再被当作存储类型变化。

## [0.22.0] - 2026-08-30（契约事实源、事务写链与精确数据库回执）

### Added

- 新增能力目录/文档同步与契约不变量验证脚本，统一校验 Standards、B 规则、Skills、Profile、运行时、API 与 DDL 事实。
- 新增通用文件事务链、多环境 fail-closed 写护栏、DDL 短期执行台账和 DB Spec 契约种子；所有新增写入口复用预览、planHash、确认、漂移检查、原子写与回滚。
- Context Plan 增加中文任务语义拆分和估算 token 预算；Contract MCP 增加只读 `seed` 模式。

### Changed

- ID/审计列改由 Profile 单一策略驱动；生产契约新增目标数据库风险、错误码目录和对外字段语义 ID 门禁。
- 协作契约比对新增错误码和 ID 边界，Controller 生成测试改为校验真实 Profile 路由与权限元数据。
- 包测试改为并行执行，并增加覆盖率阈值门禁。

### Fixed

- 合并 v0.21.0 的规则短路、Source Index、统一 MCP 输出预算和 Pipeline 能力时保留双方契约，避免覆盖已发布能力。
- Skill 能力目录支持标准 `metadata.status/stage` 嵌套前置元数据，阻断 12 个 Skill 被误判为 unknown。
- DDL 账本记录时间由执行证据确定，保证预览与确认阶段 planHash 稳定；双哈希回执重复提交保持幂等。

## [0.21.0] - 2026-08-24（准确率、性能、Token 与节点架构完整优化）

### Added

- 新增 B 规则执行计划与共享 ScanContext：规则子集在文件发现和规则执行前生效，按需读取 Java/XML/配置文件，返回实际执行组、读取字节与进程内内容缓存命中证据。
- Source Index 新增进程内与原子持久化两级缓存；以文件 dev/inode/size/mtime/ctime 指纹安全失效，缓存损坏、只读文件系统或禁用缓存时自动回退真实扫描。
- 16 个 MCP 工具统一支持 `response.mode/maxItems/maxBytes/cursor`；大结果保存在 MCP 进程内并用有期限游标续取，返回真实字节数和 token 估算。
- 新增 `discover → context → validate → plan → approval → apply → verify` DAG 节点契约；包含依赖、状态、pipelineHash、只读重试/超时、写节点确认门与执行事件。
- 新增正反例准确率语料、240 文件性能夹具、MCP token 预算与缓存验证脚本；`npm run eval:quality` 对 precision/recall、P95、规则短路比例和输出体积执行 CI 回退门禁。

### Changed

- `wls_be_task` 同步返回标准 Pipeline 与 hash；只读审计移除 plan/apply 节点，写任务不经 approval/apply 双确认不能进入 verify。
- `npm run verify` 纳入质量评测；MCP、规则执行、缓存和 Pipeline 新增独立回归测试。

## [0.20.2] - 2026-08-24（验证覆盖、环境预检与 MCP 精益化）

### Added

- Java/Javac/Maven 预检与 doctor 工具路径/实际 Java 版本证据；质量夹具显式锁定 Java 8 compiler 参数，避免本机 Maven settings 注入高版本导致误判。
- validate/MCP 返回 complete/partial coverage 与 skippedRules；MCP 支持 rules/detail/maxItems/maxBytes/staged/changed，默认摘要以降低上下文 token。

### Changed

- 原子文本/JSON 写入使用随机 O_EXCL 临时文件、0600、fsync 和目录同步；db-drift/DDL 账本沿用远端全属性事实源并增加 fail-closed/缺表对账、幂等回执和并发锁。
- npm test 纳入 db-consistency 回归；版本自检动态覆盖 catalog 中全部 B 规则。

## [0.20.1] - 2026-08-22（数据库治理发布补丁）

### Changed

- 以 patch 版本正式发布 0.20 数据库事实源治理能力，并同步 npm 包、锁文件、README 徽章及安装模板版本标识。

## [0.20.0] - 2026-08-22（数据库事实源强门禁）

### Added

- 新增 standards/29：文档基线表必须同名复用，字段名称/大小写/顺序/类型/可空性/默认值/注释精确对账；扩展字段末尾追加，新表/字段必须登记业务依据与审批。
- B31 接入 `codegen validate/plan/apply` 与 `db preview`，事实源 fingerprint 进入 planHash；DDL 预览展示基线门禁和环境执行通道。
- 数据库快照支持字段全属性漂移检测；现场 DDL 账本改为有期限宽限，不能永久替代文档、契约和 Flyway。
- 新增数据库治理回归测试，覆盖基线复用、换序/类型/注释漂移、扩展审批、SIT 单次审批连续执行及快照对账。

### Changed

- MySQL 物理表、字段、索引及治理 SQL 统一 `lower_snake_case`；Oracle 继续 `UPPER_SNAKE_CASE`。移除 MySQL DDL 的显式 `ENGINE=InnoDB`，避免 OceanBase 兼容层告警。
- dev/sit 保持完整结构门禁，但流程收敛为一次 planHash 审批后连续执行；pre/prod 保留 DBA/CD、备份恢复和变更窗口。
- 废止用 `naming-waivers` 长期掩盖文档表改名的做法；文档不合理必须先经业务确认并修订事实源。

## [0.19.0] - 2026-08-20（数据库源头一致性闭环）

从事故反推的四方对账与豁免通道：需求文档镜像（docs/db-spec）↔ 契约 ↔ Flyway 迁移 ↔ 线上库快照。

- B31 源头一致性：文档表/字段逐项对照契约；未登记豁免的改名/漏实现 error 阻断；无 docs/db-spec 时仅提示
- naming-waivers 审批豁免：`.wl-skills-bd/naming-waivers.json` 登记改名映射与字段基线（baselineFields），豁免永久保留 warn 追溯标识，绝不静默
- `db drift --snapshot`：线上结构快照对账契约+迁移+DDL 账本；无源列/无主表 error（绕过审批直接改库的机器检测）；不连接数据库
- `db executed --table --column --approval-ref`：DDL 执行回执入账本（.wl-skills-bd/.state/ddl-ledger.json），drift 据此放行并保留标识；`db ledger` 审计
- `catalog rules`：规则注册表自检——ID 唯一、severity/fix 合法、executor=be-rules 有真实输出（防幽灵规则）、J 系列如实标注依赖项目接线
- 标准 12 新增第 8 节；AGENTS 快速命令与 README 新章节同步

## [0.18.2] - 2026-08-12（Controller 真实路由闭环）

### Added

- 新增 B30：从 Controller 源码提取 HTTP 方法、类级路径、方法级路径、处理方法与行号，输出真实端点清单并阻断重复完整路由。
- `runBeRules` 结构化结果新增 `endpoints[]`，便于与前端调用清单、机器 API 契约和网关路由做后续确定性对账。

### Changed

- 端点盘点不假设查询必须 GET，也不绑定具体服务或业务路径；POST 查询及项目自定义方法按实际注解原样记录。
- 动态常量路径不做语义猜测，仍应由编译后的 Controller 契约测试/OpenAPI 证据补齐，避免静态扫描误报。

## [0.18.1] - 2026-08-05（安装事务安全补强）

### Added

- installer 增加文件/目录/manifest 写入日志；任一复制或落盘异常时自动恢复执行前内容、清理本次失败事务备份，并返回 `write-failed-rolled-back` 结构化原因。
- 安装器回归新增“先更新成功一项、后续源文件失败”的故障注入，验证业务目录和原 manifest 均恢复。

### Fixed

- 修复安装过程中发生 I/O 异常时可能留下部分新文件或新旧内容混合的问题。
- CLI 对安装失败给出明确原因，并在回滚成功时明确说明未留下半安装结果。

## [0.18.0] - 2026-08-04（项目口径与边界契约闭环）

### Added

- 契约新增写入/查询独立约束、约束来源、客户端/服务端上下文和跨字段时间顺序；DTO、manifest、api.md 与前后端握手使用同一机器事实。
- 标准 CRUD 的方法、路径、Controller 注解和请求绑定由项目 Delivery Profile 驱动；内置 POST/1/10/200 仅作无项目配置时的安全基线。
- B26 增加本地 `mapper-locations` 与实际 Mapper XML 资源路径闭环；B29 按生效 Profile 校验 PageDTO 默认值和上限。
- B28 容器测试门要求按扩展点接口唯一解析 Bean，并为装饰器提供必要委托调用证据。

### Fixed

- 数据库列宽不再机械套用到查询 DTO；文本字段不会因命名或共享模型被误套数字规则。
- 项目显式采用 GET、默认每页 20 或其他安全口径时不再被通用基线误报；真正的契约/代码漂移仍阻断。
- 本地 Mapper XML 位于嵌套资源目录且配置 glob 不覆盖时，在启动前给出明确 B26 问题。

## [0.17.10] - 2026-08-03（框架扩展点 Bean 与容器测试闭环）

### Added

- 新增 B28：仅在兼容矩阵确认的 jh4j 父框架中，检查平台已提供的 Spring 扩展点；业务同类型 Bean 必须明确唯一选择、显式委托平台实现，避免 `NoUniqueBeanDefinitionException` 和平台审计语义丢失。
- 兼容矩阵新增 `frameworkExtensionPoints`，首批登记 MyBatis-Plus `MetaObjectHandler`、平台 Bean `metaHandlerConfig` 与必须委托的 `insertFill/updateFill`，规则不绑定客户、业务模块或表名。
- 新增框架扩展点最小 Spring 容器测试规范：真实注册平台 Bean 与业务 Bean，按接口类型解析候选；只直接实例化业务类的单元测试不再作为装配正确证据。

### Fixed

- installer 对受管文本资产统一按 LF 计算内容身份，Windows `core.autocrlf` 产生的 CRLF 不再被误判为 132 个本地冲突；真实内容改动仍保持零写入阻断和备份保护。
- 明确日期空字符串应在持久化边界归一为 `null` 后交平台 Handler 填充，禁止通过关闭数据库严格模式或逐 Service 补丁掩盖类型错误。
- README、AGENTS、CLAUDE、standards 07/14/28、规则目录和任务映射统一升级为 B1~B28。

## [0.17.9] - 2026-08-01（通用契约与运行时边界闭环）

### Added

- 新增 B27：阻断 jh4j-cloud 父 BOM 管理的运行时依赖被业务子模块显式锁版本，
  首批覆盖 EasyExcel，避免“编译通过、Spring 扫描时 ClassNotFound”。
- 统一交付 profile 固化分页默认值 `current=1,size=10,maxSize=200`，生成的
  PageDTO 同步提供默认值与最大值校验。
- `wl-api-contract` 输出数据库可证明的字符串长度和 DECIMAL 精度，并携带
  `constraintSource`，供前端表单与页面定义做精确闭环。
- `contract diff` 将默认值、字段边界、来源、枚举和数据分级等元数据纳入 C106 精确比对；
  人类可读 api.md 同步展示“边界/来源”，避免机器块正确但页面实现漂移。
- 修正运行时 OpenAPI 比对：`queryPage` 的 `current/size` 按真实 Controller 作为 POST JSON body
  字段核对，并校验 OpenAPI 可表达的长度、正则、范围与步长边界。

### Fixed

- PageDTO 的默认每页条数使用具名常量，保持 `current=1,size=10` 契约不变，同时通过真实 Maven Checkstyle `MagicNumber` 质量门。

## [0.17.8] - 2026-07-28（炼钢实战故障闭环固化）

### Added

- 新增 B26：阻断 MyBatis `@MapperScan` 通配符、泛型基础 Mapper 误注册、具体 Mapper 不可发现、XML namespace 缺失或重复。
- doctor 新增 Maven/IDEA Java target 探测；troubleshoot 增加 Nacos 403、运行时缺类、Mapper Binding、IDEA/Maven 与 RocketMQ CODE 13 专项诊断。
- `config init` 新增 `dbCluster` 参数和团队业务域推断；未知业务域 fail-closed，不再静默生成 pt 配置。

### Fixed

- datasource dataId 统一为 `datasource-${DATASOURCE}-${DB_CLUSTER}-${profile}.yml`，env-matrix、环境变量与 K8s 增加集群一致性检查。
- 生成的 bootstrap 不再默认回退 dev，环境必须由 IDEA、脚本、ConfigMap 或 CI 显式注入。
- `validate --rules` 从文档占位补为真实 CLI 规则过滤能力。

### Verification

- 新增 Mapper 正反例、集群推断/显式阻断、动态 profile、Java target 和五类启动故障诊断回归。
- 用 B26 反扫真实 `wl-produce`：炼钢模块扫描/泛型 Mapper/XML 绑定通过，存量模块的 MapperScan 通配符被准确识别。

## [0.17.7] - 2026-07-22（安装资产行尾质量门）

### Fixed

- 清理 4 处受管 Markdown 资产的行尾空格，避免业务仓首次接入后 `git diff --check` 失败。

### Verification

- 版本自检递归扫描发布包 `files/` 及根文档，阻断 Markdown、JSON、YAML、模板、XML、Java、JavaScript 行尾空白回归。

## [0.17.6] - 2026-07-22（CLI 帮助模板修正）

### Fixed

- 转义顶层帮助文本中的 `${VAR}` 示例，避免 Node 将其当作模板插值并触发 `ReferenceError`。

### Verification

- CLI 回归新增 `help` 进程级测试，验证退出码和占位符原样输出。

## [0.17.5] - 2026-07-22（华新资源服务安全门识别）

### Fixed

- B24 方法级授权门识别 jh4j-cloud `@EnableJhResourceServer` 平台启用证据，避免华新服务已启用资源服务器却被误报为缺少方法安全。
- B7/B18 租户谓词识别兼容 MyBatis `#{companyId,jdbcType=VARCHAR}` 写法，不再把显式租户条件误判为缺失。

### Verification

- 增加 `@PreAuthorize` Controller 配合 `@EnableJhResourceServer` 启动类，以及 companyId 携带 jdbcType 的回归测试；同时保留无启用证据和缺租户条件时的阻断行为。

## [0.17.4] - 2026-07-22（多模块工程环境发现修正）

### Fixed

- doctor/config doctor 可递归发现多模块工程中的 `bootstrap.yml` 与 `application.yml`，不再把服务模块配置误报为根工程缺失。
- Windows doctor 使用 `mvn.cmd` 探测 Maven，兼容 IntelliJ/独立 Maven 的标准 Windows 安装布局。
- datasource profile 识别复用多模块配置文件扫描，保留 cx/non_cx/pt 的既有判定语义。

### Verification

- 增加 `wl-produce-pl/*-service/src/main/resources` 形态的 bootstrap、端口与 doctor profile 回归。

## [0.17.3] - 2026-07-22（项目治理覆盖与安装升级链解耦）

### Fixed

- 新增未受管 `.wl-skills-bd/profile.local.json` 覆盖层：codegen 与 doctor 在受管 profile 基线上安全合并项目治理差异，避免直接修改 `profiles/*.json` 导致 manifest 漂移和后续 update 冲突。
- 本地覆盖严格校验 schemaVersion、profileId、属性白名单及软删/时间方言值；非法或跨 profile 覆盖 fail-closed。
- 新增 `profile-local.schema.json`，并验证本地覆盖文件不会破坏 installer 完整性检查。

### Verification

- 增加华新 0/4 与 DATETIME(3) 本地覆盖、错误 profileId 拒绝、installer 零漂移回归。

## [0.17.2] - 2026-07-22（治理列生成闭环与项目配置防误改）

### Fixed

- 将 `profile.softDelete` 从 DDL/B17 局部覆盖补齐为 Entity、Service、Mapper XML 全链路渲染，消除业务代码仍硬编码默认 `1/0` 的工程冲突。
- 新增治理 profile 的 fail-closed 校验，拒绝相同有效/删除值、危险列名/方言类型和当前模板不支持的 Java 字段映射。
- `rules-config.schema.json` 正式声明 `softDelete`，doctor 校验 profile、`rules.local.json` 与本地 MyBatis-Plus 运行值三点一致；仅由 Nacos 下发时明确报告待补运行证据。
- `env-port` 优先比对 env-matrix 的项目冻结端口，避免通用业务域范围误导修改已确认可用的客户配置。

### Verification

- 增加华新 `0有效/4删除 + DATETIME(3)` 的 Entity/Service/Mapper XML 渲染回归、非法 profile、doctor 三点一致性及项目冻结端口测试。
- 保留默认 `1有效/0删除 + VARCHAR(19)` 的向后兼容行为，并纳入 Java 8 真实编译夹具。

## [0.17.1] - 2026-07-21（治理列策略化：默认兜底 + 项目级覆盖）

### Changed

- **治理列从硬编码改为默认值兜底 + profile/rules 覆盖**：`IS_DELETE`、治理时间（`CREATE_DATE_TIME`/`UPDATE_DATE_TIME`）不再写死，codegen 优先读 `profile.softDelete` / `profile.auditTime`，未提供时回退到 jh4j 基线（`1有效/0删除`、`VARCHAR(19)`），完全等价历史行为。
  - `lib/codegen.js`：新增 `DEFAULT_GOVERNANCE` 常量与 `resolveGovernance(profile)` 解析器；`renderMysqlMigration` / `renderOracleMigration` / `renderMigration` 增加 `profile` 形参，治理列、注释、索引列名全部从解析结果生成。
  - 兼容性：未传 `profile` 或 `profile` 无 `softDelete`/`auditTime` 时，生成的 DDL 与 0.17.0 逐字节一致（向后兼容）。
- **B17 物理删除提示语随软删值动态变化**：`lib/be-rules.js` 的 `checkPhysicalDelete` / `checkMapperXml` / `checkUpdateDeleteWithoutWhere` 接收 `softDelete`，提示文本中的 `IS_DELETE=` 取实际删除值，不再写死 `0`。
- **`rules.local.json` 新增可选 `softDelete` 配置块**：支持 `activeValue` / `deletedValue`（均为整数，且不能相等），缺失或非法时回退默认并给出 `WLS_CONFIG` 诊断。

### Added

- `tests/governance-policy.test.js`：覆盖默认兜底、华新 `0有效/4删除`、`DATETIME(3)` 覆盖、B17 动态提示、配置校验五类场景。

## [0.17.0] - 2026-07-19（生产安全、数据治理与真实生成质量闭环）

### Added

- 新增 standards/28 与 `assurance.level=production` 契约：强制声明业务关键级别、SLO、RTO/RPO、安全、数据治理、一致性、韧性，以及威胁模型、授权评审、压测、运行手册、恢复演练、数据评审六类证据；证据不齐时 `--require-complete` 零写入。
- 字段契约新增稳定语义 ID、定义、枚举、初始值、数据分级、脱敏、日志策略、加密要求、保留期限、数据所有者和唯一事实源；状态值、初始值和敏感字段执行 fail-closed 校验。
- 新增 B24 方法安全启用检查与 B25 敏感字段 Lombok `toString` 泄漏检查；任务路由和规则目录复用同一规则事实源。
- K8s 生成补 readiness/liveness/startup 探针、优雅停机、非 root、只读根文件系统、Seccomp、能力收敛、PDB/HPA 与不可变镜像标签。
- 新增 JS 语法/冲突标记/BOM 门，并将真实 codegen 产出的 Java 主代码和测试纳入 Checkstyle、Spotless、PMD 7 验证。

### Changed

- 保持团队 Java 8、Spring Boot 2、jh4j-cloud 3 和业务子域分层为第一基线；所有新增实践均采用兼容实现，不强推高版本 JDK/Spring API。
- 生成查询统一走显式租户与有效标记 Mapper 边界；写操作继续同时约束 `ID + COMPANY_ID + IS_DELETE + REVISION`，批量命令改为去重、限量、全有或全无事务语义。
- 生成 ServiceTest 从占位/TODO 升级为可执行行为断言，覆盖成功、前置拒绝、状态迁移和整批失败，不伪造权限、并发、数据库方言或压测证据。
- 模板渲染增加稳定空白、导入排序和 AOSP 兼容格式，重复生成保持确定性并保护 `<wl-custom>` 区域。
- ArchUnit 增加 Entity 禁依赖 Mapper、Mapper 仅限 Service/Mapper 使用和业务子域无环依赖。

### Verification

- 全量 Node 契约、规则、CLI、MCP、配置、生成、回滚、完成度与 Java 8 编译回归通过。
- Java 8 真实 Maven 工程通过 ArchUnit、Checkstyle、PMD 7、SpotBugs、Spotless、JaCoCo；实际生成源码额外通过 Checkstyle、Spotless、PMD 7。
- `release:check` 继续包含完整 verify、真实 Maven 门和 `npm pack --dry-run` 发布内容审计。

## [0.16.0] - 2026-07-19（行为契约测试生成）

### Added

- 新增 `lib/test-codegen.js`：从契约 customOperations 自动生成行为契约测试场景（正常路径/前置拒绝/状态转移/batch 计数）。
- 新增 CLI `test gen/scenarios` 与 MCP `wls_be_test`（第 16 个工具），支持自然语言生成与场景清单查询。
- `ServiceTest.java.tmpl` 注入 `customTestsSection`，含 ArgumentCaptor 行为断言引导与测行为原则注释。
- be-rules 支持 `rules` 参数精准过滤（任务驱动规则子集的基础设施）。
- 补全 java-compile-fixture stub：ServiceException、ArgumentCaptor、Mockito.verify、Assertions.assertThrows、Executable。

### Changed

- `unit-test-gen` Skill 从 🟡 骨架 升级为 ✅ 已落地（落地度 9 → 10）。
- 测试原则明确：测"行为契约"（状态机/前置校验/权限/幂等），不测"代码镜像"（getter/纯转发/verify setter 调用次数），避免冗余。
- MCP 工具数 15 → 16；README/AGENTS/_registry/standards index 同步 v0.16。

### Verification

- `test-codegen.test.js`：5 组（场景矩阵/方法名/行为不镜像/确定性）。
- java-compile-fixture：标准 CRUD + 扩展（PATCH/body/none/batch/relation/export）含行为契约测试通过 Java 8 真编译。
- 全量 `npm run verify` 通过。

## [0.15.1] - 2026-07-19（使用文档与小版本发布）

- 精简并补齐 README、使用指南和 `project-context-governance` USAGE，明确“当前模块 + 命中一跳契约”的日常工作流。
- 补充 Catalog 首次配置、模块刷新、生成验证、提交 Hook 与 CI range 校验示例。
- 能力、Schema 和执行器保持 0.15.0 兼容；发布补丁版本 0.15.1。

## [0.15.0] - 2026-07-19（模块增量目录、一跳上下文与协作防污染）

### Added

- 新增 `.wl-skills-bd/catalog.config.json` 配置契约与模块/项目/上下文 JSON Schema，统一登记模块边界、契约根、源码根、负责人、上下游和提交策略。
- 新增 `catalog plan/apply/show/check`：默认必须指定当前模块，只扫描该模块根目录；其他模块复用固定快照；`--full` 仅允许显式治理任务。
- 新增项目级资源图谱：统计模块、资源、Service/Controller/Mapper、HTTP API、权限码、库集群/表、Flyway 版本与契约关系，并阻断重复身份和多写者污染。
- 新增 `context plan`：当前模块为事实入口，只加载一跳上下游快照；按任务关键词、文件数和字节预算选择上下文，输出扫描证据与 `contextHash`，不扫描关联模块源码。
- 新增模块/项目/提交规范的人读文档生成；所有生成文档带用途、受众、范围、来源、哈希、刷新命令与 `editable: false` 注释头。
- 新增 `commit validate/check/doctor`、版本受控 `.githooks/commit-msg` 和 CI range 校验方案，唯一格式为 `type(scope): 功能点-具体内容`，type/scope 单一来源于 Catalog 配置。
- 新增 `project-context-governance` Skill、standards/27，以及 `wls_be_catalog`、`wls_be_context`、`wls_be_commit` 三个 MCP 工具（12 → 15）。

### Changed

- codegen 在项目启用 Catalog 后强制执行当前模块新鲜度前置检查，并把模块/一跳快照上下文哈希纳入生成 `planHash`；旧上下文计划自动失效。
- standards/18 从不可确定执行的全角示例统一为半角 Conventional Commits 格式，同时保留团队手册要求的类型、模块、功能点和具体内容语义。
- Skills Pipeline 增加生成前“⓪ catalog/context”阶段；design/kit 仍是可选协作输入，不成为 bd 独立闭环的硬依赖。

### Safety and verification

- Catalog 写入采用预览、确认、计划哈希、写前重算、受保护环境护栏、原子写、备份和失败回滚；诊断存在硬冲突时整批零写入。
- 回归覆盖模块隔离、无隐式全量扫描、关联模块变更不影响当前模块计划、一跳快照、文档头、目录过期阻断、codegen 上下文门、全局去重、提交 range 校验和 15 个 MCP Schema。

## [0.14.0] - 2026-07-18（开发手册覆盖、原子写与数据安全闭环）

### Added

- 新增《项目开发手册》覆盖矩阵，将工程/包名、业务子域、CoreEntity/JhServiceImpl、端口、数据库集群和目录粒度追溯到 standards/contracts/templates/rules/tests；分支治理明确不属于 bd 执行范围。
- 新增业务命令 `OperationRequestDTO` 和 DDL 风险/审批/验证报告模板；无命令契约现生成 17 个产物，每个 body 命令再加一个 DTO。
- 新增 `write-guard` 与 `permission-export` 安全写内核，以及 database-safety / write-chain / 完成度突变回归。

### Changed

- Java 实现层改为手册要求的 `{rootPackage}.{module}.controller/service/mapper`；修正成本端口上限为 10399。
- PageDTO 将 `current/size` 收入 POST body 并限制 1~200；字段 `writable` 改为必须显式声明的 fail-closed 策略，状态字段不再可由通用 UpdateDTO 绕过状态机。
- 业务命令统一强类型 body，`patch.fromRequest` 强制请求字段被消费；修复 batch `id/ids`、RequestParam/body、raw List/String 和 `failedIds/failures` 漂移，补齐日期及前置条件类型校验。
- Mapper 生成 `updateAtomic/softDeleteAtomic`，在同一 SQL 中同时约束 `ID + COMPANY_ID + IS_DELETE + REVISION`并递增版本；批量命令从 2N 读写改为去重保序后 1+N 乐观写。
- MySQL 唯一索引修正为 `UNIQUE KEY`；索引引用列必须存在且不重复，唯一索引禁止包含 `IS_DELETE`以避免重复创建/删除冲突。
- ALTER 强制 `phase=expand|contract`：expand 只允许可空 add/显式 widening modify，contract 只允许带 `approvalRef` 的 drop。Flyway 版本全局唯一，已存在 migration 不可改写或 stale 删除。
- codegen/safe-fix/config init/config migrate/config fix/permissions export 统一为 preview → planHash → confirm → 写前重算 → 原子写/备份 → 复验 → 失败回滚；`pre/prod/production` 默认零写入。
- B17/B18 扩展到 Mapper `<delete>`、JDBC/native SQL、`WHERE 1=1/TRUE`、纯动态 WHERE 和写 SQL 租户谓词；doctor 增加原子租户链、乐观写和 BlockAttack 体检。
- 业务命令在真实 `@Test` 同时存在服务调用与断言/验证前保持 draft，注释、方法名或空测试不再伪造 confirmed。
- `prepublishOnly` 升级为 `release:check`，必须同时通过 Node 全量门、Java/Maven 门和 npm pack 审计。已用 `wl-skills-kit` 2.13.0 的真实 strict validator 交叉验证 confirmed/draft 语义。

## [0.13.0] - 2026-07-18（任务驱动精准路由与统一安全写链）

### Added

- 新增 standards/26、`lib/task-router.js`、CLI `task` 与只读 MCP `wls_be_task`，识别 new-service/add-api/add-field/add-business-cmd/fix-bug/refactor/audit/config-op 八类任务。
- B 规则引擎支持任务级规则子集；路由结果同时给出 Skill、Standards、规则与可执行步骤，无匹配时显式失败并保留候选评分证据。
- 任务路由、规则过滤、CLI 禁写和 MCP 闭合 Schema 纳入正式测试入口；MCP 工具数 11 → 12，standards 25 → 26。

### Changed

- 加接口、字段和业务命令统一通过 `wl-contract.json` 的 `customOperations/relations/export/fields/alter` 表达，再进入 codegen validate/plan/apply、保护区、完成度与 strict contract 闭环。
- `task` 明确为只读指挥层：CLI `task --apply` 阻断，MCP 不暴露 `apply`；目标文件仅可作为计划上下文。
- README、AGENTS、内部维护说明及包描述同步 v0.13 的独立边界和安全写语义。

### Removed

- 移除重复的正则/字符串拼接式 patch 写内核。它无法完整表达方法或字段规格，也绕过 planHash、确认、备份、幂等与失败整批回滚，不符合包内统一写操作标准。

### Verification

- 任务路由覆盖八类自然语言、无匹配、候选、规则子集与 CLI/MCP 只读边界。
- 全量 `npm run verify`、Java 8 编译夹具、跨包 strict 契约握手及 `npm pack --dry-run --ignore-scripts` 作为发布检查。

## [0.12.0] - 2026-07-18（配置分层与多环境管理 + 独立闭环与跨包契约统一）

### 重大改进 A：配置分层工程级闭环（config init/migrate/doctor/fix + troubleshoot）

从规范层（v0.11 standards/24）升级到架构层 + 工具层。任何业务项目套用同一套模式：一处声明（env-matrix）、全工程应用、一键体检、一键迁移、一键排查。

#### Added — standards/25（1 条新规范，24→25）

- **25-config-layering.md**：三层分层模型（L1 代码库占位符 / L2 环境变量 / L3 Nacos 动态）+ 4 条铁律 + env-matrix 单一事实源 + 迁移工作流 + L0~L8 体检 + troubleshoot 故障排查 + 工程闭环图

#### Added — 7 个配置模板 + env-matrix schema

- `templates/config/`：bootstrap.yml / application.yml / .env.example / k8s-configmap / k8s-secret / k8s-deployment / logback-spring.xml
- `schemas/env-matrix.schema.json`：环境差异矩阵机器契约

#### Added — 6 个核心 lib（配置引擎）

- **lib/config-layering.js**：YAML 解析（零依赖）/ 明文密码扫描 / 占位符检测 / bootstrap 识别 / K8s 清单识别 / 端口检测
- **lib/env-matrix.js**：矩阵加载 / 校验 / 客户配置提取 / 迁移差异计算 / 迁移计划（planHash）/ 应用 / 迁移报告
- **lib/config-doctor.js**：L0~L8 全链路体检（10 项）+ 可选连通性探测（TCP socket）
- **lib/config-probe.js**：DB/Redis/Nacos TCP 探测 + 地址解析
- **lib/config-init.js**：骨架生成（bootstrap/application/logback + .env.example ×5 + env-matrix + .gitignore）
- **lib/config-fix.js**：明文密码安全修复 + 复扫验证
- **lib/troubleshoot.js**：10 类故障诊断树（DB/Redis/Nacos/K8s/端口/Bean/Profile/Flyway/Feign/MQ）

#### Added — CLI + MCP

- `wl-skills-bd config init/migrate/doctor/fix` + `wl-skills-bd troubleshoot`
- MCP `wls_be_config` + `wls_be_troubleshoot`（9→11 工具）

#### Added — 测试

- `tests/config-layering.test.js`：10 组测试（明文扫描/bootstrap/env-matrix/init/doctor/fix/troubleshoot/probe/端到端）

### 重大改进 B：独立闭环与跨包契约统一

- 内置 `wl-delivery-profile.v1.json`，固定 `jh4j3-openapi3@1.0` 的标准 HTTP 操作、响应外壳、分页与 `revision` 并发约定；项目可独立安装，发现同名项目 Profile 时会做漂移校验。
- 协作产物统一为 `wl-api-contract`，带 `protocolVersion/source.profile/completion`，可与 `wl-skills-kit` 在没有 `wl-skills-design` 的情况下直接严格核对。
- 业务骨架完成度：export、关联查询及无确定性 patch 的自定义操作标记为 draft；`inspectImplementation` 同时验证 Service 已去除占位实现且 ServiceTest 存在操作证据。
- `codegen apply --require-complete` / MCP `requireComplete` 生产就绪门；draft 契约整批零写入。
- codegen 写入事务日志与失败全量恢复，覆盖源文件、状态文件、临时文件和新建目录。
- Java 8 扩展编译夹具覆盖 PATCH、body ID、无 ID 骨架、批量、关联与导出。

### Changed

- 自定义操作按 `path/body/none/batch` 生成可编译签名；前置条件改为类型安全 `Objects.equals`，批量操作限制 1000 条并采用全有或全无事务语义。
- `contract diff --strict` 同时阻断前后端 draft、未决问题、结构差异及降级文本校验 warning；legacy `api.md` 仅保留非严格兼容路径。
- MCP 与 CLI 复用相同 delivery profile、完成度证据和 strict 语义；MCP 生产写授权参数真正传入 codegen 核心。
- standards 总数 24 → 25，MCP 工具数 9 → 11。

### Verification

- 标准 CRUD 与全部扩展产物通过真实 Java 8 编译。
- 契约、协作、事务回滚、CLI、MCP、生产护栏与扩展场景均有回归测试。
- 配置分层 10 组测试覆盖 init/migrate/doctor/fix/troubleshoot/probe/端到端。
- `npm run verify`、`npm run verify:quality-maven` 与 `npm pack --dry-run --ignore-scripts` 作为发布检查。

### 工程闭环（配置分层，不是壳子）

```
config init          → 生成标准骨架（L1 占位符 + L2 .env.example + env-matrix）
       ↓
env-matrix.yml       → 声明客户差异（单一事实源）
       ↓
config migrate       → 切换客户（生成 L2 .env + K8s + 迁移报告）
       ↓
config doctor        → L0~L8 全链路体检（每项失败给"下一步查哪里"）
       ↓
config doctor --probe→ 连通性探测（DB/Redis/Nacos TCP 可达）
       ↓
config fix           → 安全修复（明文密码改占位符 + 复扫验证）
       ↓
troubleshoot "<错误>"→ 故障关键字诊断（错误码→排查步骤）
```

### Notes

- 边界：bd 不持有 Nacos 写凭据，不读 Nacos 服务端配置内容（SRE 域）；只校验 bootstrap.yml 声明的 dataId 模式合规
- 连通性探测用 TCP socket（端口可达性），不执行 SQL/PING，不持有真实凭据
- env-matrix 的 secrets 只写占位（"K8s Secret: xxx/key"），实际值在 K8s Secret/.env，不进 git
- 内置 10 类故障诊断树覆盖 mdm-service 实证的高频错误

## [0.11.0] - 2026-07-18 (稳定性与多环境护栏：定时任务/分支模型/Swagger 迁移/B20~B23)

### 重大改进：基于 mdm-service 实证反例补齐剩余事故源 + 后端多环境标准化

调研 mdm-service 实际代码发现 4 类未覆盖事故源（长锁无 watchdog、事务内 MQ/HTTP、HttpUtil 无超时、Swagger 2/3 混用）+ 巨型 Service（MdmModelService 3824 行、注入依赖过多）+ 空壳定时任务。同时把《项目开发手册》的多环境/分支/数据库集群约定固化为可执行规范，补齐后端多环境能力（对标前端 wl-skills-kit）。

### Added — 2 条新 standards（22→24）

- **23-scheduled-task.md**：定时任务规范。@Scheduled + cron 外部化、@SchedulerLock（ShedLock）多实例防重复、幂等性（增量/状态机/事件ID 去重）、超时熔断（业务超时 < 锁超时）、失败重试（≤3 次指数退避，Spring Retry）、日志监控、与事务/MQ 关系
- **24-multi-env.md**：多环境与分支模型规范。5 环境矩阵（dev/sit/uat/pre/prod）+ Nacos namespace 隔离、5 级分支（master/pre/uat/slt/dev + dev-{模块}-{工号}）、环境配置标准结构（bootstrap.yml + nacos dataId）、数据库集群归属（cx/non_cx/pt）、端口分配、配置加密（禁明文密码）、生产只读护栏、CI/CD 流水线模板

### Added — be-rules B20~B23（4 条新规则）+ B14 扩展

| 规则 | 标准 | 检测 | severity |
|---|---|---|---|
| B14（扩展）| 20 §3 | setIfAbsent + 长 TTL（>10min）缺 watchdog 续期 | error |
| B20 | 10 §7 + 22 | @Transactional 方法内调 MQ（rocketMQTemplate/kafkaTemplate/amqpTemplate）/ HTTP（HttpUtil/RestTemplate/HttpClient/WebClient）| error |
| B21 | 22 §1 | HttpUtil/RestTemplate 裸调用无 timeout | warn |
| B22 | 13 §8.2 | Swagger 2/OpenAPI 3 混用：同类 @Api+@Tag → error；纯 Swagger 2 → warn | warn |
| B23 | 02 + 19 | Service 注入依赖 > 10（巨型类信号）| warn |

### Added — contract schema + 验证

- contract schema 新增 `environment`（dev/sit/uat/pre/prod）和 `dbCluster`（cx/non_cx/pt）可选字段
- contract.js 验证新字段；buildContext 透传

### Added — 生产护栏运行时强制

- codegen.applyPlan 在 `environment=prod` 时默认阻断，返回 `production-write-guard` reason + 零写入
- 显式授权：`WL_ALLOW_PRODUCTION_WRITES=true`（CLI）或 `allowProductionWrites=true`（MCP）
- 识别优先级：contract.environment > WL_PROJECT_ENV > SPRING_PROFILES_ACTIVE > config.json > bootstrap.yml
- 新增 `detectEnvironment` / `isProductionGuardBlocked` 函数

### Added — doctor 环境体检

- 新增 `env-bootstrap` 检测项：bootstrap.yml 存在性 + profiles.active
- 新增 `env-config` 检测项：profile 白名单（dev/sit/uat/pre/prod）+ 生产授权状态
- 新增 `env-dbcluster` 检测项：datasource profile 识别 dbCluster（cx/non_cx/pt）
- 新增 `checkEnvironment` / `readBootstrapProfile` / `detectDbClusterFromDatasource` 函数

### Added — 扩展现有 standards

- **02** 业务中心×端口×数据库集群完整映射表（sale 10000-10099 cx / quality 10100-10199 cx / produce 10200-10299 cx / cost 10300-10339 cx / safe 10400-10499 non_cx / equipment 10500-10599 iot / env 10600-10699 non_cx / logistics 10700-10799 non_cx / energy 10800-10899 non_cx / mdm pt）
- **12** 数据库集群归属（cx/non_cx/pt → hx_cxdb1/hx_non_cxdb2/hx_ptdb）+ datasource profile 命名约定
- **13** §8.1 Apifox 集成最佳实践（springdoc 自动生成 OpenAPI 3 JSON，Apifox 定时同步）+ §8.2 Swagger 2/OpenAPI 3 并存策略（新代码 OpenAPI 3，存量允许保留，混用禁止）
- **18** §0 分支模型（master/pre/uat/slt/dev + dev-{模块}-{工号}）+ 合并铁律

### Added — 测试

- `codegen-production-guard.test.js`：environment 识别优先级、prod 默认阻断、显式授权、零写入全链路
- `be-rules.test.js` B20~B23 fixture（事务内 MQ/HTTP、HttpUtil 无超时、Swagger 混用、巨型 Service 注入）

### Changed

- standards 总数 22 → 24，版本 v0.10.0 → v0.11.0
- be-rules B 规则总数 19 → 23
- README 补 v0.11 能力表、稳定性与多环境护栏段、Swagger 与 Apifox 段
- AGENTS.md 加 v0.11 约束（长锁/事务内 MQ·HTTP/Swagger 选型/分支模型）
- catalog.json 补全 B20~B23 规则定义
- package.json test script 加 codegen-production-guard.test.js

### Verification

- `npm run verify`：版本/计数/Schema/规则/16 个测试套件全绿
- `be-rules.test.js`：B1~B23 全覆盖（B14 扩展 + B20~B23 新增 6 个 fixture）
- `codegen-production-guard.test.js`：生产护栏 5 个场景全绿
- `verify-version`：B 规则计数校验 19→23，standards 22→24

### Notes

- Swagger 2/OpenAPI 3 并存策略基于 mdm-service 全工程 Swagger 2 的现实：不强制迁移，新代码统一 OpenAPI 3 + Apifox 自动同步
- 生产护栏当前实现在 codegen.applyPlan 层，后续可扩展到 safe-fix.applyFixPlan 和 permissions export
- mdm-service 实证反例（MdmDataDistributeService 长 TTL 锁、saveDataBatch 事务内发 MQ、HttpUtil 无超时、MdmModelService 3824 行）均已纳入机器兜底
- 全部基于官方依据：Spring @Scheduled/ShedLock、Spring Cloud OpenFeign、Spring Retry、springdoc-openapi、Apifox、《项目开发手册》

---

## [0.10.0] - 2026-07-18 (数据安全与稳定性护栏：Redis/敏感写/限流熔断)

### 重大改进：把生产事故源从口头规范固化为机器兜底层

补齐数据库/缓存/外部调用的安全边界，避免 AI 生成代码踩 Redis OOM、分布式锁超卖、误删全表、级联雪崩等血泪事故。

### Added — 3 条新 standards（19→22）

- **20-redis-cache.md**：Key 命名（`{env}:{module}:{biz}:{id}`）、TTL 强制、Redisson RLock 分布式锁、缓存三大问题（穿透/击穿/雪崩）、大 Key 禁令、Jackson 序列化（禁 JDK）、禁用命令（KEYS \*/FLUSHDB/FLUSHALL）、Pipeline、Cache-Aside + 双删一致性
- **21-sensitive-write.md**：写操作分级（L1 自由/L2 审批/L3 双签/L4 DBA+窗口）、批量分批（≤1000）、物理删除/TRUNCATE/DROP 禁令、全表 UPDATE/DELETE 禁令、幂等键（Redis + DB 唯一索引）、跨库写（事务消息/Seata）、灰度发布（Feature Flag）、生产只读护栏、敏感操作二次确认、操作审计
- **22-resilience.md**：Feign 超时（连接 2s/读 5s）、重试（≤3 次指数退避，写操作禁重试）、熔断（CircuitBreaker 错误率/慢调用阈值）、舱壁隔离（独立线程池）、限流（Sentinel/Resilience4j）、降级（fallbackFactory 带异常）

### Added — be-rules B13~B19（机器兜底，7 条新规则）

| 规则 | 标准 | 检测 | severity |
|---|---|---|---|
| B13 | 20 | RedisTemplate set/setIfAbsent 缺 TTL | error |
| B14 | 20 | setnx/setIfAbsent 自实现锁（非 Redisson RLock）| error |
| B15 | 20 | KEYS \* / FLUSHDB / FLUSHALL | error |
| B16 | 20 | JdkSerializationRedisSerializer | warn |
| B17 | 21 | deleteBatchIds/deleteById/TRUNCATE/DROP TABLE | error |
| B18 | 21 | Mapper XML update/delete 缺 WHERE | error |
| B19 | 21 | saveBatch 显式批量 > 1000 | warn |

### Added — ops/data-safety Skill

- SKILL.md + USAGE.md：覆盖 Redis/敏感写/限流熔断的场景对照、生产护栏速查、错误码速查
- 触发词：Redis/缓存/分布式锁/批量删除/物理删/熔断/限流/Feign 超时/生产只读/二次确认

### Added — 扩展现有 standards

- **11-security-permission.md §9**：敏感操作二次确认（重置密码/批量删除/数据导出/角色权限变更/生产配置修改）
- **12-database-ddl.md §8.5**：生产 DDL/DML 敏感操作 8 阶段审批流程（申请→评审→DBA 双签→备份→窗口执行→验证→监控→回滚演练）

### Changed

- standards 总数 19 → 22，版本 v0.9.0 → v0.10.0
- be-rules B 规则总数 12 → 19
- skills 总数 10 → 11（+data-safety）
- catalog.json 补全 B13~B19 规则定义
- AGENTS.md 加 v0.10 强制约束 10/11/12（Redis/敏感写/生产护栏）
- standards/index.md 新增任务类型 I（数据安全与稳定性审计）
- be-rules.js 模块导出新检查函数，便于单元复用

### Verification

- `npm run verify`：版本/计数/Schema/规则/15 个测试套件全绿
- `be-rules.test.js`：B1~B19 全覆盖（B13~B19 新增 8 个 fixture 测试）
- `verify-version`：B 规则计数校验 12→19

### Notes

- B13~B19 当前**不在 safe-fix 自动修复白名单**（语义敏感，需人工），但全部进入 validate 检测
- 生产只读护栏当前以规范形式落地；后续可升级为 codegen/MCP 的运行时检查（识别 `environment=production`）
- 三大规范全部基于官方依据：Redis 官方、Redisson 官方、Spring Data Redis、Spring Cloud OpenFeign、Resilience4j、OWASP、Google SRE

---

## [0.9.0] - 2026-07-18 (业务命令/主从关联/ALTER/索引/导出/kit 兼容)

### 重大改进：从"单实体 CRUD 生成器"升级为"业务后端生成器"

补齐真实业务开发的四类高频场景：业务命令/状态机、主从关联、ALTER TABLE、自定义索引；同时打通前后端协议摩擦（kit api.md 兼容校验）和权限码搬运自动化。

### Added — Schema 扩展（contract.schema.json）

- `customOperations[]`：业务命令/状态机。声明 name/method/path/permission/kind（stateTransition/command/batch）、preconditions（六种操作符）、patch、requestFields；codegen 按四段式机械生成 Service 方法（校验存在→校验前置→构造 patch→updateById），Controller 生成对应 @PreAuthorize + @Operation 方法
- `relations[]`：一对多主从关联。声明 detailEntity/detailContractId/joinColumn/cascadeSoftDelete/exposeQuery；主 Controller 生成 queryXxxByParentId 接口，manifest 暴露关联契约
- `alter{}`：ALTER TABLE。声明 version/rollbackStrategy/verificationSql/operations（add/drop/modify）；codegen 生成 ALTER 迁移 SQL（不再生成 CREATE TABLE），Rollback.md 含 Expand-Contract 阶段标注
- `indexes[]`：自定义索引。声明 name/columns/unique；codegen 渲染到 migration（COMPANY_ID+IS_DELETE 联合索引仍默认生成）
- `api.permissions.export`（可选）：声明后生成 GET /export Controller + Service 骨架
- `externalId`（顶层/字段/操作/关联）：跨包稳定 ID 桥接 wl-skills-design 的 design-model.json

### Added — 协作契约扩展（collaboration.js）

- manifest 暴露 `extensionOperations`（export + customOperations）、`relations`、对应 models 与 apiConfig
- api.md 渲染扩展操作行、主从关联段
- compareManifest/compareOpenApi/comparePermissions 支持扩展操作核对
- `compareKitApiMarkdown`：核对 wl-skills-kit 风格 api.md（存在性核对 externalBasePath/详情字段/业务命令/关联实体；命名规范差异不阻断，业务命令缺失报 C405 error）
- `buildPermissionInventory` + `renderPermissionInventoryMarkdown`：把后端 5 类权限码 + export + customOperations 权限码导出为 kit `SYS_PERMISSION_INFO.md` 片段

### Added — MCP 工具（registry.js，7→9）

- `wls_be_db_preview`：只读预览契约生成的 DDL（CREATE 或 ALTER）、Expand-Contract 阶段标注与自定义索引，不写盘
- `wls_be_export_permissions`：从后端契约导出权限码为 kit SYS_PERMISSION_INFO.md 片段；默认预览，apply 必须传 confirmApply

### Added — CLI 命令

- `wl-skills-bd db preview <contract>`：只读 DDL 预览
- `wl-skills-bd permissions export <contract> --output <path>`：导出权限码
- `wl-skills-bd contract diff --kitApiMd <path>`：kit 风格 api.md 兼容校验

### Added — 规则与体检

- B5 写方法前缀扩展：识别 release/close/cancel/withdraw/convert/changeStatus/publish/archive/restore/print/send/reset/assign/transfer/lock/unlock/audit/verify（覆盖 kit api-contract 全部业务命令命名）
- doctor 新增 `contract-coverage` 检测项：扫描 CoreEntity 子类与 codegen 状态文件比对，报告无契约 Entity
- Mapper.xml 新增 `<select id="queryById">` 段（ID+租户安全查询），Mapper.java 新增 queryById 方法声明与 VO import
- Rollback.md 模板适配 ALTER 场景（变更类型 + Expand-Contract 阶段）

### Added — 示例契约

- `sale-order-master.contract.json`：完整扩展能力示例（indexes/customOperations stateTransition+command+batch/relations/export/externalId）
- `sale-order-master-alter.contract.json`：ALTER 场景示例（add+modify + 索引）

### Added — 测试

- `tests/contract-extensions.test.js`：全链路验证 indexes/customOperations/relations/export/alter/externalId + kit api.md 兼容 + 权限导出 + 确定性

### Changed

- profile `apiDefaults.export` 声明为可选（声明后 codegen 生成 export 接口）
- `license` MIT → UNLICENSED（与其他三包对齐，内部资产）
- package.json description 同步 v0.9.0 能力
- README/CHANGELOG/_registry/standards/SKILL.md/guides 同步扩展能力

### Verification

- `npm run verify`：版本/计数/Schema/规则/15 个测试套件（含 contract-extensions）
- `npm run verify:quality-maven`：Java 8 真实 Maven 生命周期
- Java 8 编译夹具：扩展模板（含 customOperations 四段式/relations/export）通过 javac 真编译

### Notes

- 字典后端不参与：字典是平台接口能力，前端 wl-skills-kit 的 dict-sync MCP 直接调用接口批量生成；后端 Entity 里字典字段就是普通 String
- 主从关联的从表用独立 contract 描述；主 contract 只声明 relations 引用，codegen 在主表生成 queryXxxByParentId 接口骨架，实际转发逻辑由业务注入从表 Service 补齐
- customOperations 的批量操作返回 `{successCount, failureCount, failedIds}` 标准结构，前端可统一处理

---

## [0.8.0] - 2026-07-18 (后端工程闭环全面升级)

### Added

- 受管资产生命周期：`init/update/diff/check/clean`、manifest、冲突零写入、覆盖前备份与安装漂移检查；
- 严格资源契约、兼容性 Profile 与 JSON Schema；契约驱动生成 14 个模板产物和 2 个前后端协作产物；
- codegen `validate/plan/apply`，SHA-256 `planHash`、显式确认、写前重算、冲突保护、备份与状态管理；
- 前端 `wl-backend-contract`、运行时 OpenAPI 3、权限清单的 `contract show/diff` 闭环；
- B1~B12 多格式报告（text/JSON/Markdown/SARIF）和规则配置/抑制证据；
- B3/B5 条件安全修复：预览、哈希确认、漂移零写入、备份、失败恢复、复扫与 FIX_BE 报告；
- 7 个 MCP 工具，严格入参 Schema、工作区路径边界、串行写调用和 CLI/MCP 单核心实现；
- JaCoCo 0.8.15 J8 类级门禁：Service 行/分支 70%/60%，Controller 行 50%；
- Node 22/24、Windows/Ubuntu CI，Java 8 真实 Maven 质量夹具与 npm 发布内容检查；
- `.editorconfig`、`.gitattributes` 和本地状态忽略规则。

### Changed

- 默认生成基线收敛为 `jh4j3-openapi3`：Java 8、Spring Boot 2、jh4j-cloud 3.1、直接 Service、显式租户、软删和 revision 乐观锁；
- Entity/CoreEntity 边界改为真实六个基础字段，`isDelete/revision` 显式声明；请求拆为 CreateDTO/UpdateDTO/PageDTO，响应拆为 VO/PageVO；
- Java 质量 Profile 在 Java 8 上真实固定 ArchUnit、Checkstyle、PMD 7、SpotBugs、Spotless 与 JaCoCo；P3C/PMD 6 隔离为非阻断 legacy profile；
- README、19 条 standards、Skill registry/pipeline、架构 ADR、规则覆盖矩阵、MCP/生成/协作指南按实际实现统一重写；
- 环境、复杂迁移、业务测试等未实现执行器的能力继续标记骨架，并移除虚构 CLI、自动备份/应用承诺和示例明文凭据；
- Node 最低版本升级到 22，发版检查必须包含完整包自检和 Java 8 真实 Maven 门禁。

### Removed

- 旧 DTO 单模板、伪 XML Maven 片段、PMD 7 与 P3C 混装配置，以及对 Springfox 批量自动迁移等不安全承诺；
- 生成链路中的 Controller→Mapper、请求租户字段、物理删除、缺 revision、DDL 自动执行/自动回滚等错误模式。

### Verification

- `npm run verify`；
- `npm run verify:quality-maven`（Java 8 / Maven 3.9.11 真实执行）；
- `npm pack --dry-run --ignore-scripts` 发布物审计。

---

## [0.7.1] - 2026-07-18 (全 Skill USAGE + README 重写 + 冗余清理)

### Fixed — README 严重滞后（停在 v0.5.0 描述）
- `README.md`：从 276 行重写到 280+ 行，反映 v0.7.0 真实能力：
  - 能力总览：18 条 → **19 条（含设计规约）**；B1~B8 → **B1~B12**；J1~J5 → **J1~J7**（加 P3C J6 + Knife4j J7）
  - 补：在线接口文档（Knife4j）/ 设计规约 / codegen-workflow 闭环 / 方法论原则（官方最佳实践 > 团队 > 存量）
  - 修正：npm 徽章 0.4.0 → 0.7.1；防胶水三层 → 四层保障

### Added — 全 10 Skill 配 USAGE.md（之前仅 4/10）
- 新增 6 个 USAGE.md：convention-audit-be / code-fix-be / api-design-be / business-doc-extract-be / db-migration / unit-test-gen
- 每个 USAGE 含：触发词 + 3 典型场景 + FAQ
- USAGE 覆盖率：4/10 → **10/10**

### Changed — USAGE 校验范围扩大
- `lint-skills.js`：USAGE 校验从 3 个 codegen 扩到**全部有 SKILL.md 的 Skill**（防未来遗漏）

### Removed — 冗余文件清理
- 删除 `docs/` 目录（3 文件 500+ 行）：analysis-report.md / env-standard-analysis.md / roadmap.md
  - 全是 v0.0.x 骨架期历史报告，内容已被 CHANGELOG/guides 完全取代且严重过时（roadmap 停在"17 条"实际已 19 条）
  - 不在 npm files（不发布但污染仓库）
  - 同源职责已由 `kit-internal/`（仓库内部）+ `files/.github/guides/`（产出）覆盖

### Changed
- 版本 0.7.0 → 0.7.1

### Notes
- 解决用户反馈：USAGE 覆盖不全 + README 过时 + docs 冗余
- 验证：`npm run verify` 全绿（含全部 10 Skill USAGE 校验）

---

## [0.7.0] - 2026-07-18 (在线接口文档标配 · OpenAPI 3 + Knife4j)

### 重大改进：API 文档从可选骨架升级为必遵标配 + 现代技术栈

参考生产项目（Knife4j+OpenAPI3 方案选型优雅），把 bd 的 13 从 47 行骨架 + Springfox 2 升级为落地 + OpenAPI 3 + Knife4j。启动后访问 /doc.html 按模块分组的中文接口文档。Springfox 2 已停更（2022 起），OpenAPI 3 是业界/官方现代标准。

### Changed — 13 规范重写（落地，技术栈升级）
- `13-api-doc-swagger.md`：47 行骨架 → 200+ 行落地
  - 技术栈：Springfox 2 → **OpenAPI 3 + Knife4j 4.4.0**（依据 Knife4j/springdoc 官方）
  - 强制度：🟡 建议 → **🔴 必遵**（接口文档是前后端契约载体）
  - 注解迁移对照表（@Api→@Tag / @ApiOperation→@Operation / @ApiModelProperty→@Schema）
  - Knife4j yml 声明式配置 + ★ 按模块分组（group-configs）+ 生产环境关闭
  - 反面教材：参考项目乱码/@Parameter 缺失/Controller 直连 Mapper

### Changed — 5 个模板迁移 OpenAPI 3（breaking change，用户确认）
- `Controller.java.tmpl`：@Api/@ApiOperation/@ApiImplicitParams/@ApiIgnore → @Tag/@Operation/@Parameters/@Parameter(hidden)
- `Entity.java.tmpl`：@ApiModel/@ApiModelProperty → @Schema
- `DTO.java.tmpl` / `PageDTO.java.tmpl` / `VO.java.tmpl`：同上
- 存量项目由 code-fix-be 辅助批量迁移

### Added — Knife4j 接入模板（J7）
- 新增 `java-quality/knife4j/`：README（接入指南）+ `knife4j-config.yml.tmpl`（按模块分组配置）
- `pom-plugins.xml` 加 Knife4j 依赖段 + 工具版本表
- `maven-snippets/README.md` 速查表加 Knife4j

### Changed — be-rules B2 兼容双注解
- B2 现在同时认 `@Operation`（OpenAPI 3 新）+ `@ApiOperation`（Springfox 2 存量兼容）
- 存量项目用旧注解不告警，新项目用新注解不告警

### Changed
- `rule-coverage.md`：加 J7 + standards/13 执行器映射
- `index.md`：13 状态 🟡骨架 → ✅落地；强制度 建议 → 必遵
- `lint-skills.js`：J7 → knife4j 目录映射
- 版本 0.6.0 → 0.7.0

### Notes
- 参考项目评估：方案选型优雅（Knife4j+OpenAPI3+yml），代码实现不健壮（跨层/乱码/参数缺），bd 学方案不照抄代码
- Apifox 同步：本轮留 roadmap（OpenAPI 3 JSON 导出能力已具备，团队 Apifox 平台就绪后做 CLI 自动同步）
- 验证：`npm run verify` 全绿

---

## [0.6.0] - 2026-07-17 (注释闭环 · 修复"规范要求 vs 模板实现"自相矛盾)

### Fixed — 🔴 核心 bug：模板零方法注释 vs 规范要求 Javadoc
之前 8 个 templates 全部缺方法 Javadoc，但 15 R24 要求"public 方法必须有 Javadoc"——AI 跟模板填空生成的代码反而违规（自己挖坑自己跳）。本次修复。

### Changed — 8 个 templates 补全合规注释（按"必要注释"原则）
- `Controller.java.tmpl`：类 Javadoc 补 @since + 职责（方法保留 @ApiOperation，不加重复 Javadoc）
- `Service.java.tmpl`：★ 每个方法补完整 Javadoc（业务规则 + @param/@return/@throws + 软删除说明）—— 业务核心，注释最重要
- `Mapper.java.tmpl`：接口方法补 @param/@return（黄山版 R24：接口方法强制）+ 常量注释
- `Entity/DTO/VO/PageDTO.java.tmpl`：类 Javadoc 补 @since + 职责说明（纯数据类字段已有 @ApiModelProperty，不重复）
- `Mapper.xml.tmpl`：补文件级注释（namespace 规则 + 三大硬约束提醒）

### Changed — 注释规范单一数据源（消除三处重复）
- `15 R23/R24`：删除正文，改为引用 `19 §9`（避免 15 R23/R24 + 19 §9 + Checkstyle 三处重复维护）
- `19 §9`：升级为权威定义，补 9.1 强制度分级表（接口/抽象强制 + 业务方法强制 + 纯数据类豁免 + Controller @ApiOperation 豁免）+ 9.3 模板已内置声明

### Added — be-rules B12（必要注释机器兜底）
- `lib/be-rules.js` 新增 B12：业务方法（save/update/delete/状态变更）+ Mapper 接口方法 缺 Javadoc → warn
- 豁免：Controller（@ApiOperation 已覆盖）、getter/setter、纯数据类字段
- 测试：2 个新用例（检出 + 不误报）全过

### Changed
- `AGENTS.md`：B1~B8 → B1~B12
- `rule-coverage.md`：B12 + 15 Javadoc 执行器更新
- 版本 0.5.1 → 0.6.0

### Notes
- "必要注释"边界（Clean Code + 黄山版平衡）：
  - 🔴 强制：类 Javadoc / 接口方法 / 复杂业务方法
  - 🟡 建议：普通 public 方法（签名自解释可豁免）/ Controller（@ApiOperation 已说明）
  - ⚪ 豁免：getter/setter / 纯数据类字段（用 @ApiModelProperty）
- 解决用户反馈："规范说了但模板没做"的自相矛盾；现在 codegen 读模板填空即合规

---

## [0.5.1] - 2026-07-17 (一致性修正 + codegen 闭环权威文档)

### Fixed — registry/pipeline 状态滞后（v0.4~v0.5 补厚后状态未同步）
- `_registry.md`：6 个 Skill 状态 🟡骨架 → ✅落地（entity/service/mapper-codegen + convention-audit-be + code-fix-be + standard-env-config-be）；补落地度统计行
- `_pipeline.md`：标题 v0.0.1 → v0.1；阶段总览补 api.md 唯一输入 + ⑧⑨ 计数同步 19 条；④ 团队基线无独立接口澄清；③④⑤ 加 templates/self_check 机制；⑧ 执行器清单补全（J1~J6）；⑨ 复扫闭环细化

### Added — codegen 闭环权威文档
- 新增 `guides/codegen-workflow.md`：定义三个闭环
  - **闭环一·生成顺序**：api.md → ②~⑦（8 阶段严格不跳级）+ 一个菜单 14 文件清单 + 每阶段防胶水机制
  - **闭环二·验证**：三层兜底（生成后 validate B1~B11 → 全量审计 19 条+J1~J6 → CI mvn verify）+ 19 规范×7 执行器覆盖矩阵
  - **闭环三·修复**：code-fix-be 强制复扫流程 + 复扫报告格式 + 修复对照表 + 修复禁区
- copilot-instructions 主入口加"生成代码必读"段，引用闭环文档

### Changed
- 版本 0.5.0 → 0.5.1

### Notes
- 解决用户反馈：明确"生成顺序/如何验证/如何修复"三闭环，让 codegen 不再是零散动作而是确定流程
- 一致性：registry 状态与各 SKILL.md frontmatter 严格对齐（lint-skills 已校验，未来保持）

---

## [0.5.0] - 2026-07-17 (设计规约 + 社区最佳实践闭环)

### 重大改进：从"语法级"升级到"设计级"代码质量管控

补齐代码质量第二根支柱——社区最佳实践 + 设计原则。解决 bd 只能查出语法问题（SELECT *、缺注解），查不出设计问题（上帝类、长方法、过度设计）的洼地。这是"生成代码能维护 vs 能用"的分水岭。

### Added — P0-A 设计规约（新章节，依据黄山版第七章 + SOLID + Clean Code + Refactoring）
- 新增 `standards/19-design.md`（260 行）：
  - 三大设计总则：YAGNI / KISS / DRY（黄山版第七章）
  - SOLID 五原则（含生成代码应用示例 + mdm-service 3373 行上帝类反面）
  - 长度红线：方法≤50行 / 类≤500行 / 圈复杂度≤10 / 参数≤5（be-rules B9/B10/B11 兜底）
  - 何时抽象/封装：三次法则 + 封装决策表（解决"该不该封装"高频疑问）
  - 设计模式适用清单：策略/模板方法/建造者等"何时用"（非罗列 23 种）
  - 反模式清单：上帝类/长方法/霰弹式修改/Feature Envy/过度设计
  - 方法/类设计规范 + 注释设计（与 15 联动）
  - AI 生成代码检查清单（10 项）

### Added — P0-B 阿里 P3C 规则集（J6 · 社区最佳实践机器卡控）
- 新增 `pmd/ali-p3c-ruleset.xml`：引用 `com.alibaba.p3c:p3c-pmd:2.1.1`（黄山版 54 条规则）
  - 覆盖 10 个规则集：ali-naming/ali-constant/ali-oop/ali-set/ali-concurrent/ali-flowcontrol/ali-exception/ali-comment/ali-other/ali-orm
  - 设计级补充：ExcessiveMethodLength(80) / ExcessiveParameterList(5) / CyclomaticComplexity(10) / ExcessiveClassLength(500) / GodClass
- 更新 `pmd/README.md`：两套规则集并存（PMD 官方 + P3C）+ 54 条分类速查
- 更新 `maven-snippets/pom-plugins.xml`：PMD 段加 p3c-pmd 依赖 + 双 ruleset 配置

### Added — P1 be-rules 扩 B9/B10/B11（设计级机器兜底，19 §3）
- `lib/be-rules.js` 新增 3 条规则（对所有 .java 触发）：
  - B9 类长度 >500 行（error，上帝类检测）
  - B10 方法长度 >80 行（warn/error）
  - B11 圈复杂度 >10（warn/error）
- 测试覆盖：4 个新用例（B9 检出+不误报 / B10 / B11）全过
- ★ 实战验证：对 mdm-service 跑出 B9 命中 2 个上帝类 + B10 命中 11 个长方法 + B11 命中 25 个高复杂度方法（含 MdmModelService 3373 行、saveModel 129 行/复杂度 17）

### Added — P1 Javadoc 规范（15 R23/R24 + Checkstyle）
- `15-code-quality.md` 新增 R23（类 Javadoc @author）/ R24（public 方法 Javadoc @param/@return/@throws）
- `checkstyle.xml` 加 JavadocType + JavadocMethod 检查

### Changed
- `rule-coverage.md`：新增 J6（P3C）+ B9/B10/B11 + 19 设计规约映射
- `index.md`：18→19 条；任务类型 E 审计必读含 19
- `copilot-instructions.md`：版本同步 v0.5.0 + 19 条
- `lint-skills.js`：J6→pmd 目录映射
- 版本 0.4.2 → 0.5.0

### Notes
- 代码质量双支柱完整：① 团队规范（02~18 语法/分层）② 社区最佳实践 + 设计（19 + P3C）
- 执行器覆盖：be-rules B9/B10/B11（regex 即时）+ Checkstyle Javadoc + P3C J6（CI 硬卡）
- 验证：`npm run verify` 全绿；11 个 be-rules 测试全过；mdm-service 实战命中上帝类/长方法/高复杂度
- 后续可选：14 单测骨架补厚 / SKILL.md 全部补厚 / MCP 扩 db-migration 工具

---

## [0.4.2] - 2026-07-17 (规范方法论修正 · 官方/社区最佳实践为基线)

### 重大修正：纠正"对齐存量代码"的方法论错误

之前 v0.4/v0.4.1 把 mdm-service（AI 生成的存量代码）当"权威基线"对齐，是本末倒置——存量代码有多租户硬编码"1"、SQL 注入、上帝类(3373行)、漏事务+混Feign 等严重缺陷。规范应高于存量代码。本次改为以**官方/社区最佳实践**为唯一基线，mdm-service 的缺陷明确标注为**反面教材**。

### Changed — 5 条规范依据权威来源重写
- `11-security`：依据 **MyBatis-Plus 官方多租户(TenantLineHandler 插件)** 重写 COMPANY_ID 部分；**明确禁止硬编码**（mdm-service 硬编码"1"致多租户失效，标注为反面教材）
- `10-transaction`：依据 **Spring 官方文档**（已核实 self-invocation/方法可见性/Propagation）；标注 mdm-service 漏事务+混Feign 反面
- `08-exception`：依据 **Effective Java(异常章节) + Spring @ControllerAdvice**；标注 dingtalk 22 处 RuntimeException 反面
- `09-logging`：依据 **SLF4J 官方(参数化日志) + OWASP 日志安全**
- `01-toolchain`：改为团队 jh4j-cloud 技术栈要求（非对齐存量项目）

### Changed — 清理"倒推/对齐存量代码"的错误指示（方法论）
- `_registry.md` / `guides/usage.md` / `guides/architecture.md`：删"按 mdm-service 真实代码风格倒推/为准"
- `templates/README.md`：模板来源改为"官方/社区最佳实践 + 团队 standards"
- `04/05/06` 标题：去"基于 mdm-service 真实代码"，改"依据 Spring/MyBatis-Plus 官方"
- `02/03`：基线措辞改 jh4j-cloud 体系 + Java 官方约定
- `api-design-be/SKILL.md`：按 Spring MVC 官方 RESTful 约定生成（非存量风格）
- `copilot-instructions.md`：新增方法论原则段——不对齐存量项目，存量偏离应整改

### Changed
- `verify-version.js`：README 徽章正则兼容新格式
- 版本 0.4.1 → 0.4.2

### Notes
- 修正后规范层方法论：官方/社区最佳实践 > 团队 standards > 存量代码（存量仅作反面教材或整改对象）
- 验证：`npm run verify` 全绿；危险措辞 grep 清零

---

## [0.4.1] - 2026-07-17 (5 条必遵规范骨架补厚)

### 重大改进：规范层从 11 落地/7 骨架 → 16 落地/2 骨架（建议级）

解决"🔴 必遵却只有 40-60 行骨架"的自相矛盾。5 条必遵规范全部补厚到落地深度，每条含决策表/模板/正反例，并对齐 mdm-service 真实代码。

### Changed — 5 条必遵规范补厚
- `01-toolchain`：35→70 行。补数据库类型探测决策表(Oracle/MySQL) + 7 项检测清单 + doctor 联动
- `08-exception`：47→130 行。补 ServiceAssert 全方法(isNotNull/isNull/isTrue/hasText，对齐 mdm-service 233 处用法) + 业务码字典分段 + ServiceException 模板 + 全局 Advice 完整版 + 正反例
- `09-logging`：40→110 行。补脱敏正则表(手机/身份证/银行卡) + traceId/MDC 复制 + 级别决策表 + 大字段截断
- `10-transaction`：60→140 行。补回滚矩阵(checked/RuntimeException) + 传播行为场景表(REQUIRED/REQUIRES_NEW) + self-injection 三方案 + 5 个禁止陷阱(Feign/MQ/自调用/吞异常/长事务) + 对齐 mdm-service 76 处真实写法
- `11-security`：43→130 行。补权限码同步流程 + COMPANY_ID 完整模板(对齐 29 处真实 BaseColumns) + 越权检查清单 + 公开接口规范 + 正反例

### Changed — 治理同步
- `standards/index.md`：01/08/09/10/11 状态 🟡骨架 → ✅已落地；主题描述更新
- `copilot-instructions.md`：版本同步 v0.4.1
- 版本 0.4.0 → 0.4.1

### Notes
- 规范层成熟度：18 条中 16 条已落地（仅 13 Swagger / 14 单测为🟡建议级骨架）
- 核心链路"架构→命名→各层→DDL→质量→性能→漏洞→异常→日志→事务→安全→提交"全部落地
- 验证：`npm run verify` 全绿

---

## [0.4.0] - 2026-07-17 (codegen SKILL 补厚落地)

### 重大改进：3 个 codegen Skill 从骨架升级到落地深度

解决 codegen SKILL.md 过薄（56~83 行）导致 AI 生成时缺乏执行步骤/边界用例/正反例的问题。对标 wl-skills-kit 的 SKILL.md（平均 200+ 行）+ USAGE.md（12 个）。

### Changed — SKILL.md 补厚（56→150+ 行）
- `entity-codegen/SKILL.md`：补完整执行步骤（5步）、字段类型映射表、占位符填空规则、DTO 校验生成规则、边界用例（树形/金额/富文本/枚举/时间范围）、正反例对照
- `service-codegen/SKILL.md`：补执行步骤（4步）、CRUD 5 方法模板展开、状态变更四段式、软删除实现、权限码命名速查、validate 自检对照、边界用例（批量/树形/联表/状态机）、正反例
- `mapper-xml-gen/SKILL.md`：补执行步骤（4步）、BaseColumns 生成规则、动态查询类型表、Oracle vs MySQL 差异表、foreach 批量、validate 自检对照、边界用例（联表/动态排序/IN/大字段）、正反例
- 三个 SKILL status 🟡骨架 → ✅已落地

### Added — 3 个 USAGE.md（执行细节，对标 kit 12 个）
- `entity-codegen/USAGE.md`：4 典型场景（标准CRUD/树形/金额/仅补VO）+ 占位符填空示例 + FAQ
- `service-codegen/USAGE.md`：4 典型场景（标准CRUD/状态变更/批量导入/联表详情）+ 权限码速查 + validate 对照 + FAQ
- `mapper-xml-gen/USAGE.md`：4 典型场景（分页/联表/批量IN/简单lambdaQuery）+ Oracle/MySQL 速查 + validate 对照 + FAQ

### Changed — 自检
- `lint-skills.js`：新增 core codegen Skill 必须配 USAGE.md 校验（entity/service/mapper）
- 版本 0.3.1 → 0.4.0

### Notes
- codegen 质量三层保障强化：① SKILL.md 有执行步骤指引 ② USAGE.md 有典型场景 + FAQ ③ templates 填空 + validate 自检
- 验证：`npm run verify` 全绿（含 USAGE.md 存在性校验）

---

## [0.3.1] - 2026-07-17 (多编辑器适配)

### Added — 全编辑器 MCP 接入（对标 wl-skills-kit）
- `files/.cursor/mcp.json`：Cursor 编辑器 MCP 配置（mcpServers 格式）
- `files/.vscode/mcp.json`：VS Code 编辑器 MCP 配置（servers + type:stdio 格式）
- `files/.kiro/settings/mcp.json`：Kiro 编辑器 MCP 配置
- init 后三套配置自动释放到业务工程根目录，各编辑器自动发现并启动 MCP server

### Changed — 指令文件同步
- `copilot-instructions.md`：第 6 节多编辑器适配从"待物化"改为"已物化"表格（6 编辑器）；补 MCP 3 工具说明；第 7 节阶段说明更新到 v0.3.1（18 标准/J1~J5/模板/复扫闭环全落地）
- `CLAUDE.md`："17 条"→"18 条"
- `AGENTS.md`：技术栈速查补 templates/validate/java-quality
- `verify-version.js`：新增三套编辑器 mcp.json 存在性 + JSON 合法性 + server 路径校验
- 版本 0.3.0 → 0.3.1

### Notes
- 编辑器覆盖：GitHub Copilot / Cursor / VS Code / Kiro / Claude Code / 通用 Agents 六端
- 验证：`npm run verify` 含多编辑器配置校验

---

## [0.3.0] - 2026-07-17 (P2 落地 · MCP 工具层 + Java 工具链补全 + 提交规范强制)

### 重大改进：Java 检查工具链完整 + AI 对话内可确定性调用

补齐 J3/J4/J5（PMD/SpotBugs/Spotless），Java 检查工具从 2 个到 5 个全覆盖；MCP 让 AI 在对话内直接调 validate/standards/templates；git hook 强制提交规范。

### Added — P2-A MCP 工具层（对标 kit/mcp）
- `mcp/server.js`：MCP 协议实现（stdio + JSON-RPC 2.0），3 个工具注册
- `mcp/registry.js`：工具注册中心（单一数据源）
- `mcp/tools/beRulesTools.js`：包装 lib/be-rules，暴露 wls_be_validate
- `mcp/schema-validator.js`：工具入参 JSON Schema 校验
- `.mcp.json`：编辑器接入配置
- 3 工具：`wls_be_validate`（扫 B1~B8）/ `wls_be_standards`（查 18 条规范）/ `wls_be_templates`（查 8 个代码模板）

### Added — P2-B Git Hook 强制提交规范
- `commitlint.config.js`：commitlint 配置（type-enum 9 种 + 格式校验）
- `files/.github/git-hooks/`：commit-msg hook + README，业务工程可一键接入
- 18-git-commit 从"文字规范"升级为"hook 强制卡控"

### Added — P2-C PMD/SpotBugs/Spotless（J3/J4/J5 补全）
- `java-quality/pmd/pmd-ruleset.xml`：性能+漏洞+质量规则集（J3）
- `java-quality/spotbugs/spotbugs-exclude.xml`：字节码分析 + 排除生成代码（J4）
- `java-quality/spotless/`：格式统一（google-java-format AOSP）（J5）
- 各含 README 接入指引；Java 检查工具链 J1~J5 全覆盖

### Changed
- verify-version.js 增 MCP 工具数 + 模板完整性 + mcp/ 纳入 files 校验
- test script 纳入 mcp-registry.test.js
- rule-coverage.md：J3/J4/J5 状态从"待落地"→"已落地"
- package.json 0.2.0 → 0.3.0；files 加 mcp；keywords 加 pmd/spotbugs/spotless/mcp

### Notes
- 验证：`npm run verify` 全绿（version + lint + test 含 MCP 用例）
- Java 检查工具链完整度：ArchUnit(J1) + Checkstyle(J2) + PMD(J3) + SpotBugs(J4) + Spotless(J5) + be-rules(regex B1~B8)，对标 kit 的 ESLint，但体现 Java 多元工具链
- 提交规范双保险：18-git-commit.md（人读）+ commit-msg hook（机强制）

---

## [0.2.0] - 2026-07-17 (P1 落地 · 引擎可用 + 闭环可验证)

### 重大改进：从"引擎孤岛"到"业务工程可用 + 闭环可验证"

解决三个根本缺陷：① be-rules 引擎无入口（孤岛）② codegen 无标准答案（自由发挥→胶水代码）③ 修复无复扫（改完不知对不对）。

### Added — P1-A Java 代码模板（堵胶水代码源头）
- `files/.github/templates/` 8 个标准骨架：Entity/DTO/PageDTO/VO/Controller/Service/Mapper.java/Mapper.xml + README
- 对标 kit 的 templates/(45个)，物化团队基线(CoreEntity/JhServiceImpl/@PreAuthorize/@Transactional/软删/BaseColumns)
- 占位符填空机制：codegen Skill 读模板替换，非从零发挥

### Added — P1-B CLI validate（引擎对业务工程可用）
- `bin/wl-skills-bd.js` 新增 validate 命令：接 lib/be-rules.js，B1~B8 全跑，按规则分组输出，有 error 非零退出（CI 可阻断）
- 新增 doctor 命令：工具链 + java-quality 接入体检
- ★ 实测对 mdm-service 跑出 195 项（162 error + 33 warn），精准定位文件:行号，证明引擎非孤岛

### Added — P1-C/D 复扫闭环（对标 kit/code-fix）
- `convention-audit-be` 加 --quick 复扫模式 + 前后对比矩阵（仅查上次偏差，省 90% token）
- `code-fix-be` 落地强制复扫闭环（"不可跳过"硬约束）：修复后必须跑 validate，输出 error:0/变化矩阵
- 审计→修复→复扫 链条闭合

### Changed — codegen 三 SKILL 引用 templates
- entity-codegen / service-codegen / mapper-xml-gen：生成方式从"自由发挥"改为"读模板填空"
- 完成摘要加"生成后自检 wl-skills-bd validate"约束

### Changed
- package.json/README/bin/index 版本 0.1.0 → 0.2.0
- convention-audit-be / code-fix-be status 🟡骨架 → 🟡落地

### Notes
- 验证：`npm run verify` 全绿；validate 对真实 mdm-service 跑出 195 项
- 防"意大利面条代码"三层保障：① codegen 读模板填空 ② validate 生成后自检 ③ Checkstyle+ArchUnit CI 卡控
- 待续 P2：MCP wrapper / PMD+SpotBugs / SKILL.md 补厚

---

## [0.1.0] - 2026-07-17 (架构完善 · 自检闭环 + Java 质量执行器)

### 重大改进：从"纯骨架"升级为"可自检、可机器卡控"

解决两个根本缺陷：① 发版靠人眼（脚本全 echo）② 审计非确定性（文字清单无执行器）。对标 `wl-skills-kit` v2.12.6 的成熟架构，适配 Java 后端工具生态。

### Added — L0 自检层（对标 kit/scripts）
- `scripts/verify-version.js`：版本 + standards 计数(18) + skills 计数(10) + npm files 数组交叉校验（对标 kit/verify-version.js）
- `scripts/lint-skills.js`：SKILL.md Pre-flight/standards 引用/路径存在/行数/规则覆盖矩阵校验（对标 kit/lint-skills.js）
- `tests/be-rules.test.js` + `tests/verify-version.test.js`：执行器回归测试（对标 kit/tests）
- `package.json` 补 `verify`/`release:check`/`prepublishOnly` —— 发版前强制全量自检，杜绝漂移

### Added — L1 执行器层（防胶水代码核心）
- `lib/be-rules.js`：后端确定性规则引擎 B1~B8（正则/行级），对标 kit/ast-rules.js。覆盖：Controller 缺 @PreAuthorize(B1)、缺 @ApiOperation(B2)、SELECT *(B3)、${}注入(B4)、缺 @Transactional(B5)、目录文件数(B6)、缺 COMPANY_ID(B7)、裸 RuntimeException(B8)

### Added — L2 Java 质量规则集（机器确定性卡控，Java 生态）
- `files/.github/java-quality/archunit/`：ArchUnit 分层规则测试模板（J1）—— 把 standards/02"禁止跨层"从文字变成 CI 硬卡控
- `files/.github/java-quality/checkstyle/`：Checkstyle 规则集 checkstyle.xml（J2）—— standards/03/15 物化
- `files/.github/java-quality/maven-snippets/`：5 工具一键接入 pom 片段
- `files/.github/java-quality/README.md`：工具映射 + 三场景分工（IDE/CI/AI）

### Added — 治理基线
- `kit-internal/architecture.md`：三层职责 ADR（对标 kit/architecture.md）
- `kit-internal/rule-coverage.md`：规则覆盖矩阵（对标 kit/rule-coverage.md）—— 治理规则：阻断约定必须有 J*/regex 执行器兜底，lint-skills 自动校验

### Changed
- `package.json`：0.0.5 → 0.1.0；补 scripts；files 数组加 `lib`；keywords 加 checkstyle/archunit
- `bin/wl-skills-bd.js` / `README.md` / `standards/index.md`：版本同步 0.1.0
- `standard-env-config-be/SKILL.md`：Pre-flight 补 standards/01 引用

### Notes
- 工具映射：Checkstyle(命名/风格) + PMD(静态分析,P2) + SpotBugs(字节码,P2) + ArchUnit(架构分层) + Spotless(格式,P3)。对标 kit 的 ESLint，但体现 Java 多元工具链
- 三场景分工：IDE(实时) / Maven CI(build failure) / AI 审计(be-rules 即时跑)
- P0(自检) + P1(ArchUnit/Checkstyle/be-rules) 已闭环；P2(PMD/SpotBugs) + P3(Spotless) + SKILL.md 补厚 留后续逐个细化
- 验证：`npm run verify` 全绿（version + lint + test 三关）

---

## [0.0.5] - 2026-07-17 (团队开发要求闭环)

### Added

- `standards/12-database-ddl.md` 新增 §0.5「数据库物理库归属」：三大库(hx_cxdb1/hx_non_cxdb2/hx_ptdb)+三用户(cxuser/nonuser/ptuser)+业务模块落库映射表+MDM Oracle 特例+db-migration 选库决策（Pre-flight 必填）。对齐手册§"数据库划分"，闭环建表选库
- `standards/02-project-structure.md` 新增「业务中心 × 工程包名映射」：sale/quality/produce/cost/safe/mdm 的工程名↔根包↔前端工程映射 + 工程目录角色(wl-apis/wl-common)+构建顺序+AI 包名校验约束。对齐手册§"工程及包名称约定""工程目录具体划分"，闭环新建工程包名生成
- `skills/ops/standard-env-config-be/SKILL.md` 新增「业务模块端口段分配」：10000~10899 段位表+端口冲突校验+MDM 待登记段。对齐手册§"业务模块端口划分"，闭环环境配置防冲突

### Changed

- `standards/index.md`：12 / 02 主题描述扩充；任务类型 D（db-migration）必读含 12 物理库归属；版本 v0.0.4 → v0.0.5

### Notes

- 闭环目标：后端代码生成（建表选库 / 新建工程包名 / 环境端口）不再偏离团队开发要求
- 不纳入范围：分支规范/合并链（由团队 Git 规范卡控）；Code Review/错误码字典/接口版本化（共同盲区，后续）
- 零代码副作用：仅 standards + skill markdown 变更

---

## [0.0.4] - 2026-07-17 (编码层规范对齐手册)

### Added

- 新增 `standards/18-git-commit.md`：Git 提交信息规范（类型code + 模块名 + 功能点 + 具体内容），对齐《项目开发手册》§"代码提交"。仅约束提交信息，不含分支策略
- `standards/02-project-structure.md` 新增"单目录文件 ≤20、10 以内最佳"粒度红线（对齐手册§"业务服务目录划分"），并纳入 `convention-audit-be` 计数

### Changed

- `standards/index.md`：17 → **18** 条清单；任务类型 E（审计）必读范围含 18；门控示例同步
- 版本 v0.0.2 → v0.0.4

### Notes

- 范围界定：本次只补手册中**编码层**（建目录/文件/命名/代码写法/提交）的要求；分支规范、工程包名映射表、端口划分、构建顺序、物理库划分等**工程治理/运维**类不纳入 standards，由团队其他渠道卡控
- 零代码副作用：仅 standards markdown 变更，不碰任何业务工程
- 编码层核对结论：wl-skills-bd 在命名(03)/代码写法(04~07)/分层(02) 上与手册一致且更细，本次仅补齐"提交规范"与"单目录粒度"两处缺口

---

## [0.0.3] - 2026-07-12 (骨架增强 · 环境标准化)

### Added

- 新增横切 ops Skill `standard-env-config-be`（后端环境标准化）：bootstrap.yml 占位符检测 + K8s 四环境清单对齐 + 本地启动模板，与前端 `wl-skills-kit/standard-env-config` 职责对称、对象不同
- 新增 `docs/env-standard-analysis.md` 需求基线：通用性证据（archetype 同源三方对比）、华新 Profile、晋升梯队模板、PoC 验收路径
- 核心技能数 9 → **10**，注册进 `_registry.md` / `_pipeline.md`（标为横切 ops）/ `_best-practices.md`（场景 7）

### Notes

- 不碰 Nacos 内配置 / Dockerfile / CI / 业务代码，能力边界明确
- 当前为骨架：SKILL.md + USAGE.md 落地，CLI `standard-env` 子命令与 MCP 待 0.2.x

---

## [0.0.1] - 2026-05-14 (骨架初始化)

### Added

- 仓库骨架建立：`files/.github/{standards,skills,guides,reports}` + `kit-internal/` + `docs/` + `bin/`
- README.md（详尽版）：阐明定位、与 `wl-skills-kit` / `wl-skills-ui` 的关系、L1–L7 路线图、后端 Pipeline、Skill 蓝图、技术栈基线、共性 vs 团队规范分离原则
- 14 条后端 standards 占位（其中 6 条核心已落地内容，其余为骨架待填）
- 9 个核心 Skill 占位骨架（api-design-be / service-codegen / entity-codegen / mapper-xml-gen / convention-audit-be / business-doc-extract-be / db-migration / unit-test-gen / code-fix-be）
- `_registry.md` / `_pipeline.md` / `_best-practices.md` 三件套（与 kit 对齐）
- `copilot-instructions.md` 多编辑器主入口
- 分析报告：`docs/analysis-report.md` 详细记录三仓库扫描结论与建议

### Notes

- 当前为 **骨架版**：可作为团队共建基线，所有 Skill 的 Pre-flight / 执行细节 / 模板需在后续 0.1.x → 0.2.x 逐步补齐
- 基线项目参考：`mdm-service`（hx_test 分支，jh4j-cloud 3.1.0 + MyBatis-Plus + Oracle）
- 外部参考（不集成）：`CLAUDE规范文档/后端`（HZERO 体系）；共性已抽到 standards，差异性留给团队基线

[0.12.0]: about:blank
[0.11.0]: about:blank
[0.10.0]: about:blank
[0.9.0]: about:blank
[0.8.0]: about:blank
[0.7.1]: about:blank
[0.7.0]: about:blank
[0.6.0]: about:blank
[0.5.1]: about:blank
[0.5.0]: about:blank
[0.4.2]: about:blank
[0.4.1]: about:blank
[0.4.0]: about:blank
[0.3.1]: about:blank
[0.3.0]: about:blank
[0.2.0]: about:blank
[0.1.0]: about:blank
[0.0.5]: about:blank
[0.0.4]: about:blank
[0.0.3]: about:blank
[0.0.2]: about:blank
[0.0.1]: about:blank
