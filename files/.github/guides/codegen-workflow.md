# 后端代码生成闭环（权威流程）

本文是 `wl-skills-bd` 代码生成的唯一执行流程。生成器只消费经过校验的机器契约，不从自然语言或数据库表结构中猜测字段。

## 1. 单一输入

权威输入是后端资源契约 JSON，schema 逻辑资源 ID 为：

```text
.wl-skills-bd/schemas/contract.schema.json
```

默认 compact 安装从本地包 `files/` 读取资源；以 task/preflight 返回的物理路径为准，不要求把规范树复制到项目。可从 `node_modules/@agile-team/wl-skills-bd/files/.github/templates/examples/feature-category.contract.json` 复制起步。契约必须显式声明：

- 兼容性 profile、根包、业务模块、实体与表；
- Controller 请求根路径、网关外部路径和五个逐操作权限码；
- Oracle/MySQL 类型、Java 类型、可写/查询/详情/列表字段白名单；
- Flyway 版本、只读验证 SQL 和人工恢复策略；
- 可选的多模块输出目录。

已评审需求、前端 `api.md`、可选 design-model 和数据库设计都属于契约的上游依据，不能直接替代机器契约。bd 不依赖 design 或 kit 的产物：没有上游机器文件时，也必须能从评审事实独立形成并验证 `wl-contract.json`。多来源有差异时先评审并修正契约，再生成代码。

需求含去重、合并/统合、字段扩容或现场迁移时，同时遵守 [业务生成与交付闭环](business-closure-playbook.md)：用 `businessKeys`/`batchPolicy` 固化业务语义，按项目逐环境声明的 manual/Flyway 方式执行不可变迁移 SQL，并在部署前后保留同一份身份、数据和制品证据。

## 2. 生成前模块门

项目存在 `.wl-skills-bd/catalog.config.json` 时，先确认当前模块快照新鲜并生成有界上下文：

```bash
wl-skills-bd catalog check --module <module>
wl-skills-bd context plan --module <module> --task "<本次任务>" --json
```

codegen 会再次执行当前模块前置检查，并把模块目录及一跳快照的 `contextHash` 纳入 `planHash`。当前模块过期时阻断；关联模块只读取快照，不扫描源码目录。未启用 Catalog 的小型/存量项目保持原有独立生成链。

## 3. 三段式命令

```bash
# 只校验，不生成
wl-skills-bd codegen validate wl-contract.json

# 生成确定性计划，不写盘；JSON 结果便于 CI/MCP 消费
wl-skills-bd codegen plan wl-contract.json --json

# 只能携带刚刚评审过的 planHash，并显式确认
wl-skills-bd codegen apply wl-contract.json \
  --plan-hash <planHash> --confirm
```

`apply` 会在写入前重新计划。如果契约、模板或目标文件在 plan 后变化，哈希失效并拒绝写入。任何一个目标存在未受管或本地修改时，默认整批零写入。确需覆盖时使用 `--force`，原文件先备份到 `.wl-skills/state/bd/backups/codegen/`。

如果本次不允许存在任何业务占位，可在 apply 增加 `--require-complete`。标准 CRUD 能直接通过；export、relation 或缺少确定性 patch 的自定义操作会以 `contract-incomplete` 零写入，直到换用完整契约或进入“先生成、后在保护区补齐”的流程。

## 4. 固定产物（17+N 个）

| 分层 | 产物 |
|---|---|
| API model（6+N） | Entity、CreateDTO、UpdateDTO、PageDTO、VO、PageVO；每个需要 body 的业务命令另生成 OperationRequestDTO |
| Web/Service（2） | Controller、直接继承 `JhServiceImpl` 的 Service |
| Persistence（2） | Mapper.java、Mapper.xml |
| Database（3） | Flyway `V...sql`、不进入 Flyway 目录的人工恢复说明、DDL_PREVIEW 评审报告 |
| Test（2） | ServiceTest、ControllerTest |
| Collaboration（2） | 机器可读 backend-contract.json、与 `wl-skills-kit` 对接的 api.md |

### 按实体选择数据策略

先由执行者结合单据、授权范围、留存及关联关系确认 `wl-contract.json` 的 `dataPolicy`。示例 `{"tenant":"none","deletion":"soft"}` 仅代表无公司边界且需保留原记录。

| 业务条件 | 契约选择 | 核验 |
|---|---|---|
| 公司隔离 | `tenant=company` | 从可信上下文取值，验证跨公司读写被拒绝。 |
| 无公司边界 | `tenant=none` | 不生成公司列或公司谓词。核对身份、角色与记录范围。 |
| 能控制全部读写，且需要留存 | `deletion=soft` | 验证查询、恢复、唯一约束和重复重建。 |
| 允许清除且无未处理引用 | `deletion=physical` | 限定主键、版本和适用公司条件，复核受影响行数及留存要求。 |

已下发、已产生实绩或被引用时，先按业务流程确认能否撤销及对方回执，不直接套用通用删除。未声明策略时，预览展示存量兼容候选并提出 `Q-DATA-POLICY`。执行者确认该候选才可按原确认流程继续，否则修改契约再预览。公司列、删除标志对应的设计、索引及验证 SQL 应同时核对。

将实体契约放在登记的 contractRoots 或兼容目录。B7、B17、B18 仅对校验通过且路径匹配的 Service 和 Mapper XML 应用选择。跨表、手写复杂 SQL 需另行复核。实际数据库操作沿用原审批路径。

生成边界：

