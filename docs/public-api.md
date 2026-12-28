# BD 公开 API 与执行边界

本包是独立的 Java 后端工具包。harness 或客户端可通过公开协议调度，退出宿主后仍可直接使用原 CLI/MCP 与同一项目回执。安装、路由、工具调用与业务验证是不同证据，不能互相替代。

## 复核一次调用

查当前验证状态用 `wl-skills-bd status --run-id <任务编号> --json`。复查历史时再加 `--event-id <事件编号>`。MCP 使用 `wls_be_task`，传 `mode=status`、原 `runId` 和 `eventId`。计划编号见任务的 `eventId`，执行编号见工具记录的 `eventId`。响应超出预算时沿用 `response.nextCursor` 在同一服务中取后续内容。

`historyOnly: true` 表示单条历史证据，未复查当前文件。任务、事件和包必须对应。Java 工程仅有项目入口时，按实际入口版本选择 CLI 即可，无需为诊断新增 npm 工程。

### 原生项目证据

Robot 审计任务的当前状态另有 `projectAudit`。它只汇总同一次计划下的项目工具回执。切换预设、修改输入，或在 `contracts/system` 中增删契约后，请重新判定。历史事件保留原样。

| 字段 | 可证明的范围 |
|---|---|
| `permissions`、`contracts` | 项目适配器的权限、公开及内部路径策略，和实际检查过的 HTTP 契约。缺少端点或路由声明、响应预设存在冲突、输入范围不稳定时，无法确认通过。 |
| `semantic`、`scope`、`gate` | 项目语义审核、输入稳定性、整组项目静态检查。原始 B 规则失败仍独立显示。 |
| `buildReports` | 检测到原生构建脚本时，双向核对 Maven 报告与本轮适配器记录的 Java、POM 和质量配置清单，比较日志中的模块测试总数、Surefire 和 Failsafe 实际用例与最终摘要。若 Maven 或质量检查已报告失败，即使构建提前中止、尚无最终摘要，仍显示 `failed`。计划前、顺序异常或输入不符的报告标为 `stale`，内容冲突为 `inconsistent`，一致为 `consistent`。 |
| `contractTests` | 将有路由的 HTTP 契约与同模块的 `target/test-classes` 副本、Java 测试源码、Maven 套件和 JUnit 用例逐一关联。当前识别 Robot 的单项 `verifyContract(load(...))` 和批量 `List.of(...)` 两种 MVC 测试写法。仅有同数量的其他用例、没有资源副本或无法确认加载方式时为 `unverified`。副本内容不符时为 `inconsistent`。 |
| `matchedContracts`、`contractCount`、`contractIssue` | 完成匹配后给出覆盖数和 HTTP 契约总数。可定位时返回首个待核对的源契约路径，方便比对同模块的副本和测试报告。导航种子等没有路由的文件单独验收。 |
| `runtimeAuthorization`、`buildExecution` | 实际授权和本次完整构建执行仍待独立验证。项目报告没有绑定任务编号，文件一致性不能代替完整的项目门禁、制品或 CI 验收。 |

如果静态契约通过但 HTTP 契约测试待核验，请先检查 `contractIssue` 对应的测试副本和 JUnit 方法，再按项目要求重跑 `scripts/verify.sh`。核对过程只读，单份资料上限 2 MiB，累计 16 MiB。超出读取范围时保留待核验状态。

## 分页请求与响应核对

项目测试或浏览器回调可以直接调用 npm 包的 `contract.validateHttpExchange`。从预期操作取得 `route`，再独立传入同一笔网络记录中的请求与响应。不要用观察到的请求反推预期路径，否则客户端调错了接口也难以发现。

