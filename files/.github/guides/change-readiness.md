# 本次变更的交付验收

`wl-skills-bd task "<任务>" --target <项目>` 选规则，同一 `runId` 执行 `validate` / `review run` / `status`。新增的 `change-readiness` 使用 Git 的本次变更选检查；无 Git 基线时保持未验证。CLI 与 MCP 的 validate/review 都消费检查结果。它不启动业务服务、不执行 DDL、不发布 JAR。

| 触发 | 实际核对 | 不足时 |
|---|---|---|
| 新增 Spring 组件或装配签名/元数据变化 | 当前源码指纹、成功 JUnit 用例、对应测试类/方法、真实上下文和受影响 Bean 的 `getBean` 断言 | 未验证；mock、直接 new、编译成功不能消项。普通方法实现/注释变化不额外强迫上下文证据 |
| 公开 API 制品形状或 POM 实际依赖变化 | 不可变 release 版本、消费端 POM、独立 Maven 仓库参数、对应 JAR/POM 下载记录及制品指纹、成功测试报告 | 未验证；接口省略 public 的方法、受管依赖/BOM/父POM也检查。任意依赖下载、只本机 install 不算通过 |
| 表结构 SQL / 新增实体映射 / Mapper 新引用可确定的列 | 发布说明、声明的完整环境集、每个环境的新鲜结构快照，数据库迁移同时核对同表同列及阶段 | 缺环境、字段或结构，迁移与新增实体列无关时阻断 |
| 配置/部署文件写入 | 负责人、本次授权来源、原文件及授权来源指纹 | 包自身 apply 零写入；外部编辑由事后检查发现 |

只想核对归属时，执行 `wl-skills-bd route --input "先别改配置，确认下归属" --target-file src/main/resources/bootstrap.yml`，或用 `wls_be_task` 传入 `mode: "route"`、`input` 和 `targetFile`。请替换成实际配置路径。只给 Java 文件时会提示缺少路径，已有登记也要核对证据与指纹。显示登记人不代表已获授权，运维管理的文件由运维处理。

## 本地证据格式

只在任务确实涉及以上风险时补充 `.wl-skills-bd/change-evidence.json`，不额外安装运行时组件。`inputs` 是项目相对路径 → 当前文件 SHA256；待创建或已删除配置用 `null`。文件、报告、授权来源不能越过项目或使用符号链接。

```json
{
  "schemaVersion": 1,
  "inputs": {},
  "spring-context": {
    "executionRef": "target/evidence/context.json",
    "testRefs": ["src/test/java/example/ClientContextTest.java"]
  },
  "dependency-clean-build": {
    "executionRef": "target/evidence/consumer-build.json",
    "consumerPomRef": "consumer/pom.xml",
    "requiredArtifacts": [{"coordinate":"example:api:1.1.0","path":"target/maven-proof-repo/example/api/1.1.0/api-1.1.0.jar","sha256":"填写实际64位SHA256"}]
  },
  "ddl": {
    "sourceRef": "AGENTS.md",
    "releaseNoteRef": "docs/release.md",
    "migrationRefs": ["db/migration/V2__equipment.sql"],
    "environments": [
      {"name":"dev","mode":"flyway","snapshotRef":"evidence/dev-schema.json"},
      {"name":"sit","mode":"manual","snapshotRef":"evidence/sit-schema.json"}
    ]
  },
  "configuration": [{"file":"src/main/resources/bootstrap.yml","owner":"operations","authorizationRef":"docs/approved-config-change.md"}]
}
```

上述为格式示例，不能原样作为成功证据。执行回执沿用 `execution-evidence.schema.json` / `collectExecutionEvidence`，`bindingId` 为 `change-readiness`，场景分别为 `spring-context`、`dependency-clean-build`，映射到实际成功的 `classname#method`。必须绑定受影响源码、测试或消费端 POM。消费端可在 CI 的干净工作区从新建空仓库运行 `mvn -f consumer/pom.xml -Dmaven.repo.local=target/maven-proof-repo clean verify`。保留实际 argv、`artifacts.console` 和消费端 `target/surefire-reports` 或 `target/failsafe-reports` 下本轮生成的报告。工具根据消费端 POM 与实际编译、测试日志核对，并要求制品路径及指纹指向该独立仓库里实际下载的 GAV 文件。JUnit 摘要、复制出的附件、`validate` 或本机 `install` 不能补足上述证据。暂不支持的日志或报告格式保持未验证。不记录密码或仓库凭据。

