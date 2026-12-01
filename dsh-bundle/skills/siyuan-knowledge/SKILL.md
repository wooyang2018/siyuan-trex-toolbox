---
name: siyuan-knowledge
description: >
  在思源笔记本中初始化、摄取、查询、审计和维护编译型知识库。读写走已连接的官方思源 MCP。
  重点知识出题与闪卡牌组注册另加载 siyuan-flashcard；思源专有标记、SQL 和 Excalidraw 另加载 siyuan-markup。
  不支持其他笔记系统或本地 Markdown 仓库。当用户要初始化知识库、摄取来源、基于知识库回答问题、
  处理审计反馈、生成报告或维护知识图谱时使用。
---

# 思源知识库

这个技能维护思源中的编译型知识库：原始来源是输入，知识库页面是蒸馏产物。读写走已连接的官方思源 MCP。

## 入口

| 用户意图 | 操作 | 读取文件 |
|---|---|---|
| 初始化、切换、检查笔记本结构 | `setup` | `references/setup.md` |
| 摄取文件、目录、URL、对话、研究或学习材料 | `ingest` | `references/ingest.md`、`references/writing.md`、`references/depth-requirements.md` |
| “我知道 X 吗？”、“基于知识库回答” | `query` | `references/query.md` |
| 处理审计反馈 | `audit` | `references/audit.md` |
| 维护检查、质量指标 | `maintain` | `references/maintain.md` |

只加载当前操作需要的参考文件，不要一次性读取整个目录。

## 硬规则

1. **唯一访问层**：思源读写走已连接的官方 MCP。不要读笔记本存储目录，不要另写 HTTP 脚本。
2. **配置解析**：从 `~/.siyuan-wiki/config` 读取 `SIYUAN_NOTEBOOK_ID`。文档路径是笔记本内 hpath，例如 `/concepts/my-page`，不要把笔记本名拼进路径。
3. **预检**：首次操作先确认 MCP 里能看到 `notebook` 和 `document`。目标笔记本在思源里可写。
4. **整页写入**：新建用 MCP `document` create，路径是笔记本内 hpath。同一个 hpath 再 create 会多出一篇路径相同的文档，不会覆盖。改已有文档时，先用 SQL 按 `box` 和 `hpath` 确认只有一篇，再用 `block` 改它。`block` update 在 3.8.6 会保留换行，但只替换一个块。
5. **元数据单写**：正文不写 YAML 元数据头（frontmatter）或 `# 标题`；元数据只用 MCP `attr` 写 `custom-*` 属性。审计文档同样如此。
6. **SQL 铁律**：MCP `sql` 必须包含 `box='$SIYUAN_NOTEBOOK_ID'`、身份列（`id` 或 `root_id`）和 `LIMIT`。表结构见 `siyuan-markup`。
7. **图边格式**：页面间只用思源块引用 `((<doc-id> "显示文本"))`，这样 refs 表和反链才能保持一致。
8. **危险动作**：删除或移动文档、移动块、查找替换、删除标签、删除资源或清理未引用资源之前，必须复述影响并取得明确批准。
9. **结论更新**：新来源与已有结论冲突时，直接用新结论覆盖旧结论；不做冲突检测，也不创建矛盾记录。
10. **概念页写入前验收**：按 `references/depth-requirements.md` 检查知识核和所选主类型模块。缺少必备事实时先补齐资料；没有素材的学习覆盖和关联直接省略。
11. **关联只写真实关系**：可用 SQL 查同标签页面找候选，但只在确有前置依赖、延伸学习、替代方案、实现或依赖、对比关系时写 `## 关联`。不要求每页有关系。

## 存储约定

笔记本根目录：

```text
audit/
concepts/
references/
synthesis/
comparisons/
contradictions/
```

导入跟踪通过 SQL 查询 `custom-sources` 和 `custom-updated` 完成；标签发现通过 `custom-tags` 完成；文档 ID 在运行时用 MCP `document` 按笔记本 ID 和 hpath 解析。

## 页面类别

| 类别 | 功能定位 | AI 角色 |
|---|---|---|
| `concepts/` | 知识单元：抽象概念、模式、心智模型、工具、人物、组织和技术 | 草拟知识核和主类型模块 |
| `references/` | 单一来源摘要、原始文本或外部链接定位 | 完全写入 |
| `synthesis/` | 跨来源综合分析 | 草拟全文 |
| `comparisons/` | 多方案对比分析 | 草拟全文 |
| `contradictions/` | 来源间矛盾的结构化记录与判定 | 草拟全文 |

