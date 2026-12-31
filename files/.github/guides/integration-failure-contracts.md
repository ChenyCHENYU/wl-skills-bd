# 集成失败场景与交付证据

在新增外部写、排查系统错误、补真实协议测试或接入严格交付检查时读取。这里的结构属于通用契约；组织、站号、业务编号、数量单位、容量和迁移版本由项目批准，不能从另一个项目复制默认值。

## 1. 先确定失败阶段

区分前置条件拒绝、本地事务回滚、意图已提交、外部调用、远端已受理、结果未知、最终业务完成。错误消息只是线索，不能仅凭“库存不足”“系统错误”推断部署版本或数据库数据有问题。

保留同一请求的 trace/业务ID、部署号和发生时间；内部诊断能定位阶段、Mapper/平台处理器和待处理原因，对外不回传 SQL、密钥或原始异常堆栈。确认源码修复、构建产物、已部署实例分别是哪一版，再决定需要哪种验证。

## 2. 按实际协议声明行为

契约 `integrations[].behavior` 可声明：

- `sourceRef`：当前生效协议或业务决策；
- `steps`：稳定步骤ID、操作、明确的 `after`、读/写副作用、幂等性、前置条件、成功证据和未知结果策略；
- `payload`：UTF-8 入口字节、持久化字节及批量记录数；
- `fields`、`quantities`、`time`：字符容量、单位/小数位、源时间格式/时区；
- `mappings`：字段所有者、来源、未知映射拒绝/待处理；批准默认值必须有 `approvalRef`；
- `scenarios`：正常、前置失败、未知结果、重复、边界及必要的组织隔离；
- `delivery`、`activation`、`guards`：投递模式与完成口径、开关状态与实际结果、条件的职责和来源。

参考 [行为示例](../../.wl-skills-bd/integration-behavior.example.json) 与 [Schema](../../.wl-skills-bd/schemas/integration-behavior.schema.json)。示例容量、单位和步骤只演示格式，不是团队默认业务值。旧契约未采用 `behavior` 时保持兼容。

检查器拒绝步骤自引用/前向引用、入口容量大于存储、无来源默认归属、未知幂等写直接重试，以及带非幂等步骤的整体重放策略。它验证声明的一致性，不能替代调用真实适配器的测试。静态检查无法推断外部系统全部协议，缺少协议时保留 gap。

### 2.1 投递、启用与前置条件

按实际调用选择 `delivery.mode=direct` 或 `outbox`，用 `decisionRef` 指向设计依据，并用 `completion` 区分远端确认和可见的待处理状态。需要 outbox 时，在 `delivery.outbox` 声明 `driverRef`、`recoveryRef` 和 `maxLagSeconds`。对应场景须覆盖提交后退出、认领后退出、没有新请求时的积压清理，以及远端已受理但本地完成回写报错或更新零行。回写失败时保留可核验状态，按已确认的幂等和恢复协议处理。

新增跨系统调用采用 `activation.mode=always-on`，不生成调用开关。既有链路声明 `controlled` 时，核对 `defaultEnabled`、`disabledOutcome`、`decisionRef` 并验证 `disabled-visible` 场景。默认关闭必须有可见的暂停结果。已有回退路径时实际验证关闭分支的业务效果，静默成功会被行为校验拒绝。

每个 `guards` 条目用 `owner`、`enforcedBy`、`purpose`、`onMissing` 和 `sourceRef` 声明条件。调用方受托执行会阻断业务的提供方条件时，补 `delegationRef`。身份、格式等必填校验与允许后补的主档分别声明，补充信息缺失不能拒绝协议允许的原始事实。已有接口、职责归属与复用原则见 [韧性规范](../standards/22-resilience.md)。

### 2.2 增量扫描与水位

先核对排序键唯一性、字段精度和水位存储含义。对于不可变事件流，有限批次只保存非唯一的时间水位时，`>=` 可能反复读取首批，`>` 可能跳过同一时间的未读记录。优先用项目已有的稳定续页，例如时间加唯一键，并用超过批量上限的同值数据验证跨批推进、无遗漏和重启续读。