上下文测试应使用对应版本真实 Spring，在报告绑定的方法里执行 `assertNotNull(context.getBean(ChangedBean.class))`，或将同一次查找绑定到未重新赋值的局部变量，再用 JUnit 或 AssertJ 的正向断言确认。工具可核对常见的 `@SpringBootTest` 注入上下文、显式 `AnnotationConfigApplicationContext` 和 `ApplicationContextRunner.run` 验收写法。预期查找失败的 `assertThrows`、无关断言、Mock Bean 以及未能确认执行的条件或回调保留未验证。自定义断言或编排可保留原用例，并补一条直接的装配验证。每个变化的 Bean 都需要自己的正向断言。外部依赖可用性最终以受信任 CI 的干净工作区和独立仓库构建为准。

测试源码应明确导入对应 Spring 类型或使用它的全限定名。仅靠通配符导入、名称相同的测试替身或自定义注解不能证明该用例实际使用 Spring 上下文。

父 POM 与 BOM 沿用同一个 `requiredArtifacts` 清单，提供 `type: "pom"` 和对应 `.pom` 文件的实际下载/指纹，不另建登记层。普通 API 私有辅助方法和纯 POM 排版变化不要求发布新版本。分支审查的文件清单与旧源码统一使用 merge-base；改名按删除和新增检查。删除高风险源码保持待人工影响审查，`deletedFiles` 独立展示，不伪造“已读取不存在文件”的证据。

CI 可在构建结束后调用 `@agile-team/wl-skills-bd/lib/change-readiness` 的 `collectMavenChangeEvidence(projectRoot, options)`。传入实际的 `execution`（命令、argv、起止时间、退出码）、执行前的 `inputHashes`、`consumerPomRef`、`consoleRef`、`reportRefs`、成功消费端测试的 `caseId`、将保存回执的 `executionRef`，以及 `requiredArtifacts: [{ coordinate, type }]`。采集器从独立 Maven 仓库读取制品并计算指纹，不接收手填的制品路径。返回 `executionEvidence` 和合并了已有配置的 `changeEvidence`，调用方核对后分别写入 `executionRef` 和 `.wl-skills-bd/change-evidence.json`，最后执行 `review run`。过期日志和测试报告须重跑生成，无法用采集时间刷新。

## 数据库环境事实

在所属 Maven 模块的 `AGENTS.md` 或 `README.md` 中声明实际环境、执行方式和稳定的非敏感数据库目标标识，例如 `<!-- wl-ddl-environments: dev=flyway@produce-dev-db,sit=manual@produce-sit-db -->`。模块无声明时沿用上层 Maven 模块或项目根的声明。每个目录只维护一份；既有环境范围与审查基线对照，如需变更环境声明，先独立审查并纳入基线，再验收本次 DDL。旧的环境名清单仍可读取，补齐模式和目标标识才能给出交付核验通过。

发布说明逐环境列出 SQL 路径和执行方式。手动迁移应写入执行步骤，并在对应登记中填写负责人：

```markdown
<!-- wl-ddl-release: env=dev mode=flyway migration=db/migration/V2__equipment.sql -->
<!-- wl-ddl-release: env=sit mode=manual migration=db/migration/V2__equipment.sql owner=运维负责人 -->
```

只验证现有列时每个目标环境使用 `migration=none`。自然语言中出现环境名或 SQL 路径不足以证明发布范围。逐环境导出的 `targetId` 来自实际连接的实例和 schema 的稳定标识，例如团队已有的脱敏资产 ID。若两个环境确实共用数据库目标，在项目声明中写相同标识。保留采集端的目标绑定，避免按环境名称手填或在快照中记录地址、账号和连接串。

