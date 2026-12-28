---
name: code-fix-be
description: |
  根据 review/B1~B34/项目断言建立分级修复计划。只有满足确定性前置条件的 B3/B5，或项目批准的单次精确替换可自动修改；
  建议补丁和业务语义项不自动应用。所有写入必须 planHash + 显式确认 + 备份 + 强制复扫/失败回滚。
  典型触发：「修复规范问题」「按审计报告改」「修违规」「批量整改」
metadata:
  status: "✅ 已落地"
  stage: "⑨ 修复"
  risk: "🟡 中风险（受控写代码）"
  triggers: "修复规范违规、按审计报告改代码、自动修复"
---

# code-fix-be

## Pre-flight 检查清单

- [ ] 读取 standards/index.md 与偏差报告
- [ ] 自动修复白名单：B3/B5 + 项目 quality-assertions 中批准的单次精确替换
- [ ] ⚠️ 其他规则不自动猜权限、字段、租户、异常或业务结构
- [ ] ⚠️ apply 必须使用刚刚预览的 planHash 并显式确认

## 可执行流程

```bash
# 先分级，不修改
wl-skills-bd fix advise --module <module> --json

# 预览，零写入
wl-skills-bd fix plan src/main --rules B3,B5 --json

# 评审 actions/manual 后应用
wl-skills-bd fix apply src/main --rules B3,B5 \
  --plan-hash <hash> --confirm

# 项目/平台精确断言修复
wl-skills-bd fix policy plan --assertions <ID> --json
wl-skills-bd fix policy apply --assertions <ID> --plan-hash <hash> --confirm
```

MCP 对应工具为 `wls_be_safe_fix`：默认预览；正式写入传 `confirmApply: true` 和相同 `planHash`。

## 自动修复白名单

| 规则 | 只有满足以下条件才自动修复 | 修改 |
|---|---|---|
| B3 SELECT 星号 | 同 Mapper XML 存在非空、无星号、无 `${}` 的 `BaseColumns`，且列别名与查询别名一致 | 用 `<include refid="BaseColumns"/>` 替换星号 |
| B5 缺事务 | 定位到 public 写方法，且没有 `javax/jakarta.transaction.Transactional` 冲突 | 加 Spring `@Transactional(rollbackFor = Exception.class)` 和精确 import |

不满足前置条件时进入 `manual`，不会做部分猜测。

B5 涉及明确外部发送、有限调用链到达预算或声明的委托无法解析时进入人工项，不自动给整条编排加事务。排查系统错误、同步数据不可见或重复副作用时，先按 [失败阶段与协议边界](../../../guides/integration-failure-contracts.md) 复现，再决定修改哪一层；不编造业务归属、站号、编号或重试语义。

## 运行故障与日志验证

排查后端故障，或改动跨服务写入、消费和恢复逻辑时，在定位前与修复验证后主动核对可访问的对应实例日志。已有监控告警也作为输入；无日志权限、缺失时间窗或脱敏报文时明确待补，不用源码检查通过代替运行正常。

`wl-skills-bd troubleshoot --file logs/app.log --target <项目> --run-id <id> --json` 与 MCP `wls_be_troubleshoot({logFile:"logs/app.log",runId})` 只读最近至多 1MiB，返回分类、窗口/行号和哈希，不返回正文。优先关注 OOM、栈溢出、崩溃、异常重启、数据库、消息丢失/消费失败和性能信号。日志信号只是线索，关联部署版本、请求与源码再最小修复、复现同一失败路径并复查新增日志。

提交后读到旧值、关联模块未同步时，用 `troubleshoot --readback evidence/save.json --run-id <id> --json` 或 `wls_be_troubleshoot({readbackFile:"evidence/save.json",runId})` 核对已采集的脱敏样本。按[前后端契约](../../../guides/frontend-backend-contract.md)核对写入方和关联模块，缺少写响应先查原记录。离线通过仍需验收实际联调。