以实际扫描并持久化的边界更新水位。对照源字段、JDBC/DTO、序列化和水位存储核实精度，按现行协议保留失败后的可恢复范围。按 ACK 或状态筛选的工作集与不可变流分别验收。`validate --rules B33` 提示可识别的单时间游标 MyBatis 限量查询，恢复和投递行为仍需实际验证。Outbox 场景见 §2.1。

## 3. 测试远端状态，而不只 mock 成功返回

先用脱敏真实报文覆盖全量/增量、重复/乱序、未知枚举、时间单位、中文多字节、最大值与超限值；入口、Inbox/Outbox、解析器、表字段及下游约束须一致。

外部写使用状态型 stub：实际维护本单前置余额、已执行数量和调用次数。故障注入应包括“远端已改变状态但回执丢失”，而不是所有异常都模拟成远端未执行。核对前置失败时后续调用为零、结果未知时不重放非幂等步骤、部分成功后的剩余余额，以及跨组织不可借用同一业务身份。

[IntegrationProtocolContractTest.java.tmpl](../templates/IntegrationProtocolContractTest.java.tmpl) 是非幂等两步协议的可继承测试模板。recipe 只需显式提供 `variables.packageName` 与 `variables.className`；由项目的具体子类把 `Harness` 接到真实适配器、状态型远端 stub 和持久化状态。抽象模板本身不会执行任何测试，不能用它的存在证明通过。包自身用 Java 8/JUnit 执行模板，并验证错误的重复发送实现会被检出。

## 4. 本地事务、平台和 Mapper 的最低真实回归

按改动边界选择，不要求每个小修复启动全应用：

| 边界 | 实际验证 |
|---|---|
| 主业务与待发送意图 | 同一数据源的事务代理、实际 Mapper SQL；任一写失败时业务行、意图、版本及履历一起回滚 |
| 提交后外部失败 | 主业务保持真实提交结果，待处理原因可见；不能改称主业务失败，也不能把受理标成最终成功 |
| 自定义 Mapper/审计日期 | 实际 XML、参数及数据库列类型；空/null、时间精度和没有实体自动填充的路径 |
| 平台异常与 HTTP | 最小 Spring 上下文注册真实平台 handler 与业务 handler，核对顺序、错误码、权限和响应包装 |
| 存储能力与发布顺序 | 未部署、齐全、部分部署、无法确定四态；只在业务批准的范围降级，不能把异常伪装成空结果 |
| 主数据投影 | 写后用实际公司/厂别/状态条件读取；应有记录可见，其他组织不可见，未知映射不编造归属 |
| 业务身份与时间 | 计划身份、显示编号、实绩身份独立；并发/重试不重新分配；按协议验证跨午夜、结束时间、跨月和空结束 |

H2 的事务/参数回归不能证明 Oracle/MySQL 方言正确；方言另留相应数据库证据。外部实连、数据库写入、部署继续遵循用户已经授权的范围。

B20 解析当前扫描范围内的明确类型、Feign 声明和非重载委托，深度4、每入口最多128节点。输出 `transactionAnalysis` 及未解析入口计数。反射、外部 jar、动态代理需实际验证，增量 staged 不给出跨文件事务结论。真正注册的 Spring `afterCommit` 回调与本地 Outbox 写入不计入同步远调。同类自调用沿用原事务，跨 Bean 的 `NOT_SUPPORTED` 仅暂时挂起外层，外层提交前的同步远调仍需审查。根据下游是否依赖已提交事实核对调用时点，详见 [事务规范](../standards/10-transaction.md)。涉及外部发送或无法解析的 B5 项不得机械补一个大事务。

B17 识别 SQL 执行位置、本地常量别名，以及本文件最多四层有明确参数流的 JDBC/JPA 封装；断言、说明和 SQL 内的注释/字符串不作为执行。动态构造、反射和外部封装仍需项目断言与运行证据，静态扫描不能声称覆盖全部 SQL 路径。

