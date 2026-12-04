---
name: siyuan-markup
description: 写思源专有标记、构造只读 SQL，或把 Excalidraw 矢量图嵌进文档时使用。包括块引用、嵌入块、Callout、超级块、图表块，以及 blocks 表查询。列笔记本、创建或修改普通文档时不要加载，那些操作直接用已连接的官方思源 MCP 工具。
---

# 思源标记

思源的读写走宿主已经连接的官方 MCP。工具名、`action` 和字段以客户端列出的 schema 为准，本技能不复述。

只在下面三种情况加载对应参考：

| 要写的内容 | 读取 |
| --- | --- |
| 块引用、嵌入块、Callout、超级块（含嵌套）、高亮挖空、图表、HTML、标签 | `references/markup-guide.md` |
| `blocks` 查询或嵌入块里的 SQL | `references/sql-reference.md` |
| 可继续编辑的 Excalidraw 图 | `references/excalidraw-embed.md`，再运行 `scripts/excalidraw_compose.py` |

普通标题、列表、段落按常见 Markdown 写，不必打开上述参考。

## 三条约束

下列行为在思源 3.8.6 上核对过。

1. 删除、移动、清空未引用资源之前，用一句话复述目标和影响，得到明确同意再调用。话术：「准备执行 `<动作>`，将影响 `<具体对象>`，是否继续？」
2. `block` update 会保留换行，它只替换一个块。多块正文用 `append`。`document` create 不会覆盖已有文档：同一个 hpath 再创建，会多出一篇路径相同的文档。
3. `document` get 不返回正文。读回用 `block` get_kramdown，读标题用 `document` info。不要用 get 的空正文判断写入失败。
