# 维护

用于健康检查、轻量图谱整理和周期维护。

## 检查项

- 缺失根目录：`audit`、`concepts`、`references`、`synthesis`、`comparisons`、`contradictions`。
- 缺少 6 个必备 `custom-*` 属性的页面。
- 重复标题或近似文档路径。
- 无效块引用。
- 概念页的知识核是否完整：摘要、2–5 条带来源定位的核心结论、一个主类型模块和 `## 来源`。这项需读取页面后判断。
- 已写 `## 关联` 的页面，关系标签、块引用和理由是否完整。

没有 `## 学习覆盖` 或关联的概念页不属于缺陷；若需检查或修复闪卡牌组注册，交由 `siyuan-flashcard` 处理。

## 健康指标

### 1. 元数据完整率：目标 ≥ 95%

缺少任一必备 `custom-*` 字段的页面：

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath FROM blocks b WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND b.hpath NOT LIKE '/audit/%' AND b.id NOT IN (SELECT block_id FROM attributes WHERE name LIKE 'custom-%' GROUP BY block_id HAVING COUNT(*) >= 6) LIMIT 500
```

### 2. 来源覆盖率：目标 ≥ 80%

`concepts/`、`synthesis/`、`comparisons/`、`contradictions/` 中 `custom-sources` 为空的页面：

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath FROM blocks b WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND (b.hpath LIKE '/concepts/%' OR b.hpath LIKE '/synthesis/%' OR b.hpath LIKE '/comparisons/%' OR b.hpath LIKE '/contradictions/%') AND b.id NOT IN (SELECT block_id FROM attributes WHERE name='custom-sources' AND value != '') LIMIT 500
```

### 3. 图谱观察

以下查询列出没有入链和出链的页面。它只用于发现值得人工检查的主题，不设比例目标，也不自动补关联：

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath FROM blocks b LEFT JOIN refs r_in ON r_in.root_id = b.id LEFT JOIN refs r_out ON r_out.block_id = b.id WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND b.hpath LIKE '/concepts/%' AND r_in.root_id IS NULL AND r_out.block_id IS NULL LIMIT 500
```

只有页面之间确有前置依赖、延伸学习、替代方案、实现或依赖、对比关系时，才补块引用。

### 4. 过期页面：目标 ≤ 10%

90 天未更新的页面：

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath, a.value AS updated FROM blocks b JOIN attributes a ON a.block_id=b.id AND a.name='custom-updated' WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND b.hpath NOT LIKE '/audit/%' AND a.value < 'YYYY-MM-DD' LIMIT 500
```

把 `YYYY-MM-DD` 替换为 90 天前的日期。

## 安全默认值

先报告，再编辑。破坏性动作必须取得明确批准。

可在汇总后执行的非破坏性修复：

- 补齐缺失的 6 个 `custom-*` 属性；
- 补充已确认存在的真实关联。

用 MCP `ref` 按文档 ID 检查反链。
