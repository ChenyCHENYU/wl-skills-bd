---
name: unit-test-gen
description: |
  根据契约 customOperations 生成行为契约测试（正常路径/前置拒绝/状态转移/batch 计数），并通过 JaCoCo J8 覆盖率门禁。
  v0.16 起提供 test gen/scenarios CLI + wls_be_test MCP，从契约自动生成关键场景测试骨架。
  测"行为契约"不测"代码镜像"，避免冗余。
  典型触发：「生成单测」「补覆盖率」「Controller 测试」「Mock 测试」「测试生成」「单测」
metadata:
  status: "✅ 已落地"
  stage: "⑦ 测试"
  triggers: "生成单元测试、Mock 测试、Controller 测试、行为契约测试"
---

# unit-test-gen

> v0.16 起提供 `wl-skills-bd test gen/scenarios` CLI + `wls_be_test` MCP，从契约 customOperations 自动生成关键场景测试骨架。测"行为契约"不测"代码镜像"，避免冗余。

## Pre-flight 检查清单

- [ ] 读取 standards/14-test-coverage.md
- [ ] 读取目标 Service/Controller 与对应契约
- [ ] 列出正常、边界、异常、租户与 revision 行为

## 流程

1. 读取公共方法、契约和业务校验，不测试私有实现；
2. Service 用 Mockito 隔离直接依赖，覆盖成功、业务异常、租户和乐观锁。标准更新与声明 `expectedRevision` 的单条命令需覆盖原版本重放和影响行数为零。带业务唯一键的标准更新在数据库集成测试补齐零行冲突。隔离环境并发提交相同版本只允许一次生效，模拟丢响应后仍以原版本重放，再核对主键、版本和业务数据。
3. Controller 用 `@WebMvcTest`/MockMvc 覆盖权限、Bean Validation、路径和响应包装；
4. 方言相关 Mapper 使用对应数据库的集成测试；
5. 执行 `mvn verify -Pwl-quality`，以 JaCoCo 实测补齐分支；
6. 跨服务 request/response DTO 使用真实 `ObjectMapper` 按实际命名策略执行对象→JSON→同类型对象往返，并逐字段断言；不得只验证序列化输出。
7. 再执行任务规则子集；全量交付执行 B1~B34 与完整质量门，确认测试代码本身也合规。
8. API/E2E 前置验证登录 token、company/tenant、权限与环境；写后读必须使用同一租户。缺公司上下文应标为测试前置失败，不得误报“写入成功但查询不可见”。
9. 查询至少覆盖正向命中、无命中、重置和分页上限；业务去重覆盖新增、更新排除自身、他值冲突和软删重建；批量操作覆盖 selected-only 正向、少选、跨组/不一致/状态拒绝，并对每个负向断言零写入。
10. 新增组件或变更构造器/注入方式时，按 `standards/14-test-coverage.md` 的 Bean 构造装配验证注册目标类、刷新最小真实上下文并按类型取 Bean；必要依赖可以替换，目标组件不能替换或以手动工厂绕过构造选择。运行对应测试，记录实际结果；不能执行则标为装配未验证，不默认启动会访问真实服务的完整应用。

## 约束

外部多步骤写、主事务与 Outbox、平台异常或自定义 Mapper 改动，按 [失败场景与真实边界回归](../../../guides/integration-failure-contracts.md) 选择测试。状态型 stub 应模拟远端已执行但回执丢失；不要只 mock 成功响应。真实 Spring/平台 handler、事务代理和 XML 回归按改动边界建立，H2 不替代方言验证。可继承的协议模板必须有连接真实适配器的具体子类，零测试不能通过执行证据校验。

复制与完工分别断言目标物件和站别的状态变化；覆盖必经开关关闭/配置缺失可见、允许后补的计划缺失、提供方可接受形态确实发出调用、真实编码器和固定成功/常量覆盖的负例。存在 outbox 时加无新业务积压、提交后退出、领取后退出回收及重试终态。`NOT_SUPPORTED` 的测试须核对外层是否已结束，不能只看被调方法无事务。按契约选择实际适用场景，避免给普通 CRUD 强加所有集成回归。

用现有 binding `verification` / `requireExecution` 关联本轮 JUnit 与输入指纹；项目批准的关键链路登记 `requiredIntegrationBindings`。事故测试被删除须有等价保护接替，不用减少测试、跳过或陈旧报告换取通过。静态调用匹配、单元状态 stub、数据库方言和真实 SIT 分别报告。

- Java 8、JUnit 5、Mockito、AssertJ；
- 测试类 `{被测类}Test`，方法 `should_{result}_when_{condition}`；
- 不依赖真实外网、生产数据、共享状态或执行顺序；
- 不用 `skipTests`、扩大 excludes 或降低阈值规避 J8；
- 完成摘要只报告实际测试结果和 JaCoCo 数值，不写“预估覆盖率”。
