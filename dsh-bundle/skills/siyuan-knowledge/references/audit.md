# 审计

处理审计反馈时使用本文件。

## 审计文档结构

审计文档存放在 `audit/`。与其他知识库页面一样，元数据都通过 `custom-*` 属性保存，正文不写 YAML 元数据头：

| 属性 | 值 | 含义 |
|---|---|---|
| `custom-audit-target` | hpath 字符串 | 被审计页面的文档路径 |
| `custom-audit-target-lines` | JSON 数组 | 目标行号，如 `[10, 12]` |
| `custom-audit-anchor-before` | 字符串 | 锚文本之前的内容 |
| `custom-audit-anchor-text` | 字符串 | 选中的锚文本 |
| `custom-audit-anchor-after` | 字符串 | 锚文本之后的内容 |
| `custom-audit-severity` | warn / error / info | 审计严重程度 |
| `custom-audit-author` | user / system | 提交审计的人或系统 |
| `custom-audit-source` | manual / auto | 审计来源 |
| `custom-audit-created` | ISO 8601 时间 | 创建时间 |
| `custom-status` | open / resolved | 审计处理状态 |

正文使用 `# 审计意见` 和 `# 处理结论` 两段。

## 处理流程

1. 列出未关闭的审计文档：

   用已连接的 MCP `sql` 执行：

```sql
SELECT id,hpath,ial FROM blocks WHERE box='$SIYUAN_NOTEBOOK_ID' AND type='d' AND hpath LIKE '/audit/%' LIMIT 500
```

2. 用 MCP `document` 读取每个审计文档及其目标页面。
3. 按以下顺序定位目标文本：先试 `target_lines`，再试唯一的 `anchor_text`，最后试 `anchor_before + anchor_text + anchor_after`。
4. 判定为 `accepted`、`partial`、`rejected` 或 `deferred`。
5. 接受修改前先读取整页，再用 MCP `document` 整页写回。
6. 在 `# 处理结论` 写入带日期的处理结果，再用 MCP `attr` 将 `custom-status` 设为 `resolved`。

不要删除审计文档。除非用户明确要求物理归档，否则也不要移动它们。