结构快照沿用 `db drift` 格式，额外包含 `environment`、`targetId`、ISO `exportedAt`，每列含 `name`、完整 `dbType`、`nullable`，声明变更列注释时也要导出 `comment`。快照默认 24 小时内有效。新增实体映射须以显式表名与列名绑定本次迁移，其他表的同名列和本表其他列的迁移都不能替代。Mapper 单表投影、显式 INSERT 列、UPDATE 赋值或单表静态 WHERE 比较新引用已有列时，可用 `migrationRefs: []` 与各环境的该表该列快照证明。复杂 JOIN、动态 SQL、子查询和未解析映射需按实际 MyBatis 语句核对。

用 `db snapshot-template --database mysql` 获得只读导出语句。实际导出 JSON 后运行 `db snapshot-format --snapshot export.json --environment sit --target-id <采集端目标标识> --exported-at <采集时刻ISO> --output sit-schema.json`。格式化器支持查询的平展行及历史分组数组，将来源的 `0/1` 转为布尔值，保留类型和注释。输入已有元数据时需与传入值一致。输出同时供 `db drift` 和 DDL 环境验收使用。旧的结构快照仍可直接用于 `db drift`。

自动结构核对支持简单 `ALTER TABLE` 加列和 MySQL `MODIFY COLUMN` 语句，包括多列、定长或精度、可空约束与列注释。每次核对的快照要匹配本次迁移阶段。同一表列多阶段混在一次验收，或者脚本含回填、索引、默认值及动态语句，结果保持未验证。按实际发布计划使用现有结构审查、`db drift` 和项目发布前后校验确认其他阶段。

## 配置归属与边界

YAML、properties、Dockerfile、Jenkinsfile、`.env`、部署模板先确认归属。运维管理的配置向用户报告问题和建议，由用户协调运维；已有明确授权才可改。通用修复请求、`--confirm` 或一个“安全兜底”动机本身不代表配置授权。授权记录必须来自实际确认，代理不能自填批准文本消项。归属证据变化后重新预览，旧 planHash 失效。

本地扫描无法阻止宿主绕过工具直接编辑，也不能证明报告未经人为伪造。通过只表示当前输入和提供的本地证据一致；上线、私服和数据库效果分别保留真实验收责任。项目 CI 应运行本包检查并要求失败退出码阻断合并/部署，不能仅展示报告后继续。

## 回执与执行入口

CLI/MCP校验使用同一编排，回执结束函数只记录结果。未指定runId时沿用当前已选择任务；显式runId或WL_TASK_RUN_ID仍优先。规则、执行器源码和实际读取输入均绑定快照，同版本检测器修正也会使旧回执过期。

普通`validate`可用于定向静态检查，partial不是交付通过；CI变更门使用`review run --base <已存在的基线ref> --json`并消费退出码。无法读取基线、缺少必要证据时review阻断；不能把未验证问题登记成历史基线。

单独校验 Mapper XML 会检查该文件的 SQL，并按 namespace 核对同一模块标准源码目录下可定位的 Java 接口。完整模块扫描才核验 Mapper 注册与资源加载；未定位到接口时，定向结果保留未验证。

`review`复用已验证的delivery-policy/Maven执行证据回填J2/J3/J4/J5/J8，无需重复提交一份证明。仅声明目标或只有surefire成功不会证明ArchUnit（J1仍需实际架构验收）；未核对到的Java门保持pending。config doctor与context plan分别产生config-doctor/catalog-context-boundary实际回执；后者原buildContextPlan库函数继续纯只读。任务只在所需检查、当前输入和执行证据均满足时通过，不把所有工具永久写成partial。

配置诊断回执只绑定实际配置/部署清单及模块元数据，不把无关Java源文件纳入预算；新增配置或环境信号变化会令旧结果过期，状态读取不增加执行记录。TCP探测复用单一实现，参数作为数据传递；仅在显式probe且唯一运行环境已确定时执行，未知或冲突环境不回退探测DEV，超时为1~30000ms。
