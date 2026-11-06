# WL Java 后端任务入口

只用于目标项目自身已接入 `@agile-team/wl-skills-bd` 的 Java 后端任务；不继承父工作区或兄弟项目。原生发现入口为 `.agents/skills/wl-skills-bd/SKILL.md`，其中说明本地优先与已有同版本离线缓存的执行方式。入口、模型名称或安装成功不证明本次技能已加载。

从实际项目根调用本包 `task --input "<完整任务>" --target . --json`，或已连接且版本一致的 MCP `wls_be_task`。编辑前展示真实 notice：匹配技能或基础约束、实际工具、待检查项和 runId（版本在详情）；缺少执行器、缓存、输入或版本不一致时明示未执行，不自动下载或切换 latest。

能力清单使用同一执行器的 `capabilities --json` 或 MCP `wls_be_capabilities`。只读取 task 返回的 canonical Skill 与标准物理路径，规范、模板、schema 默认留在 npm 包内；不要假设项目存在 `.github/skills`、`.github/standards` 或 `.wl-skills-bd/capabilities.json`。项目实际 Profile、契约与配置覆盖项保持有效，不一次加载全部规则。

遵守 task 返回的 action 边界。工程写入继续走 preview → planHash → 明确确认 → 原子写 → 写后复验 → 失败回滚；Agent 不得自行设置 confirmApply 绕过用户评审。DDL 仅生成迁移和只读验证，不执行数据库写入；数据回填、批量修改、权限发布和角色授权保留对应审批。存量契约先 inspect 分类，仅 crud 可进入 codegen；数据库类型、物理库和项目 Profile 必须取实际工程事实，不猜测。

执行真实 `validate` 或对应工具后，用同一 `--run-id` 的 `status --json` 展示检查覆盖、新鲜度、跳过项和未验证项；Java/Maven 门、平台接线与运行行为须有各自实际证据。计划、文件快照、模型声明与宿主发现不能冒充执行或检查通过。一个任务跨已安装且适用的包复用 runId，无需安装兄弟包。

MCP 连接与工具列表在实际宿主中单独验证；默认使用有界 summary 与分页读取，避免为获取正文重复执行写工具。写入沿用已有 planHash、确认和回滚链；技能路由不授予额外业务操作权限。