`src/test` 中真实执行的删除/DDL 保留为隔离性待核验 warning，不冒充生产业务缺陷，也不直接忽略。由同一 Catalog 显式登记的模块使用该项目的规则配置，再应用模块明确覆盖；不把其他项目的父目录规则继承进来。软删建议以实际生效值为准。

## 5. 把静态匹配与执行证据分开

旧 adapter 配置的 `tested` 仍表示源码中存在静态测试标记，返回 `evidenceLevel=static-markers` 与 `verification.status=not-requested`；Java/XML/配置注释不再充当接线证据。`runtime-evidenced` 的字面标记不等于远程运行认证。

项目要启用严格校验，在方向策略设置 `requireExecution: true`，或给 binding 增加：

```json
{
  "verification": {
    "reportRefs": ["target/integration-proof.json"],
    "requiredScenarios": ["reservation-rejected", "receipt-lost"],
    "maxAgeHours": 24,
    "allowSkipped": false
  }
}
```

执行回执采用 [execution-evidence.schema.json](../../.wl-skills-bd/schemas/execution-evidence.schema.json)。`bindingId` 匹配当前 binding，`inputs` 包含 adapter 配置、当前契约及 source/config/test refs 的 SHA256；`reports` 指向带 SHA256 的真实 JUnit XML；`scenarios` 把场景ID映射到唯一成功的 `classname#name`。采用行为契约后，其场景会一起要求执行证据。0测试、失败、过期、输入漂移、报告不一致和未批准跳过均保持未验证。

严格模式中，每个场景对应独立的 JUnit 记录，并在 `testRefs` 中绑定该 Java 测试的可核对断言。例如直接比较实际回写状态，或对实际调用断言预期拒绝。同名方法若遮蔽了 JUnit 或 AssertJ 的静态导入，请显式调用框架断言。恒真断言和同一用例被多个场景复用都不能通过。JUnit Jupiter 参数化测试可使用当前 Surefire 报告中不同的执行索引，参数需用于被断言的调用、预期或结果，单独用于失败提示文案不足以证明场景差异。自定义断言和复杂编排暂需补用可直接核对的用例。这里核对已执行用例和断言形态，实际生产状态仍以独立环境验收为准。

静态事务扫描的 `transactionAnalysis.callChainCoverage` 会单独标明调用链覆盖。预算截断或未解析委托仍显示 partial，即使文件扫描完成；已识别的同步 Feign、HTTP 或 MQ 链路仍按 B20 报出。

### 5.1 将关键链路纳入交付门禁

用 `quality-gate.json.requiredIntegrationBindings` 登记项目要求交付的 binding ID，按 [集成治理示例](../../.wl-skills-bd/integration-governance.example.json) 将质量策略、适配配置与契约分别合并到项目当前文件。选定链路声明 `delivery`、`activation` 和 `guards`，用 `callSites` 绑定真实的 `file`、唯一方法 `method` 和实际 `call`，再用 binding `verification` 提交当前输入的 JUnit 回执。关键外部写还需 `remote-state` 和 `provider-rejection`，分别证明目标状态变化和提供方拒绝后的行为。缺绑定、治理声明、调用或执行证据时，完整 review 会阻断。默认空列表保留旧项目行为。

`callSites` 可用 `forbiddenLiteralArguments` 约束实际选中的常量参数，`index` 从零开始。若现行契约允许某分支省略调用，填写项目内 `allowNoCallRef` 并验证 `no-call-approved`。重载方法、条件、循环或回调按实际执行取证；静态定位不能证明每次执行。质量策略、治理决策、驱动/恢复和无调用依据也进入证据指纹，变更后重新取证。

CI 可调用本包 0.x 辅助函数自动采集，不能手填通过数量：

