# 初始化与配置

创建、检查或切换当前思源知识库笔记本时使用本文件。读写走已连接的官方思源 MCP。

## 预检

确认 MCP 里能看到 `notebook` 和 `document`。用 `notebook` 列出笔记本，记下要使用的笔记本 ID。目标笔记本在思源里必须可写。

## 配置

配置只从一个位置读取：

1. 读取 `~/.siyuan-wiki/config`；这是唯一配置文件。
2. 文件不存在时，从 MCP `notebook` 的列表里取得笔记本 ID，并按下方模板创建配置。

### 必填字段

- `SIYUAN_NOTEBOOK_ID`：不可变的笔记本 ID，例如 `20241205084226-rl6jd3a`。创建文档和 SQL 的 `box` 条件都使用它。

可选字段：`SIYUAN_FLASHCARD_DECK_ID` 仅在使用 `siyuan-flashcard` 为知识库页面制卡时按需写入与读取，初始化知识库时不要求配置。

文档路径是笔记本内 hpath，例如 `/concepts/my-page`。不要把笔记本名称拼进路径，也不要在配置里再存一份笔记本名称。

### 配置模板

`~/.siyuan-wiki/config` 不存在时，按用户提供的信息生成：

```toml
# siyuan-wiki —— 全局配置唯一来源
SIYUAN_NOTEBOOK_ID="<从 notebook 列表填入>"
```

## 目录结构

用 MCP `document` 先创建父文档，再创建子文档。创建前用 SQL 按 `box` 和 `hpath` 查询。已存在就不要再 create，同路径再创建会多出一篇路径相同的文档，不会覆盖旧文档：

```text
audit
concepts
references
synthesis
comparisons
contradictions
```

路径分别是 `/audit`、`/concepts`、`/references`、`/synthesis`、`/comparisons`、`/contradictions`。

## 验证

- 写入前确认该笔记本在思源里可写。
- 用 MCP `sql` 执行下面的语句，应能返回文档：

```sql
SELECT id, hpath FROM blocks WHERE box='$SIYUAN_NOTEBOOK_ID' AND type='d' LIMIT 20
```
