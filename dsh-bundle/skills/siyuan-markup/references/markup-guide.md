# 思源书写规范

常规 Markdown（标题、列表、段落、表格、代码块）按常见写法即可。下面只记思源自己的语法。写入时把这些字面量交给已连接的 MCP，由它按 markdown 追加或整页写入。

## 内容块

块 ID 形如 `20240813004931-q4cu8na`（时间戳 + 7 位随机）。

| 类型 | type |
| --- | --- |
| 文档 | `d` |
| 标题 | `h` |
| 段落 | `p` |
| 列表 / 列表项 | `l` / `i` |
| 引述 | `b` |
| 代码块 | `c` |
| 表格 | `t` |
| 数学 | `m` |
| 超级块 | `s` |
| 提示块 | `callout` |
| 嵌入块 | `query_embed` |
| 分隔线 | `tb` |
| 内嵌页 | `iframe` |

可包含其他块的容器：文档、列表、引述。

## 块引用

```text
((块ID "锚文本"))
((块ID '锚文本'))
```

双引号是静态锚文本，显示后不再跟随目标。单引号是动态锚文本，跟随定义块更新。知识库页面之间优先用单引号。

- 锚文本必须包在引号里。
- 不要写成 `[文本](id)`。标准链接用 `[标题](siyuan://blocks/<块ID>)`。
- 动态锚文本默认最长 5120 字符。

## 嵌入块

```text
{{ SELECT * FROM blocks WHERE type='p' AND content!='' AND root_id!='<当前文档ID>' ORDER BY updated DESC LIMIT 5 }}
```

- `{{ }}` 独占一行，与上一段之间留空行。前面紧挨文字时，思源会把它当成普通段落。
- 嵌入块的 type 是 `query_embed`。`SELECT` 使用 `*` 或 `blocks.*`。3.8.6 上，写出列名也会存成嵌入块；MCP 读到的 DOM 不带渲染结果，列名是否仍显示为空要在编辑器里看。MCP `sql` 取数据时可以只选需要的列，那条路径不渲染嵌入块。
- 可以 `JOIN` 其他表做筛选，但选出的必须是完整 `blocks` 行。
- 查询会命中当前文档时，加上 `root_id != '<当前文档ID>'`。
- 任务是否勾选看 `markdown`。未完成是 `- [ ]`，已完成落盘是 `- [X]`。`content` 里没有勾选框。`LIKE '%[x]%'` 仍能命中已完成项。
- SQL 能查到、界面却显示没有符合条件的块时，是「设置 → 搜索 → 类型」把该类型关掉了。先用 MCP `sql` 确认语句有结果，再请用户打开对应类型。

## 标签

思源标签首尾都要有 `#`：

```markdown
这段文字带 #机器学习# 和 #进度/在做# 两个标签。
```

`/` 表示层级。裸 `#tag` 只是普通文本。

## 自定义属性

内置属性没有前缀，例如 `name`、`alias`、`memo`、`bookmark`。自定义属性名只能是英文字母和数字，写入时使用 `custom-` 前缀。用 MCP `attr` 写，不要在 Markdown 行尾贴 `{: ...}`。行尾 IAL 只在读取 kramdown 时出现，写进去会变成原文。

```sql
SELECT b.id, b.hpath, a.value
FROM blocks b
JOIN attributes a ON a.block_id = b.id
WHERE a.name = 'custom-progress' AND a.value = '30'
LIMIT 50
```

行内颜色是例外：IAL 必须紧贴 `**强调**`、`*斜体*`、`` `代码` `` 或 `~~删除~~`，中间不能有空格。

```markdown
**着重**{: style="color: var(--b3-font-color1); background-color: var(--b3-font-background1);"}
```

可用 `--b3-font-color1` 到 `--b3-font-color13`，以及对应的 `--b3-font-background1` 到 `--b3-font-background13`。裸文本加 IAL 不生效。

## Callout

```markdown
> [!NOTE]
> 提示信息。

> [!TIP]
> 可选信息。

> [!IMPORTANT]
> 完成任务所必需的信息。

> [!WARNING]
> 需要立刻注意的风险。

> [!CAUTION]
> 操作可能带来的负面后果。
```

`> [!TYPE]` 独占一行，后续行都以 `>` 开头。

## 数学与图表

行内 `$E=mc^2$`。块级：

```markdown
$$
\int_0^1 x^2\, dx = \frac{1}{3}
$$
```

图表都是代码块加语言标识：

- `mermaid`：流程图、时序、甘特、类图、状态、饼图、脑图（`mindmap`）。`graph LR` 从左到右，`graph TD` 从上到下。
- `mindmap`：缩进两格一层。`root((主题))` 是圆形根。
- `echarts`：内容必须是 JSON。不能写函数、`undefined` 或 `new Date()`。
- `flowchart`：flowchart.js。节点类型有 `start`、`end`、`operation`、`condition`、`inputoutput`、`subroutine`。
- `plantuml`：包在 `@startuml` 和 `@enduml` 之间。`->` 实线，`-->` 虚线。
- `graphviz`：`digraph` 或 `graph`。
- `abc`：五线谱。

层级用 Mermaid；一组数据用 ECharts；带属性的结构图用 PlantUML 或 Graphviz。

## HTML、IFrame 与超级块

HTML 块用 `<div>` 包住，块内不要留空行，表格竖线写成 `\|`。`<script>` 默认不执行。不要建议用户打开「允许执行 HTML 块内脚本」。

```html
<iframe src="https://example.com/embed" style="width:100%;height:400px;"></iframe>
```

对方响应头禁止嵌入时，思源里同样嵌不进去。

超级块：`col` 是左右并排，`row` 是上下堆叠。

```text
{{{col
左栏

右栏
}}}
```

## 闪卡

官方 MCP 没有闪卡工具。知识库卡片用 MCP `attr` 写 `custom-card-level`、`custom-card-type` 和 `custom-riff-decks`（值为牌组 ID）。牌组由 `siyuan-knowledge` 的 `scripts/setup_flashcard_deck.py` 通过内核 `/api/riff` 创建。不要手写一套复习队列请求。

## Excalidraw

见 `excalidraw-embed.md`。文件名以 `excalidraw-` 开头，文档里写成 `![说明](assets/excalidraw-xxx.svg)`。
