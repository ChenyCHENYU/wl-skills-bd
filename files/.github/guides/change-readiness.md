# 本次变更的交付验收

`wl-skills-bd task "<任务>" --target <项目>` 选规则，同一 `runId` 执行 `validate` / `review run` / `status`。新增的 `change-readiness` 使用 Git 的本次变更选检查；无 Git 基线时保持未验证。CLI 与 MCP 的 validate/review 都消费检查结果。它不启动业务服务、不执行 DDL、不发布 JAR。

| 触发 | 实际核对 | 不足时 |
|---|---|---|
| 新增 Spring 组件或装配签名/元数据变化 | 当前源码指纹、成功 JUnit 用例、对应测试类/方法、真实上下文和受影响 Bean 的 `getBean` 断言 | 未验证；mock、直接 new、编译成功不能消项。普通方法实现/注释变化不额外强迫上下文证据 |
| 公开 API 制品形状或 POM 实际依赖变化 | 不可变 release 版本、消费端 POM、独立 Maven 仓库参数、对应 JAR/POM 下载记录及制品指纹、成功测试报告 | 未验证；接口省略 public 的方法、受管依赖/BOM/父POM也检查。任意依赖下载、只本机 install 不算通过 |
| 表结构 SQL / 映射列注解变化 | 迁移清单、发布说明、声明的完整环境集、每个环境的新鲜结构快照 | 缺环境/字段/类型/可空性时阻断 |
| 配置/部署文件写入 | 负责人、本次授权来源、原文件及授权来源指纹 | 包自身 apply 零写入；外部编辑由事后检查发现 |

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
    "requiredArtifacts": [{"coordinate":"example:api:1.1.0","path":"target/resolved/api-1.1.0.jar","sha256":"填写实际64位SHA256"}]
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

上述为格式示例，不能原样作为成功证据。执行回执沿用 `execution-evidence.schema.json` / `collectExecutionEvidence`：`bindingId` 为 `change-readiness`，场景分别为 `spring-context`、`dependency-clean-build`，映射到实际成功的 `classname#method`；必须绑定受影响源码、测试或消费端 POM。构建日志使用既有 `artifacts.console`，实际 argv 包含独立 `-Dmaven.repo.local=...`，从空仓库开始，不能先 install/deploy 掩盖私服缺失。不记录密码或仓库凭据。

上下文测试应使用对应版本真实 Spring，显式断言 `context.getBean(ChangedBean.class)`；不 mock 被验收 Bean。工具按有限的可识别测试形态核对，其他测试形态不会推测通过。外部依赖可用性最终以受信任 CI 的干净工作区/独立仓库构建为准；本地报告一致性不是远程仓库证明。

父 POM 与 BOM 沿用同一个 `requiredArtifacts` 清单，提供 `type: "pom"` 和对应 `.pom` 文件的实际下载/指纹，不另建登记层。普通 API 私有辅助方法和纯 POM 排版变化不要求发布新版本。分支审查的文件清单与旧源码统一使用 merge-base；改名按删除和新增检查。删除高风险源码保持待人工影响审查，`deletedFiles` 独立展示，不伪造“已读取不存在文件”的证据。

## 数据库环境事实

在项目 README 或 AGENTS 中声明实际环境集，例如 `<!-- wl-ddl-environments: dev,sit -->`，逐环境说明 `manual` 或 `flyway`。不能擅自把 SIT 改成 Flyway，也不能拿 DEV 执行结果当 SIT 已完成。发布说明逐项列出 SQL 文件路径、目标环境、手动执行步骤和责任人；部署前逐环境取证。

结构快照沿用 `db drift` 格式，额外包含 `environment`、ISO `exportedAt`，每列含 `name`、完整 `dbType`、`nullable`。本检查只自动对账完整可理解的简单 `ALTER TABLE [schema.]table ADD column TYPE [NULL|NOT NULL]`；混合语句、默认值、复杂DDL保持未验证，走现有结构审查/`db drift`，不能因其中一列可解析而宣称整体通过。快照默认24小时内有效。

## 配置归属与边界

YAML、properties、Dockerfile、Jenkinsfile、`.env`、部署模板先确认归属。运维管理的配置向用户报告问题和建议，由用户协调运维；已有明确授权才可改。通用修复请求、`--confirm` 或一个“安全兜底”动机本身不代表配置授权。授权记录必须来自实际确认，代理不能自填批准文本消项。归属证据变化后重新预览，旧 planHash 失效。

本地扫描无法阻止宿主绕过工具直接编辑，也不能证明报告未经人为伪造。通过只表示当前输入和提供的本地证据一致；上线、私服和数据库效果分别保留真实验收责任。项目 CI 应运行本包检查并要求失败退出码阻断合并/部署，不能仅展示报告后继续。

## 回执与执行入口

CLI/MCP校验使用同一编排，回执结束函数只记录结果。未指定runId时沿用当前已选择任务；显式runId或WL_TASK_RUN_ID仍优先。规则、执行器源码和实际读取输入均绑定快照，同版本检测器修正也会使旧回执过期。

普通`validate`可用于定向静态检查，partial不是交付通过；CI变更门使用`review run --base <已存在的基线ref> --json`并消费退出码。无法读取基线、缺少必要证据时review阻断；不能把未验证问题登记成历史基线。

`review`复用已验证的delivery-policy/Maven执行证据回填J2/J3/J4/J5/J8，无需重复提交一份证明。仅声明目标或只有surefire成功不会证明ArchUnit（J1仍需实际架构验收）；未核对到的Java门保持pending。config doctor与context plan分别产生config-doctor/catalog-context-boundary实际回执；后者原buildContextPlan库函数继续纯只读。任务只在所需检查、当前输入和执行证据均满足时通过，不把所有工具永久写成partial。

配置诊断回执只绑定实际配置/部署清单及模块元数据，不把无关Java源文件纳入预算；新增配置或环境信号变化会令旧结果过期，状态读取不增加执行记录。TCP探测复用单一实现，参数作为数据传递；仅在显式probe且唯一运行环境已确定时执行，未知或冲突环境不回退探测DEV，超时为1~30000ms。
