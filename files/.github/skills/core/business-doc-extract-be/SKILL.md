---
name: business-doc-extract-be
description: |
  从旧后端代码定位业务文档来源，返回 Java 声明和 Mapper 语句的文件及行号。
  业务说明按来源整理为草稿，业务含义待人工确认。
  典型触发：「接手陌生模块」「整理业务文档」「这模块业务是啥」「业务说明」
metadata:
  status: "🟡 部分落地"
  stage: "②预 业务理解"
  triggers: "抽取业务文档、阅读旧代码生成业务说明、业务理解"
---

# business-doc-extract-be

## Pre-flight 检查清单

- [ ] 读取 standards/index.md             → 仅用于结构理解，不写代码

## 前置检查

- [ ] 目标模块可定位（包路径 / 表名 / 接口路径任一）
- [ ] 表注释 / Entity Javadoc / 旧业务文档可参考

## 先取得可核对的来源

在模块 Catalog 有效时，用 `wl-skills-bd context plan --module <模块> --task "抽取业务文档" --run-id <任务ID>`，或用 `wls_be_context` 传入相同的 `module`、`task` 和 `runId`。仅取当前模块预算内的源码，`businessSources.anchors` 最多列 24 条 Java 类型、显式 public 方法和 Mapper XML 语句的文件及行号。先核对这些位置，再写业务说明。来源不足时查看 `omitted`、`unusableFiles` 和 `omittedContextFiles`，不要把未检查范围写成事实。

`business-document-sources` 仅证明已定位符号。`business-document-review` 仍待核对业务语义，工具不会自动写入文档或确认推断。

## 输入源（优先级）

1. **Controller**：`@Operation` 描述 + 方法名动词
2. **Service 接口注释**：Javadoc / `@since`
3. **Entity / 表注释**：字段语义来源
4. **Mapper XML**：复杂查询揭示统计 / 报表口径
5. **常量类 / 枚举**：状态值与状态机
6. **既有业务文档**（如有）：交叉验证

## 产物模板

`docs/business/{module}.md`：

```markdown
# {模块} 业务说明 · 反向抽取 v{x.y}

## 1. 模块定位
- 业务领域：
- 上游 / 下游：
- 关键利益相关方：

## 2. 核心实体
- {Entity}：作用、生命周期

## 3. 字段语义
| 字段           | 类型        | 业务含义           | 取值范围 / 枚举         |
| -------------- | ----------- | ------------------ | ----------------------- |
| categoryCode   | String      | 分类编码（业务唯一） | 字母+数字，≤64        |
| status         | String      | 状态                | 0=待提交 1=审核中 2=已通过 |

## 4. 状态机
mermaid 状态图（如适用）

## 5. 关键业务规则
- 业务唯一性约束
- 跨表联动规则
- 软删除策略
- 租户隔离规则

## 6. 待确认事项
（标注 ⚠️，由业务侧确认）
```

## 约束

- **不改任何代码**
- 不确定的业务含义必须标 ⚠️，不要瞎猜
- 状态值若是数字字符串，必须从枚举类 / 常量类找到来源

## 交付说明

展示实际模块和 runId，列出引用位置、未读取范围和待确认的规则。只在用户要求并已实际保存文档时报告产物路径。仅完成定位时保留 `business-document-review` 待办。