- CreateDTO 不含 id、租户、软删、版本和审计字段；UpdateDTO 强制 id/revision，业务字段使用 Patch 语义。
- 每个顶层业务字段必须显式声明 `writable`。命令业务字段由 `patch.fromRequest` 消费，单条修改的 `expectedRevision` 只用于比较版本。
- 标准修改提交编辑时的 `revision`。单条 POST、PUT 或 PATCH 命令也需要拒绝过期提交时，在 `requestFields` 添加 `{"name":"expectedRevision","javaType":"Integer","required":true,"comment":"编辑时版本"}`。主键从路径或请求体获取，不能把同一个版本用于多条记录。
- 生成服务先核对提交快照和查询版本，再将同一快照传入原子 SQL。并发冲突或更新行数不等于 1 时抛错。响应丢失后先回读，不要把最新版本塞回旧请求自动重试。未声明快照的旧命令仍遵循原有状态前置条件，不能据此承诺抵御串行重放。新增、批量和外部副作用按各自契约验证。
- PageDTO 的 JSON body 同时承载 current/size 与查询条件；命令统一使用 OperationRequestDTO，不生成散落 RequestParam。
- VO/PageVO 不继承 Entity；返回字段只能来自契约白名单。详情 VO 固定返回 revision，完成乐观锁读写闭环。
- Service 按适用的业务范围校验访问。更新与删除限定 ID、REVISION 和适用的公司、有效标记，检查影响行数。
- 自定义 batch 单次最多 1000 条，先完成全量存在性/前置条件校验，再在同一事务更新，避免捕获异常后提交半批数据。
- Mapper XML 显式列名、适用的数据条件和稳定排序。
- Flyway 只生成正向版本迁移；ALTER 强制 expand/contract 分阶段，版本不可变；恢复说明必须经 DBA/发布审批，不生成自动执行的 `U` 或反向 `V` 脚本。

## 5. 业务扩展保护区

生成器只能从契约确定标准 CRUD 和带实体 patch 的业务命令。export、relation 查询及缺少确定性 patch 的操作会在 Service 中生成 `<wl-custom name="...">` 区域，ServiceTest 中生成 `<wl-custom name="tests">` 区域。

- 只能在开始/结束标记之间补充业务实现和测试，不删除、重命名或嵌套标记；
- codegen 重新渲染时按 region name 合并现有内容；模板外部变化仍正常升级；
- 完成度检查要求方法体无 `UnsupportedOperationException/TODO/FIXME`，且 ServiceTest 存在真实 `@Test` 方法体、调用对应 Service 并包含 assertion 或 mock verify 证据；方法名、注释或空测试不算证据；
- 保护区以外的本地编辑仍按冲突处理，避免生成器猜测 Java 语义。

补齐后用 `contract show` 输出带本地实现证据的协作契约，`completion.contractStatus` 必须为 confirmed。

## 6. 生成后验证

每次生成完成后按顺序执行：

```bash
wl-skills-bd validate <本次生成目录> --strict
mvn test
mvn verify -Pwl-quality
```

包自身通过 `tests/java-compile-fixture.test.js` 将示例契约的生成结果交给真实 Java 8 编译器，覆盖模型、Controller、Service、Mapper 和两类测试模板。业务项目仍必须使用自己的依赖与 Maven profile 再编译一次。

DDL/数据变更还必须完成：

1. 人工检查 SQL diff、表归属、类型和治理字段；
2. 在目标数据库验证只读 SQL；
3. 完成 DBA/发布审批；
4. 先部署向后兼容的数据库变更，再部署应用；
5. 失败时按恢复说明 roll-forward 或人工处置。

## 7. 状态与污染控制

生成器仅管理 `.wl-skills/state/bd/codegen-manifest.json` 中登记的文件。重复生成相同契约和相同工作区状态会得到相同 `planHash`；已删除模板产物只有在内容仍等于上次安装哈希时才会清理，已修改的过期文件会保留并报告。

执行回执、缓存和备份位于 `.wl-skills/state/bd/`；安装器会维护共用运行目录的忽略规则。不要提交这些运行产物；安装清单和 codegen 所有权状态按项目版本管理约定保留。旧 `.wl-skills-bd/.state/` 仅供升级读取，不再作为新状态写入位置。

## 8. 前后端握手

同一个资源的路径、方法、请求字段、响应字段、分页结构和权限码必须来自同一契约。后端生成后至少同步以下内容给 `wl-skills-kit`：

- 五个操作路径与 HTTP 方法；
- Create/Update/Page 请求字段；
- VO/PageVO 返回字段；
- `ApiResult` 成功码 2000 与分页 `data.records`；
- 五个权限码和公开接口清单。

上述内容已由 `docs/contracts/{contractId}.backend-contract.json` 和 `.api.md` 自动生成，文件名保留兼容性，机器类型统一为 `wl-api-contract`。使用 `wl-skills-bd contract diff --strict` 同时核对页面 api.md、运行时 OpenAPI 3 JSON、权限清单和 completion；完整命令和差异码见 `frontend-backend-contract.md`。

契约差异未清零时不得以“前端适配一下”或“后端先兼容”绕过评审。

## 变更记录

- 2026-07-19 v0.15：增加当前模块 Catalog/Context 生成前置门，上下文哈希进入 codegen planHash。
- 2026-07-18 v0.14：升级为 17+N 产物；加入 OperationRequestDTO、DDL_PREVIEW、原子写、ALTER 阶段门和强测试证据。
- 2026-07-18：扩展为 16 个受管产物；增加网关外部路径、协作 manifest/api.md、OpenAPI/权限差异检查和 revision 读写闭环。
- 2026-07-18：切换为 schema/profile 驱动的确定性生成；增加 planHash、确认门、冲突零写入、备份与 Java 8 编译夹具。
- 2026-07-18：增加统一 delivery profile、`wl-api-contract`、业务保护区、实现/测试证据和 `--require-complete` 门。