```javascript
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { hashFile } = require("@agile-team/wl-skills-bd/lib/manifest");
const { collectExecutionEvidence } = require("@agile-team/wl-skills-bd/lib/execution-evidence");
// inputRefs/reportRefs/scenarios 由当前 binding 和已批准的 CI 配置提供。
// 在隔离 CI 中先清理该测试任务的旧报告，沿用项目实际 Maven/toolchain。
const inputHashes = Object.fromEntries(inputRefs.map(rel => [rel, hashFile(rel)]));
const startedAt = Date.now();
const argv = ["verify", "-Pwl-quality"];
const result = spawnSync("mvn", argv, { stdio: "inherit" });
const proof = collectExecutionEvidence(process.cwd(), {
  bindingId,
  execution: { command: ["mvn", ...argv].join(" "), argv, exitCode: result.status, startedAt, finishedAt: Date.now() },
  inputHashes, reportRefs, scenarios
});
fs.writeFileSync("target/integration-proof.json", JSON.stringify(proof, null, 2));
```

采集器不执行命令；调用方传入真实进程结果、执行前指纹和本轮报告。Java/平台测试用例ID可能包含参数化后缀，应使用报告中的实际名称。结构化证据仍是本地/CI 提供的事实，BD 核对其一致性，不声称远程服务、SIT 数据或部署已验证。

## 6. 可选的交付检查

从 [delivery-policy.example.json](../../.wl-skills-bd/delivery-policy.example.json) 预览并按实际构建模块配置 `delivery-policy.json`。它被 `review run` 消费，未配置时只返回 `not-configured`，不自动改 POM、安装策略或运行构建。

- `inputRoots/inputRefs` 必须覆盖该构建模块的源码、测试、资源及契约，报告放在这些输入根之外；每个输入不超过2MiB，总计64MiB、最多20000文件。新增/删除文件也会使旧回执失效。
- 用 `delivery-assurance.snapshotInputs(root, policy)` 在构建前保存完整清单；可要求 `requireTrackedInputs`，拦住漏交的新文件。回执 `bindingId=delivery`，`checkerVersion` 是实际检查器版本。
- `artifacts` 必须带实际文件路径与 SHA256：`console` 是构建日志，`toolchain` 是同一 CI 工具链的 `mvn -version`，`effectivePom` 是 `help:effective-pom` 的 XML，`activeProfiles` 是 `help:active-profiles` 输出。所有步骤检查真实退出状态，禁止用另一条成功命令覆盖构建失败。
- `requireArtifact` 时还需 `artifacts.application`，对应明确的待交付 jar/war/zip；附件指纹不能代替 classpath、应用启动或远程冒烟。
- 检查实际目标 Java、编译 target/release、已激活 profile、所需插件目标的执行标记、测试及项目策略绑定。仅写了 `-Pwl-quality`、只有模板文件或 `BUILD SUCCESS` 都不足以通过。
- 策略声明且本轮证据实际执行对应 `check` 时，review 形成 J2（Checkstyle）、J3（PMD）、J4（SpotBugs）、J5（Spotless）、J8（JaCoCo）回执。Surefire 执行记录只说明测试目标运行，J1 的 ArchUnit 仍需自己的检查证据。
- Maven 命令行用户属性可能未反映到 effective POM 的属性表。若二者不同，须提供实际 `argv` 与一致的 javac target 输出；不能只凭 `-D` 声明或只读 POM 就认定兼容。

这些证据缺口不能登记为历史基线或豁免来冒充完成。独立 JDK17 runner 使用自己的构建范围与策略，不混入 Java8 业务工程。源码、打包、部署和发布后 HTTP 验证分开报告。

## 7. 当前事实与历史文档

同一参数（容量、枚举、单位、组织映射）只能有一个明确生效来源。修复时同步现行章节、机器契约和样本，旧决策标记 superseded 并指向当前来源，避免只追加一段新记录。

在 contractRoots 中混放的 JSON 文档可用 [source-documents.example.json](../../.wl-skills-bd/source-documents.example.json) 显式登记 database-contract、integration-contract、api-contract、ledger 或 snapshot。历史文档必须有存在的 `currentRef`，不与当前单表结构合并。元数据登记不是业务协议验证器；集成协议仍由对应契约、适配和真实场景检查。未知/损坏契约继续诊断，不能通过给真实实体契约换标签隐藏问题。
