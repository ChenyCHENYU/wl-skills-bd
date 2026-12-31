---
name: convention-audit-be
description: |
  后端工程只读审计：统一 Git 变更、B1~B34、Java 质量门、平台适配、项目断言、供应链、覆盖率和生产 assurance。
  支持 review/full/quick/staged/规则子集，明确新增/基线/豁免、覆盖缺口、执行证据和修复分流。
  典型触发：「规范审计」「代码体检」「全量扫描」「检查代码」「代码质量」「复扫验证」
metadata:
  status: "✅ 已落地"
  stage: "⑧ 审计"
  triggers: "后端规范审计、代码体检、全量扫描、质量检查"
---

# convention-audit-be

本 Skill 只发现和解释问题，不修改源码。确定性结果来自实际执行器；AI 仅补充业务语义、DDL 风险和架构判断。

若任务附带 `decision.audit`，先核对该项目的指令、权限与响应契约。沿用项目构建和回归命令，跳过下文公司的生成、模板、Java 8 和质量门配置。保留原始 B 规则结果，B1 仅反映 Spring 注解，其他框架的实际授权需由项目检查和行为测试另行证明。项目脚本须先核对用途和范围，任务计划不会自行运行它们。

涉及分页联动且已有同一笔请求和响应时，可用包的 `contract.validateHttpExchange` 核对预期路由、请求参数和实际返回。按项目提供的 HTTP 契约或协作清单选择检查。若已掌握用户确认的筛选条件和页码，独立传给 `expected.params`，用 `expected.rowKey` 检查本页缺键和重复键。仅报告脱敏差异。样例通过不能证明真实环境已联通或账号已获授权。

## Pre-flight 检查清单

- [ ] 先读当前任务的 `projectPolicies`。确认模块范围和与通用规则的差异。缺少依据时列出待核对项，不能直接补租户过滤、默认零值或单位换算。
- [ ] 写入或消费故障先核对 B18 的实际影响行数。检查 Mapper 委托方法的返回类型、调用方如何处理零行、消费确认和失败恢复。严禁靠重复提交验证。
- [ ] 涉及 MyBatis 时按 06 复核 B26。修复后重新渲染 SQL，检查实际参数映射和条件分支。涉及增量同步时看 B33，核对排序键及断点重启。

- [ ] 读取 standards/index.md 与本次相关规范
- [ ] 确定扫描范围和 compatible profile
- [ ] 读取 .be-rules-ignore / rules.local.json
- [ ] 检查 JDK/Maven 与质量门接入状态
- [ ] 读取 standards/30 和项目 quality-gate/adapter/assertion/supply-chain 策略（存在时）

## 执行

```bash
# 变更级总控：新增/基线/豁免 + 平台适配 + 供应链 + 覆盖率
wl-skills-bd review run --base origin/main --module <module> --json

# 全量 B1~B34
wl-skills-bd validate <范围> --strict

# 跳过 B9~B12 设计级慢规则，适合快速反馈
wl-skills-bd validate <范围> --quick

# 单点任务只发现、读取并执行指定规则需要的文件；最终交付仍补 full
wl-skills-bd validate <范围> --rules B3,B4,B7,B18

# CI/代码平台
wl-skills-bd validate . --format sarif --output reports/backend.sarif

# 完整 Java 门禁
mvn verify
```

报告支持 text/json/markdown/SARIF。每个问题包含规则、严重度、文件、行列、标准来源和稳定 fingerprint；被 `.be-rules-ignore` 或带理由的单行抑制命中时进入 suppressed，不从记录中消失。JSON/MCP 还必须保留 `coverage` 与 `execution`，证明实际执行规则组、读取文件/字节、缓存命中和跳过原因。

MCP 默认使用统一 `response.mode=summary`。只有定位时提高 `maxItems/maxBytes` 或选择 compact/full；超预算正文用返回的 cursor 续取，不重复扫描。

## 执行器矩阵