概念页可涵盖注意力机制、梯度下降、PyTorch、Karpathy、Google Brain、BERT 等主题。写入时选择"原理与机制""设计决策""能力与边界""背景与关键事实"之一作为主模块，不保存额外类型属性。被多处引用的实体自然成为图枢纽，无需另设页面类别。

## 元数据模式：6 个字段

每个知识库页面通过 MCP `attr` 写入以下 6 个 `custom-*` 属性：

| 字段 | 值域 | 用途 | 维护方式 |
|---|---|---|---|
| `custom-title` | 字符串 | 页面标题 | AI 写入 |
| `custom-category` | concepts / references / synthesis / comparisons / contradictions | 页面类别 | AI 写入 |
| `custom-tags` | 逗号分隔 | 标签分类 | AI 写入 |
| `custom-sources` | 逗号分隔的来源页引用 | 来源追溯 | AI 写入 |
| `custom-summary` | 一句话摘要 | 概览检索 | AI 写入 |
| `custom-updated` | YYYY-MM-DD | 最后更新日期 | AI 写入 |

AI 完全写入 `references/`；对 `concepts/`、`synthesis/`、`comparisons/`、`contradictions/` 草拟全文。

## 标准写入方式

1. 用 MCP `document` 写入正文。笔记本用 `SIYUAN_NOTEBOOK_ID`，路径用笔记本内 hpath，例如 `/concepts/my-page`。正文不写元数据头（frontmatter）或 `# 标题`。概念页需满足知识核并选择一个主类型模块。
2. 用 MCP `sql` 按 `box` 和 `hpath` 取出文档 ID。结果必须只有一篇，再用 MCP `attr` 写入：

```json
{
  "custom-title": "…",
  "custom-category": "concepts",
  "custom-tags": "tag-a,tag-b",
  "custom-sources": "source-a",
  "custom-summary": "一句话摘要。",
  "custom-updated": "2026-06-28"
}
```

写入后用 `block` get_kramdown 按文档 ID 读回。`document` get 不返回正文，不能用它判断写入失败。若用户另行要求为概念页出题或注册思源闪卡，交由 `siyuan-flashcard` 处理。

## 思源原生特性

### 嵌入块：动态视图

嵌入块可在 `synthesis/` 等系统页面做动态查询。块类型是 `query_embed`。3.8.6 上，`SELECT *` 和指定列都会存下 SQL；MCP 读到的 DOM 不带渲染结果，指定列是否仍显示为空要在编辑器里看。`SELECT *` 加 `type='d'` 会展开整页正文，紧凑列表仍优先用块引用。

紧凑列表优先用静态块引用；动态监控查询 `type='h'` 标题块，而不是整页文档。嵌入块遵循以下规则：

- 使用 `SELECT *`，并排除当前文档：`AND root_id != '<当前文档 ID>'`。
- `{{ }}` 独占一行，前后保留空行。
- `type='d'` 渲染整页正文；概念文档没有 h1 标题块，h1 属于元数据头（frontmatter）。

嵌入块的完整规则见 `siyuan-markup/references/markup-guide.md`。

### 提示块：视觉标注

用 GFM 提示块标注特殊状态：

```markdown
> [!CAUTION]
> 此页面已过期，结论可能失效。参考 ((<ref-doc-id> "更新来源"))。

> [!IMPORTANT]
> 核心定义：此概念指……
```

提示块用 MCP `block` 按 markdown 追加。`> [!TYPE]` 必须独占一行，后续行以 `>` 开头。

### 原生标签：标签面板导航

页面正文末尾写思源原生标签，并与 `custom-tags` 保持一致：

```markdown
#tag-a# #tag-b#
```

标签格式为 `#标签#`；层级标签用 `/` 分隔，例如 `#领域/机器学习#`。不要使用标准 Markdown 的 `#tag`。

### 动态锚文本

所有块引用优先使用单引号，让锚文本跟随目标内容更新：

```markdown
((<doc-id> '显示文本'))
```

双引号表示静态锚文本；单引号表示动态锚文本。除非需要固定显示内容，否则优先单引号。
