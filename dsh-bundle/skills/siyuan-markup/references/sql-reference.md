# 思源 SQL 速查

用已连接的 MCP `sql` 工具执行。它只接受只读 `SELECT` / `WITH`。

每条查询都写 `LIMIT`。限定笔记本时写 `box='<notebookId>'`，并选出 `id` 或 `root_id`，方便核对结果属于哪一篇。

嵌入块里的 SQL 另有限制，见 `markup-guide.md`：必须 `SELECT *`（或 `blocks.*`），并且独占一行。

## 主要表

| 表 | 用途 |
| --- | --- |
| `blocks` | 内容块 |
| `blocks_fts` | 全文索引（`MATCH`）。这套库没有 `blocks_fts_case_insensitive`，大小写不敏感已经做在 `blocks_fts` 的分词器里 |
| `attributes` | 块属性（`name`、`value`） |
| `refs` | 引用（`def_block_id`、`block_id`） |
| `spans` | 行内元素 |
| `assets` | 资源引用 |

## blocks 常用列

| 列 | 说明 |
| --- | --- |
| `id` | 块 ID |
| `parent_id` | 父块 ID |
| `root_id` | 所在文档 ID |
| `box` | 笔记本 ID |
| `path` | 存储路径（`.sy`） |
| `hpath` | 笔记本内人类可读路径，如 `/目录/文档` |
| `name` / `alias` / `memo` | 命名、别名、备注 |
| `tag` | 标签字符串，形如 `#x##y#` |
| `content` | 纯文本，已去掉 Markdown 标记 |
| `markdown` | kramdown 源码 |
| `type` | 块类型 |
| `subtype` | 子类型 |
| `ial` | 行内属性 |
| `created` / `updated` | `YYYYMMDDHHMMSS` |

## type 取值

`d` 文档，`h` 标题，`p` 段落，`l` 列表，`i` 列表项，`b` 引述，`c` 代码块，`m` 数学，`t` 表格，`tb` 分隔线（`---`），`s` 超级块，`html` HTML 块，`iframe` 内嵌页，`callout` 提示块，`query_embed` 嵌入块，以及 `video`、`widget`。嵌入块的 type 是 `query_embed`。本库没有 `av`、`audio` 的实例。

标题的 `subtype` 为 `h1` 到 `h6`。列表项的 `subtype`：`t` 任务，`o` 有序，`u` 无序。Callout 的 `subtype` 为 `NOTE`、`TIP`、`IMPORTANT`、`WARNING`、`CAUTION`。已完成任务在 `markdown` 里写成 `- [X]`；`LIKE '%[x]%'` 仍能命中，因为这里的 `LIKE` 不区分 ASCII 大小写。

## 模板

最近更新的文档：

```sql
SELECT id, hpath, content FROM blocks
WHERE box='<notebookId>' AND type='d'
ORDER BY updated DESC LIMIT 5
```

含关键词的段落：

```sql
SELECT id, root_id, content FROM blocks
WHERE box='<notebookId>' AND type='p' AND content LIKE '%关键词%'
LIMIT 50
```

含某标签：

```sql
SELECT id, type, content FROM blocks
WHERE box='<notebookId>' AND tag LIKE '%#项目A#%'
LIMIT 50
```

未完成任务：

```sql
SELECT id, content FROM blocks
WHERE box='<notebookId>' AND type='i' AND subtype='t' AND markdown LIKE '%[ ]%'
LIMIT 100
```

某笔记本下的文档：

```sql
SELECT id, hpath FROM blocks
WHERE box='<notebookId>' AND type='d'
ORDER BY hpath LIMIT 200
```

谁引用了某块：

```sql
SELECT b.id, b.hpath, b.content
FROM refs r JOIN blocks b ON b.id = r.block_id
WHERE r.def_block_id = '<targetId>'
LIMIT 50
```

全文索引：

```sql
SELECT id, content FROM blocks_fts
WHERE blocks_fts MATCH 'content:关键词'
LIMIT 20
```

`MATCH` 支持 `*`、`AND` / `OR` / `NOT` 和 `"短语"`。