| 层 | 执行器 | 重点 |
|---|---|---|
| 变更总控 | review | B1~B34、平台适配、项目断言、供应链、JaCoCo 全量/变更行、基线和豁免 |
| 快速规则 | B1~B34 | 权限/OpenAPI/SQL/事务/租户/异常/规模/复杂度/Javadoc/Redis/敏感写/稳定性/方法安全/敏感日志/Mapper 绑定/数据库事实源一致性/跨服务 DTO 反序列化 |
| 架构 | ArchUnit J1 | Controller→Mapper、层依赖、循环依赖 |
| 规范 | Checkstyle J2 | 命名、import、Javadoc、文件结构 |
| 代码问题 | PMD7 J3 | Java 规则主门禁 |
| 缺陷 | SpotBugs J4 | 字节码缺陷 |
| 格式 | Spotless J5 | Java 8 兼容格式门 |
| 遗留参考 | P3C J6 | 独立 PMD6 legacy profile，非阻断 |

DDL 执行授权、数据回填、权限分配、API 破坏性变更和业务状态机不由静态工具决定，必须明确标成“人工”。

## 修复分流

- 先执行 `fix advise`；B3/B5 且满足严格前置条件，或项目断言声明单次精确替换时，才可交受控 apply；
- B1/B2/B4/B7/B8/B12：提供证据与人工方案，不生成猜测式修复；
- B26：核对扫描前缀、泛型 Mapper 注册和 XML namespace，再跑真实 Maven package/启动查询；
- B31：复用 Source Index 对账契约/迁移显式根；缺表/缺列/无源变更转 db-drift 离线快照确认，不扫描整个工程猜表；
- B6/B9/B10/B11：进入结构重构设计；
- DDL：转 `db-migration`，只生成 diff/恢复说明；
- 修复后必须复跑原范围和 Maven 门禁。
- MQ/HTTP 等平台封装缺口转 `integration-adapter-be`；不得把环境配置当作已接线证据。
- 外部调用顺序、未知结果、存储能力和交付证据按 [集成失败场景](../../../guides/integration-failure-contracts.md) 核对；报告静态标记、执行证据和真实部署的边界。`source-documents.json` 显式分流混合契约文档，未知或损坏输入不能用忽略项掩盖；`delivery-policy.json` 仅在项目启用时参加 review。
- 联调审查核对默认关闭后的实际结果、调用前重复裁决、真实调用与固定成功值、未结束外层事务、outbox 退出恢复和写方幂等；不能只统计格式告警。项目选定的 `requiredIntegrationBindings` 缺绑定、行为或本轮执行证据不能基线化为完成；`callSites` 定位及未解析范围与真实场景结果分开报告。
- 新改职责说明与实际参数来源、事务时点、重试和成功条件一致；已有公共算法/适配优先复用。项目 CI、质量 profile、分支保护和部署版本没有运行证据时保留未验证，不把包自身回归通过当作项目接入通过。

## 完成摘要

```text
✅ convention-audit-be 完成
  - 范围/文件数
  - B 规则 error/warn/info/suppressed
  - J1~J5 各门状态
  - 自动修复候选 / 人工项
  - 报告路径
  - 下一步：fix plan 或人工评审
```

## 变更记录

- 2026-08-24 v0.21.0：规则前置短路、共享扫描上下文、显式执行指标、统一 MCP 预算与质量评测门禁。
- 2026-08-31 v0.24.0：加入 review 总控、项目质量基线、平台适配、供应链、变更行覆盖率和分级修复。
- 2026-07-28 v0.17.8：纳入 B26 Mapper 可发现性与运行绑定闭环。
- 2026-07-18 v1：同步 B1~B12、多格式报告、J1~J6 隔离和安全修复分流。

## 注释交付

读取 `../../../standards/19-design.md` §9 的单一权威规范。对本次新建/实质修改的类和业务方法说明实际模块、职责、租户/事务/版本与副作用边界；保留有效历史。事实不足列 gap，不能从方法名编造幂等或异常。结合契约复核业务语义，分别报告 B12 正文与实际 Checkstyle 格式结果；同 runId 回查真实执行证据。无需兄弟包或 harness。

## 变更交付证据

涉及 Bean、公共接口/JAR、表结构或配置时读取 [变更交付检查](../../../guides/change-readiness.md)。同 runId 执行 validate/review/status；未验证项不以 mock、本机缓存、DEV 成功或文件已生成替代。配置先确认负责人和实际授权，不擅改运维文件。
