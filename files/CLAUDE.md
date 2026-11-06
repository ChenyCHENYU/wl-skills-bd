# WL Java 后端任务入口

读取 `.claude/skills/wl-skills-bd/SKILL.md`，按其中的本地优先、已有同版本离线缓存策略调用 `task --input "<完整任务>" --target . --json` 并展示真实 notice；缺少执行器或缓存则明示未执行，不自动下载或切换 latest。后续命令复用同一执行器与版本，按 task 返回的物理路径按需读取 Skill 和标准。规则、模板默认留在 npm 包内，不假设项目复制了 `.github/skills` 等资源。

只作用于本项目已接入的 Java 后端任务，不继承父工作区或兄弟项目。写入遵循项目授权、preview → planHash → confirm → 原子写 → 复验 → 回滚。执行真实检查后用同 runId 的 status 收口；宿主加载、文件读取与工具执行分别核验，计划不能冒充结果。