持续监控使用用户已授权的现有监控，不新建轮询服务、开关或定时器；单次巡检不能保证之后无故障。不能自动扩内存/池、重启服务、清队列、跳水位或全链重放未知写结果。B33 水位提示按人工项处理：不得把 `>=` 机械替换成 `>`，也不为规避提示引入 outbox。

项目断言修复不执行正则或命令，只在登记文件中对 `before` 精确命中一次时替换为 `after`；0 次或多次都降级人工。写后断言复验未通过或出现新增回归时恢复备份。

## 明确禁止自动修复

| 规则 | 原因 |
|---|---|
| B1 | 权限码和公开接口豁免属于安全/产品决策，不能从方法名猜 |
| B2 | `@Operation` 文案是公开 API 语义，机械 TODO 会污染文档 |
| B4 | `${}` 可能代表列名、表名或排序，直接换 `#{}` 会改变 SQL 语义 |
| B7 | 租户谓词涉及别名、JOIN、拦截器和参数来源，必须评审 |
| B8 | 业务异常码和消息不能由工具臆造 |
| B6/B9/B10/B11 | 分域、拆类、拆方法和复杂度治理是结构重构 |
| B12 | Javadoc 必须描述真实业务契约，禁止生成空话 |
| DDL/权限分配/API 破坏性变更 | 必须走 DBA、权限中心或契约评审流程 |

## 写入与复扫保证

1. plan 输出每个文件的 before/after hash 和逐项 edit；
2. apply 缺确认或 hash 不符时零写入；
3. 写前重新扫描，任何漂移使 plan 失效；
4. 所有目标先备份到 `.wl-skills/state/bd/backups/fix/`；
5. 多文件写入失败时从备份回滚；
6. 写后强制执行同范围规则复扫；全量审计范围为 B1~B34；
7. 生成 `reports/FIX_BE_<planHash前12位>.md`，同一计划重新应用时以本轮 `backupId` 区分报告，保留历史记录；
8. 核对 `closure.scope`、`scanComplete`、`selectedOk` 及实际未处理项。同范围的选中规则通过只说明本次静态复扫结果，局部扫描不能判定 `projectOk`；
9. 复扫遗漏修改文件、引入新问题或报告失败时恢复备份。返回 `unresolved` 时按 `backupId` 比对列出的文件，保留并发修改；
10. 项目精确替换还要核对引用同一文件的其他模块。原断言因修改失活或关联模块出现新问题时恢复备份。配置预览仅展示可修复数量与文件，无法自动处理的项保留人工复核。

## 完成摘要

```text
✅/✖ code-fix-be
  - 自动修改文件：N
  - 人工项：M
  - fixed / remaining / regressions：A / B / C
  - 项目 error：before → after
  - 备份：backupId
  - 报告：reports/FIX_BE_<hash>.md
```

## 变更记录

- 2026-07-18 v1：实现 B3/B5 严格白名单、planHash、确认门、备份回滚、漂移阻断和强制复扫；移除不安全的“万能自动修复”承诺。

## 注释交付

读取 `../../../standards/19-design.md` §9 的单一权威规范。对本次新建/实质修改的类和业务方法说明实际模块、职责、租户/事务/版本与副作用边界；保留有效历史。事实不足列 gap，不能从方法名编造幂等或异常。结合契约复核业务语义，分别报告 B12 正文与实际 Checkstyle 格式结果；同 runId 回查真实执行证据。无需兄弟包或 harness。

## 变更交付证据

涉及 Bean、公共接口/JAR、表结构或配置时读取 [变更交付检查](../../../guides/change-readiness.md)。同 runId 执行 validate/review/status；未验证项不以 mock、本机缓存、DEV 成功或文件已生成替代。配置先确认负责人和实际授权，不擅改运维文件。

巡检和后续复验沿用任务 runId。工具完成与风险通过需分开报告，先列异常类型、文件和窗口行号，修复效果单独验证。涉及事务跨服务时用包含调用方和客户端声明的模块执行 B20，关注调用链未解析提示，B21 仅检查支持的 HTTP 用法。
