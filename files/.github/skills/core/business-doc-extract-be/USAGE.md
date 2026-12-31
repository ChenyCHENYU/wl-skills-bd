# 从旧代码定位业务说明的依据

在已接入 BD 的后端根目录操作。以下命令以 `order` 为例，换成 `.wl-skills-bd/catalog.config.json` 中声明的模块 ID。

## 1. 确认模块

```sh
wl-skills-bd task "提取 order 模块业务文档" --run-id order-doc
```

可直接说“帮我读懂 order 模块在干什么”。存在多个模块时，指明一个模块 ID，或用 `--target-file` 指向该模块的文件。缺少配置时按提示核对项目目录，不跨项目查找。

## 2. 查看文件与行号

```sh
wl-skills-bd context plan --module order --task "抽取业务文档" --run-id order-doc
wl-skills-bd status --run-id order-doc
```

也可调用 `wls_be_task` 建立任务，再调用 `wls_be_context`，传 `{"module":"order","task":"抽取业务文档","runId":"order-doc"}`。

如目录快照缺失、过期或与项目不符，先运行 `wl-skills-bd catalog plan --module order`。核对计划涉及的文件，获得确认后按计划哈希刷新，重新建立任务再取证。关联契约过期时按提示刷新对应模块。

## 3. 核对来源

- 从 `businessSources.anchors` 打开实际文件和行号。这里最多列出 24 条 Java 类型、有方法体的显式 public 方法和 MyBatis Mapper 语句。只列符号，不返回源码或 SQL 正文。
- 来源少于预期时，查看未列出的符号数、无法解析的文件数和超出上下文预算的文件数。可用 `--keywords` 优先选择目标文件。MCP 返回截断时，用 `response.cursor` 续取同一结果。
- 逐项核对接口、字段和状态机。引用文件与行号，将推测及业务侧确认事项单列。工具只记录检查回执，未自动写出文档。

`business-document-sources` 通过表示已定位来源。`business-document-review` 仍待人工核验，整项保持部分验证。源码改变后重新取证。