```js
const { contract } = require("@agile-team/wl-skills-bd");
const users = require("./contracts/system/users.json");

// 在本地测试的网络回调中调用。request.url 可为完整 URL 或含查询串的绝对路径。
function checkUsers(request, response) {
  const result = contract.validateHttpExchange({
    contract: users,
    route: { method: "GET", path: "/sys/users" },
    expected: { params: { page: 2, pageSize: 10, keyword: "组别" }, rowKey: "id" },
    request: { method: request.method, url: request.url },
    response: { status: response.status, body: response.body }, // 已解析的 JSON
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result;
}
```

若浏览器请求带网关前缀，如 `/api/sys/users`，在调用参数中另传 `basePath: "/api"`。工具只比对路径和查询参数，不推测前缀或验证主机身份。

| 预期操作 | 核对内容 |
|---|---|
| Robot `contracts/system` v1 的静态 GET 分页路由 | 根据唯一的查询模型核对显式 `page/pageSize`、筛选参数与整数类型。依照契约核对成功码、`data.list/total/page/pageSize`、行字段类型，以及整份响应中禁止返回的字段。 |
| BD `collaboration.buildManifest` 生成的 `wl-api-contract` 1.0 | 使用 `operations.page` 的 `method` 和 `externalPath` 作为预期。把实际 POST JSON 对象放入 `request.body`，按清单检查页码、页容量上限、成功码、列表与总数路径及行字段类型。若响应回传页码或页容量，逐项核对。 |

两种模式都要求显式发送分页值，以便对照实际翻页。返回的记录数不能超过页容量，非空页的最后一行不能超过总数。仅针对声明的列表结构检查，允许未声明必填的行字段缺省。带路径变量的端点、模型指向不明确或没有完整请求和响应时，无法证明检查通过。

**从用户操作核对到返回行**。可省略 `expected`，也可单独指定 `params` 或 `rowKey`。上例假设用户已按“组别”查询并翻至第 2 页。实际测试应从已提交的筛选和已选页码获取期望值，避免从输入草稿或网络请求中反推。

- `params` 只比较列出的契约字段。若请求与响应同时回到第 1 页，仍会在 `request.query.page` 报 `EXPECTED_PARAM`。Robot 查询串按模型解析整数和文本，公司的 POST 使用 JSON 请求体，例如 `{ current: 2, size: 10, categoryName: "组别" }`。可选筛选传 `null` 表示请求中应省略该字段，空字符串表示明确发送空串。
- `rowKey` 应为契约声明的字符串或数字列。本页每一行都需要非空、唯一的键，缺失和重复分别报 `ROW_KEY_MISSING`、`ROW_KEY_DUPLICATE`。空页允许通过。这里无法证明跨页、跨次查询的键始终稳定。
- 声明了未知字段、参数类型错误、选择数组作行键或期望对象无有效内容时返回 `unverified` 和 `INVALID_EXPECTED`。回执不包含提交值、动态字段名或 URL。

`passed` 表示所给样本符合本次分页检查，`failed` 表示发现差异，`unverified` 表示缺少输入、契约版本或路由暂不支持。后两种均返回 `ok: false`。`issues` 最多展示 20 项，含错误码、位置和中文说明。例如 `PAGE_MISMATCH` 定位到 `response.body.data.page` 时，检查切页请求、服务端返回页码与缓存。出现 `FORBIDDEN_FIELD` 时检查返回投影和序列化设置。

调用同步执行，不发请求、不保存原始数据、不写任务状态。结果只描述当前离线样本，`runtimeAuthorization` 与 `liveIntegration` 始终保持 `unverified`。真实环境、账号权限、筛选结果语义与页面是否正确渲染仍需相应的运行测试。

## 提交与跨模块回读

在后端项目提问“检查用户保存后，列表和关联模块是否同步”。先列出受影响模块，从隔离测试采集一次确认操作，按下方 API 入参格式保存脱敏 JSON。移除令牌、Cookie 和真实个人信息，用一致的替代值保留主键和字段间的关系。

```sh
npx --no-install wl-skills-bd troubleshoot --readback evidence/save.json --run-id <runId> --json
npx --no-install wl-skills-bd status --run-id <runId> --json
```

