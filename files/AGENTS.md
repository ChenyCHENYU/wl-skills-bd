# WL Java 后端任务入口

只用于目标项目自身已接入 `@agile-team/wl-skills-bd` 的 Java 后端任务。父工作区、兄弟项目、模型名称和目录存在不能证明接入或技能加载；移动端、未接入项目不适用。

先确认目标项目本地执行器与入口版本一致，再从项目根运行 `node node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js task --input "<完整任务>" --target . --json`。没有 npm 本地依赖时，使用本包原生技能入口列出的同版本离线命令。缓存缺失则报告“前置条件缺失，尚未执行”，不自动联网下载或切换 latest；后续命令复用同一执行器与版本。编辑前展示真实 `notice`：匹配技能或基础约束、实际工具、待检查项和 runId（版本在详情）；失败或版本漂移必须明示。

规范、技能、模板和 schema 默认留在 npm 包内，按 task 返回的物理绝对路径读取所需 Skill/标准；项目同路径的覆盖项优先。不要假设项目中存在完整 `.github/skills`、`.github/standards` 或 `.wl-skills-bd/capabilities.json`；能力清单使用 `capabilities --json`。不要一次读取全部规范。需要完整离线文件树时显式选择 `--integration expanded`。

遵守任务返回的 `action` 边界、后端安全写链与项目实际事实。工程写入继续使用 preview → planHash → confirm → 原子写 → 复验 → 回滚；不要因匹配技能就增加用户未要求的动作。

结束运行实际 `validate` 或对应执行工具，再用同一 `--run-id` 的 `status --json` 展示检查覆盖与新鲜度。计划、入口存在和文件哈希不证明已执行；Java/Maven 门须有独立实际运行证据。同一任务跨已安装适用的包复用 runId，无需安装其他 WL 包。

接入按 `package.json` 的 `wlSkills` 或 `.wl-skills/config.json` 选择宿主；默认 compact，仅通用 `.agents/skills` 入口。宿主加载、模型读取与执行结果分别核验。项目配置、契约、文档、测试和凭据仍归项目管理。
