---
name: wl-skills-bd
description: Java 后端接口开发、字段变更、代码检查与修复、事务和 SQL 审计、MQ/HTTP 集成、测试生成及数据环境安全。用于目标自身已接入本包的后端项目；不继承父目录安装，不适用移动端或未接入项目。
---

# WL 后端任务入口

显式调用示例：`$wl-skills-bd 请在 <项目绝对路径> 中 <完整任务>，先展示 task 回执，再执行授权范围内的工作，结束展示同 runId 的 status。` 支持原生技能的宿主可按名称调用；其他宿主先读取本文件再执行下方本地命令。模型名称或安装成功不能证明宿主已经加载技能。

首条进度用 `notice.summary`（旧版用 `notice`）说明匹配了哪个技能、执行工具是否已运行、还有什么待检查。实际调用 MCP 后再报真实工具名和结果；结束用同一 runId 核对。包版本放在详情，失败说清原因，不能把路由命中说成技能已加载。

此入口仅帮助宿主发现本包；业务约束以 `capabilities --json` 和 task 返回的 canonical `SKILL.md`、标准物理路径为准。规范与模板默认留在 npm 包中，项目覆盖项优先；不要要求项目复制完整规则树，按需读取即可。

先确认目标项目自身的接入证据（本包安装清单、直接依赖或 `.wl-skills-scope.json` 显式启用），再判定任务。只在目标已接入且平台适用时读取规则；父目录安装、兄弟包、Vue 文件或触发词不能证明接入。未接入的开源项目不套用规则、不建议自动安装；UniApp/小程序/App/PDA/移动 H5 不适用。跨项目目标分别判定，沿最近项目边界停止，不能越过未接入子项目找父清单。工具返回 `scope` 作为静态范围证据，宿主加载仍需实际事件。

动作边界：显示真实回执中的 `action.mode`、`checksAllowed` 和 `ruleRefs`。历史引用与明确禁止的动作不参与技能评分。只解释或只列计划时可以读取相关规范，不能因为命中了生成/修复技能就自动检查或改写业务文件。检查许可仅表示任务动作；业务写入仍遵循用户授权和本包原有流程。非适用项目不加载规范。 只解释或核对适用规则时，使用 CLI `route`/`explain`，或 `wls_be_task` 的 `mode: "route"`/`"explain"`。有实际后续工作才建立 `task` 记录。

多项目工作区先沿目标路径向上找到本包安装清单与项目 AGENTS，切到该项目根再调用工具；不要以聚合工作区根代替 projectRoot，也不要在聚合根安装。不同项目分别保存项目身份，同一用户任务复用 runId。

1. 从后端项目根优先执行版本一致的本地命令 `node node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js task --input "<完整任务>" --target . --json`。本地命令不可用时，使用已连接、同项目同版本的 MCP `wls_be_task`（`mode: "task"`、`input`），结束用同一工具的 `mode: "status"` 和同一 `runId`。Java 工程也可复用已有同版本缓存：`npx --offline --yes --package @agile-team/wl-skills-bd@0.43.0 wl-skills-bd task --input "<完整任务>" --target . --json`。均不可用时，报告“缺少可用执行器，任务尚未执行”。后续命令复用同一执行器与版本，明确报告命令失败、版本漂移或前置条件缺失。
2. `matched` 或 `baseline` 只代表任务判定，按返回路径读取 canonical Skill 和标准。`ambiguous` 先结合完整用户请求判断：已明确要求的组合步骤可拆成独立 task 并复用 runId；只有影响实现且上下文无法确定的选择才询问。`gap` 明示缺口并保留规则建议，`not-applicable` 表示本包不适用。
3. task 只生成计划，文件哈希仅证明文件快照；模型对读取或执行的陈述标为“模型声明”。所有代码/配置写入继续使用已有 planHash、确认与回滚链。
4. 执行 `validate --run-id <runId> --json` 或 MCP `wls_be_validate` 获取真实检查回执；Java/Maven 门和运行验证必须另有实际证据。用 `status --run-id <runId> --json` 核对检查覆盖与新鲜度。静态入口诊断按当前实际宿主选择：ZCode 使用 `doctor-host --host zcode --json`，Codex 使用 `doctor-host --host codex --json`；复用前述同版本执行器，入口存在不代表宿主已经加载。

同一用户任务跨已安装且适用的包复用同一 `--run-id <id>` 或 `WL_TASK_RUN_ID`；本包仍可独立使用，无需安装其他 WL 包。