MCP 使用 `wls_be_troubleshoot({readbackFile:"evidence/save.json", runId})`。传项目内常规 JSON 文件的相对路径，最大 1 MiB，不能同时传日志、关键词或列表模式。只核对文件，不会发请求、重试写入或保存报文。传入任务的 `runId` 或设置 `WL_TASK_RUN_ID` 后，记录独立的 `write-readback` 核对结果。样本变化后原回执过期。缺少回读或写响应时检查仍待完成，回读与预期不一致时检查失败。两种情况的 CLI 退出码均为 1。

单记录任务允许仅一项回读。明确要求跨模块的任务需同时提供写入资源的详情或分页，以及写入契约以外的关联路由。关联路由用 `fromBody` 对照已确认提交字段。重复查询、仅查询同一资源的详情和列表，均无法证明关联模块已同步。这个检查无法证明实际部署边界，`liveIntegration` 始终为 `unverified`。

若一次提交要同时更新仓储和品质，先把两条预期查询写进 `expected.linkedRoutes`，再采集 `reads`。路径使用各自契约的路由模板，去掉服务前缀，保留主键占位符。

```json
[
  { "method": "POST", "path": "/warehouse/queryPage" },
  { "method": "GET", "path": "/quality/getById/{id}" }
]
```

此例需要写入方和两个关联方共三处证据。查两次仓储仍缺品质，回执用 `MISSING_LINKED_READ` 指向缺少的下标。HTTP 202 只说明已受理，保留待验证，先按业务键查最终状态，避免再次提交。未传该清单时，工具无法推断还有哪些模块应当参与。

在现有测试中也可直接使用下面的纯函数。它仅验证传入的单次样本，不读取任务范围或写入回执。

```js
const { contract } = require("@agile-team/wl-skills-bd");
const users = require("./contracts/system/users.json");

// confirmed 取自提交前的表单快照。writes 和 list 由测试监听器按同一操作采集。
// writes 是该操作的全部写入，每笔为 { request, response }。
function checkSave(confirmed, writes, list) {
  const { id, nickname, roleIds, revision, membershipRevision } = confirmed;
  const result = contract.validateWriteReadback({
    contract: users,
    route: { method: "PUT", path: "/sys/users/{id}" },
    expected: { id, body: { nickname, roleIds, revision, membershipRevision } },
    writes,
    reads: [{
      contract: users,
      route: { method: "GET", path: "/sys/users" },
      expected: { params: { page: 1, pageSize: 10 }, rowKey: "id",
        fromBody: { nickname: "nickname", roleIds: "roleIds" } },
      request: list?.request,
      response: list?.response,
    }],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result;
}
```

`request` 包含 `{ seq, method, url, body }`，`response` 包含 `{ seq, status, body }`。使用同一监听器在每次请求发出、响应到达时独立分配递增的整数 `seq`，例如写请求 1、写响应 2、两笔回读请求 3 与 4、回读响应 6 与 5。并行查询可乱序返回，早于提交确认发出的查询不能证明这次提交生效。每个目标均可单独指定 `basePath`。

