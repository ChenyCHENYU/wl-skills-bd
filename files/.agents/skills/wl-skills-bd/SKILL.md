---
name: wl-skills-bd
description: 仅用于自身已接入本包的 Java 后端项目。接口、DDL、Spring 装配、公共 JAR、MyBatis SQL、事务、Feign、零行更新、保存后不同步、消息死锁或死信、增量水位、日志排查、文档提取、测试生成与配置归属。Use for backend bugs, stuck consumers and build failures. 不继承父目录安装，不适用移动端或未接入项目。
---

# WL 后端任务入口

在目标模块所属的项目根工作。以该项目安装清单、直接依赖或 `.wl-skills-scope.json` 为准。聚合目录、上级或兄弟包不构成接入。原始任务和目标分别传入，保留禁止、预览与只读限制。

用户只说故障现象时，同样把原话和所在模块传给 `wls_be_task` 或本地执行器。若返回 `projectPolicies`，先核对本次模块的业务口径。冲突先报告，不擅自加过滤条件、改单位、重置水位或重放消息。

消费成功却没更新时，核对影响行数、事务和重试记录。需回读多个模块时先列明 `expected.linkedRoutes`，逐个核对业务键和字段。仅受理、缺回读或缺运行证据时，指出具体待验项。

- 仅说明和计划用 `route --input "<原话>" --target .` 或 `wls_be_task` 的 `mode: "route"`，按需读取结果列出的规范，不扫描、不写入。
- 若项目在 `quality-tools` 安装本包，优先用 `node quality-tools/node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js` 执行下列命令。分析提交问题时用 `fix advise --staged --json` 只读核对暂存文件与规则，区分未暂存修改和拟提交内容。解释修改依据并补充必要用例，显式获准后再修改。不要自动暂存、启动其他代理或用本机结论代替 Gate 验收。
- 实际任务用 `node node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js task --input "<完整任务>" --target . --json`。本地不可用时，使用本项目同版本的 MCP `wls_be_task`（`mode: "task"`、`input`），或只复用同版本缓存 `npx --offline --yes --package @agile-team/wl-skills-bd@0.47.2 wl-skills-bd task --input "<完整任务>" --target . --json`。缺执行器、版本不符或审批受阻时明示未执行，不自动下载。
- 首条进度按 `notice.summary` 说明匹配技能、实际工具与待检项。只读本次返回的 Skill 和标准，项目覆盖项优先。遵守 `action.mode`、`checksAllowed` 和授权。缺口先补材料，组合任务仅在关键选择不明时追问。写入遵循预览、核对 planHash、确认、执行、复验与回滚约定。
- 复用同一执行器及跨包 `--run-id` 或 `WL_TASK_RUN_ID`，运行 `validate --run-id <runId> --json` 或 `wls_be_validate`，以 `status --run-id <runId> --json` 或 `wls_be_task` 的 `mode: "status"` 收尾。列出实际工具、验证结果和未验证项。路由和文件快照不能证明宿主已加载、Java 编译或服务已启动。静态诊断用 `doctor-host --host <宿主ID>`。
