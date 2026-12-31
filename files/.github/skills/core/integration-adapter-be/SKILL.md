---
name: integration-adapter-be
description: |
  将项目或平台已有的 MQ/HTTP/集成封装接入机器契约、质量门和受控实现链。
  适用于“接入 MQ”“适配平台消息封装”“检查 Producer/Consumer 接线”“集成质量门”；不替平台选择 SDK、Topic、ACK 或幂等语义。
metadata:
  status: "✅ 已落地"
  stage: "⑦ 集成适配"
  risk: "🟡 中风险（项目模板只新增文件）"
  triggers: "MQ 对接、平台消息封装适配、Producer Consumer 接线、集成质量门"
---

# integration-adapter-be

目标是验证并衔接项目真实封装，不建立第二套 MQ SDK 或平台规范。

已有公共 Service/Feign/DTO 能完成的单次复制、完工等调用优先直接复用。新增 outbox、锁或跨库预检必须对应已确认业务需求；调用方只校验自身不变式与契约入参，不擅自重复提供方业务裁决。完整决策与验收按下方指南读取，不为普通调用自动增加异步框架。

## Pre-flight 检查清单

- [ ] 读取 standards/22-resilience.md 与 standards/30-change-review-integration-adapter.md
- [ ] 确认项目维护的 integration-adapters.json 和目标 binding
- [ ] 区分环境可用、内部 Inbox/Outbox、实际 Transport 和运行证据
- [ ] ⚠️ 未配置适配描述符时只报告 not-configured，不猜平台 API

## 只读检查

```bash
wl-skills-bd integration adapters --module <module> --json
wl-skills-bd review run --base origin/main --module <module> --json
wl-skills-bd review run --module <module> --json
```

按项目描述符核对契约 integrationId、依赖、配置、Producer/Consumer、测试及项目要求的能力标记，输出 `declared → dependency → configured → wired → tested → runtime-evidenced` 成熟度。

新增外部写、排查协议前提或需要执行证据时，读取 [集成失败场景与交付证据](../../../guides/integration-failure-contracts.md)。从实际协议声明 `integrations[].behavior` 的投递、启用与阻断归属，不靠报错文案猜对方数据或部署原因；非幂等写结果未知时先核验，不重放整条链。旧配置的 `tested` 是静态标记；严格模式用 binding `verification` / 方向 `requireExecution` 核对 JUnit、场景和当前输入指纹，不能将 `ready` 描述成已实连。

项目确定的关键链路登记 `quality-gate.json.requiredIntegrationBindings`，以 `callSites` 绑定实际方法和调用，缺 binding/行为/执行证据即阻断。未采用时如实显示未验证。必经链路不能因默认关闭开关静默成功；outbox 需验证持续驱动和退出恢复；`NOT_SUPPORTED` 不能作为外层事务已提交的证明。

同一数据库不等于不同服务共享本地事务：Feign 调用的远端连接看不到本地未提交数据，调用成功也不随本地回滚自动撤销。先确认数据所有者和提交时点，复用已存在的公共 Feign/DTO；项目已有治理可满足时直接使用，不同时再叠另一条 HTTP、outbox 和补偿路径。保留有依据的幂等与未知结果保护，不按“复杂”或文件名自动删除。

涉及消息、水位或恢复的改动，先检查日志和已有运行证据，再验“无新业务仍能投递”“认领后崩溃恢复”“远端已成功但本地完成回写失败/0行”；成功必须对应真实状态，不能 `done++` 或入队后直接当成功。有限增量扫描需测试同水位行数超过批量上限、分页进展与重启，B33 仅提供窄范围源码提示，不替代这些测试。没有实际适配声明时 `not-configured` 表示未覆盖，不表示链路正常。

## 受控实现

新增跨系统调用直接按业务条件执行，使用 `activation.mode=always-on`。不添加功能开关、默认关闭项或隐藏跳过路径。核对未发起、已拒绝与结果未知，未执行不得报告成功。已有开关只核实实际效果，不自动改动。

只有描述符提供项目内模板和 recipe 时才能生成：

```bash
wl-skills-bd integration plan --binding <id> --recipe <id> --var className=X --json
wl-skills-bd integration apply --binding <id> --recipe <id> --var className=X \
  --plan-hash <hash> --confirm
```

实现层只新增文件；目标已存在、变量缺失、模板越界、计划漂移或受保护环境未授权时零写入。生成后重新执行适配检查和项目编译/测试；业务 Handler、Topic、Group、消息字段与幂等算法仍由评审契约提供。

## 完成条件

- 描述符和 binding 通过机器校验；
- 项目要求的阶段/能力均有精确证据；
- 生成文件来自项目模板且未覆盖存量实现；
- 增量 review 明确标记 partial，交付前 full review、Maven 测试和运行证据如实记录；
- 不把“环境存在 MQ”写成“模块已接入”。
- 复制、完工与后续业务效果分别验收，不用入队、HTTP 200、固定返回数量或已有数据代替真实完成；项目 CI 与部署采用情况单列。