| 核对项 | 取值与边界 |
|---|---|
| 写入 | Robot v1 的 POST 新增与 PUT 路径更新，以及公司清单的 `create/update`。新增按成功响应的字符串 `data` 取主键。更新用用户选中记录的 `expected.id` 核对路径或请求体。只核对明确提供的提交字段和契约声明的必填字段。密码等敏感值无需写进预期。 |
| 回读 | 每个受影响模块在 `reads` 中预先列一项。可使用该模块自己的分页契约或 `GET …/{id}` 详情契约。`rowKey` 指向唯一的字符串关联键，值必须与写入主键一致。分页继续核对页码与筛选。 |
| 字段 | `fromBody` 以回读字段为键，从已确认提交值取值。公司分类更新后，销售模块的分页投影可写 `{ rowKey: "sourceId", fromBody: { displayName: "categoryName" } }`。至少核对一个非主键字段。支持标量、可选空值和有序标量数组，不推断排序或值转换。 |
| 版本 | 公司生成的更新需要在 `expected.body` 中提供编辑时的 `revision`，单条 POST、PUT 或 PATCH 命令使用已在契约声明的 `expectedRevision`。回读同一资源的详情时，按主键核对新版本等于原版本加 1。旧版本报 `READ_FIELD`，跳号报 `REVISION_GAP`，需排查其他并发操作。Robot 或其他模块有独立约定时可显式传 `fields: { revision: 2 }`。 |
| 行数 | 单条更新在响应 `data` 中显式提供 `affectedRows` 时，只有整数 1 符合预期。裸数字不推断为行数，按 `WRITE_RESULT_UNKNOWN` 暂留未验证。新增继续按契约核对主键。 |
| 异常 | 成功码伴随显式 `data: false` 报 `WRITE_REJECTED`。同一动作多笔写入报 `DUPLICATE_WRITE`。未收到写响应报 `WRITE_UNCONFIRMED`，先查原记录，避免重发。回读缺失或该页不含目标行时保留 `unverified`。读到错误的记录或旧值时返回 `failed`，按 `READ_ID` 或 `READ_FIELD` 的路径核对。 |

断连测试要在模拟服务或网关按同一次操作记录实际收到的写请求。页面只触发一次、浏览器只报一笔请求时，服务端仍可能收到多笔。用服务端收包数检查重复提交，另查实际生效次数。不要把不同观测点的同一笔请求相加。

只将一次用户确认动作的请求放入同一组。主动重试应单独保留新旧两次结果。`requiredReads` 包含已声明但缺少的回读，`checkedReads` 表示实际比对字段的次数，是否通过以 `ok/status` 为准。数据库提交、权限、幂等性和异步最终一致性仍需运行证据。

## 完整公开面

| 入口 | 兼容性审查对象 | 验证方式与限制 |
|---|---|---|
| `wl-skills-bd` CLI | 已有子命令、合法选项、退出码、JSON 结果、计划确认流程 | 原 CLI 回归、真实 codegen/生命周期夹具；不把新协议覆盖当作所有命令验收 |
| `protocol describe/request` | 协议 v1 信封、动态 Schema、能力与执行器声明、错误语义 | 五个原操作保持兼容，追加 `execute` 和 `executor-invoke-v1`；外部只消费公开结果 |
| 18 个 MCP 工具 | 名称、参数、只读/确认声明、响应预算与游标 | 注册表与 MCP 回归；宿主是否加载、模型是否读取需宿主事件 |
| npm `main:lib/index.js` | 35 个现有命名空间及其导出函数/常量 | 本轮保留全部；完整函数签名与下游调用兼容矩阵仍需单独维护，协议测试不能证明这些全部稳定 |
| 项目资产与数据 | manifest 所有权、旧版正常 update、delivery profile、契约 Schema、生成区域、确认哈希 | 使用隔离存量迁移/冲突/备份回滚/生成正反例；不重置项目配置或认领外来内容 |
| 技能与规范 | Skill 标识、安装路径、读取顺序、规则编号、项目适用范围 | 目录/语料/规则样例审查；业务事实不足必须 gap |

`lib/index.js` 的命名空间为：beRules、codegen、collaboration、commitPolicy、configDoctor、configFix、permissionExport、configInit、configLayering、configProbe、contract、contractCompat、deterministic、doctor、envMatrix、installer、impactAnalysis、integrationAdapter、integrationContract、manifest、projectCatalog、qualityGate、repair、review、reporters、safeFix、supplyChain、taskRouter、taskRuntime、taskObservability、pipeline、policyAssertions、contextPlanner、templateEngine、troubleshoot。已有消费者不应被悄悄移到私有路径；新宿主应优先使用 CLI/MCP 或公开协议。

CLI 命令/别名/参数/副作用和分发 descriptor 共用 `lib/cli-catalog.js`，帮助与公开目录从其生成；新增入口缺少真实 handler 即失败。MCP 的 handler、完整输入 Schema、模式副作用共用真实注册表；`tools/list` 用 `annotations.readOnlyHint` 和 `_meta["wl/sideEffects"]` 暴露，公开协议与安装快照引用同一事实。`recorded` 指本包 runs 记录写入，不能当作项目完全零写入；`gated` 表示可能存在经确认的资产写入，不代表所有调用都写入。目录和 MCP 提示均不授予执行或写入权限。

## 执行所有权

`lib/executors.json` 发布本包允许的只读检查器与完整参数 Schema，`lib/executor-invoke.js` 保存本包 CLI 参数及范围语义。共用辅助层负责协议校验、真实 status 准入、路径边界与子进程生命周期；共用层不定义 BD 的业务规则或 CLI 旗标。宿主不得导入包的私有库，也不复制 `validate --rules` 或 `review run` 的拼接表。

| executorId | parameters | 原执行器与范围 |
|---|---|---|
| `validate` | `targets`（恰好一个路径）、可选 `rules`（B 规则子集） | 原 `validate`；文件/目录在该任务目标内检查，省略 rules 使用计划的 B 规则子集，不默认扫全规则 |
| `review-run` | `targets:["."]` | 需真实任务选中 `convention-audit-be`；原 `review run` 的 B 检查遵守任务子集，仅支持项目根，文件级请求以 `unsupported-executor-range` 拒绝且不启动子进程 |

请求必须明确提供 `operation:"execute"`、`projectRoot`、`runId`、`executorId`、`parameters`。先建立同包同 runId 的真实任务计划，目标与计划一致；解释/计划/禁止检查的任务不通过执行准入。请求文件宜存于项目外，避免其写入改变根目录检查任务的输入快照。

返回结构是原 `status` 加 `executorId`、`execution` 和公开 `integration`。`execution.exitCode` 是原工具退出码：非零业务检查结果仍是完成调用，信封可为 `ok:true`；是否失败、partial、过期，以及哪些文件被检查，以原 status 和实际工具回执为准。启动失败、输出预算超限和不合法准入是协议错误。收到 SIGTERM/SIGINT 立即终止执行器进程树；仅对本次调用中新产生且没有完成回执的真实开始记录，补执行失败、验证未验证的中断终态，checks/checkedFiles 均为空，不能伪造业务结果，也不更改本次调用前已有的开始记录。

## 持续演进

- 新增同一检查器支持的规则或 Skill，更新本包规则/目录/语料与 describe，宿主通过描述发现能力；不在宿主另加 B 规则清单。
- 新增执行器，需在本包同时发布 Schema、授权/副作用声明和执行实现，并验证原 CLI 与公开入口同义；不能只登记目录后宣称可用。
- 改变原 CLI 旗标，在本包修执行映射与旧 CLI 兼容测试；宿主仍发送相同结构化执行请求。
- 不兼容的 Schema、授权或公开 API 变化，必须明确版本边界；未知 Schema、目录加载错误与不支持的执行器应拒绝，不能猜参数或降级成宽泛扫描。

## 成熟度的实际限制

当前已验证生成 Profile 仍只有 `jh4j3-openapi3`（Java 8 / Spring Boot 2 / jh4j-cloud 3.1）。本包能力清单明确 11 项 implemented、1 项 partial、1 项 skeleton；复杂数据库迁移/回填与业务提取缺口不因协议统一而消失。生成、契约安全、生命周期、原 CLI/MCP 与真实 Maven 质量门各自保留验收。语义准确性、线上平台衔接、真实 IDE/模型读取及完整 npm JavaScript API 消费者兼容性仍需独立证据。

进入 1.x 应围绕这些完整公开面承诺兼容性与限制，不能以协议验收或测试数量代替全包成熟度判断。
