# 查询

基于知识库回答问题，或探索某个主题的已有知识时使用本文件。

## 分层检索策略

检索按成本递增：先用属性缩小范围，再全文搜索、查反链，最后才读取整页。

### 第一层：属性筛选（最低成本）

用 `custom-*` 属性按类别、标签或更新时间筛选。属性查询命中 SQLite 索引，速度最快。

**按类别和标签：**

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath, a_title.value as title, a_tags.value as tags, a_summary.value as summary FROM blocks b LEFT JOIN attributes a_title ON a_title.block_id=b.id AND a_title.name='custom-title' LEFT JOIN attributes a_tags ON a_tags.block_id=b.id AND a_tags.name='custom-tags' LEFT JOIN attributes a_summary ON a_summary.block_id=b.id AND a_summary.name='custom-summary' WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND b.hpath LIKE '/concepts/%' AND a_tags.value LIKE '%machine-learning%' LIMIT 50
```

**查最近更新的页面：**

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath, a.value as updated FROM blocks b JOIN attributes a ON a.block_id=b.id AND a.name='custom-updated' WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND a.value >= 'YYYY-MM-DD' LIMIT 50
```

**扫描某一类别：**

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath, a_title.value as title, a_summary.value as summary FROM blocks b LEFT JOIN attributes a_title ON a_title.block_id=b.id AND a_title.name='custom-title' LEFT JOIN attributes a_summary ON a_summary.block_id=b.id AND a_summary.name='custom-summary' WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND b.hpath LIKE '/concepts/%' LIMIT 200
```

### 第二层：全文搜索（中等成本）

属性不足以区分时，搜索块正文，并通过结果的文档路径限定类别：

用已连接的 MCP `search` 搜索关键词，并用结果里的文档路径限定类别。

复杂问题可拆成多个关键词组合，再交叉比较结果：

1. 主题名称。
2. 机制或原理关键词。
3. 设计决策：取舍、替代方案或对比关键词。
4. 易错点：错误、问题或排障关键词。

多组检索都命中的页面，通常更值得优先读取。

### 第三层：反链遍历（中等成本）

通过块引用找相关页面。先解析概念页的文档 ID，再查询双向反链：

用 MCP `document` 按笔记本 ID 和 hpath `/concepts/target-concept` 取出文档 ID，再用 MCP `ref` 查指向它和它指出去的引用。

反链能发现关键词搜索未必找到的关系，例如引用该概念页的综合页面或对比页面。

### 第四层：读取整页（最高成本，最后使用）

只在候选页面已缩小到少量时读取全文：

用 MCP `document` 读取该文档正文。路径是笔记本内 hpath，例如 `/concepts/target-concept`。

## 跨类别关联查询

知识会跨页面类别相互引用。回答一个主题时，可沿着概念页、综合页面和对比页面之间的块引用扩展。

### 概念页 → 综合页面 → 对比页面

1. **概念页 → 综合页面**：查看 `synthesis/` 中引用该概念页的页面，了解更大的论点。
2. **综合页面 → 对比页面**：查看是否有 `comparisons/` 页面分析候选方案。
3. **对比页面 → 概念页**：沿对比中的块引用回到各个概念页，核对差异和依据。

**跨类别查询：**

按类别找出引用目标概念页的页面。用已连接的 MCP `sql` 执行：

```sql
SELECT DISTINCT b.hpath, b.id FROM blocks b JOIN refs r ON r.root_id=b.id WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND r.block_id='<target-block-id>' AND (b.hpath LIKE '/synthesis/%' OR b.hpath LIKE '/comparisons/%' OR b.hpath LIKE '/contradictions/%') LIMIT 50
```

### 来源追溯

概念页用 `custom-sources` 汇总引用的来源页；每条 `## 核心结论` 还应带来源块引用和定位。核验结论时：

1. 先读取结论末尾的来源页块引用和定位。
2. 再从 `custom-sources` 取得完整来源列表。
3. 按文档路径查找对应来源页。
4. 查看来源页的 `## 来源定位`，找到原始 URL 或文档位置。

用已连接的 MCP `sql` 执行：

```sql
SELECT id, hpath FROM blocks WHERE box='$SIYUAN_NOTEBOOK_ID' AND type='d' AND hpath IN ('/references/source-a','/references/source-b') LIMIT 50
```

### 按标签寻找候选关联

相同标签表示主题相近，不等于一定存在真实关系。先查候选，再人工判断是否应写前置依赖、替代方案等关联：

查找与目标页面至少共享一个标签的页面。用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath FROM blocks b JOIN attributes a ON a.block_id=b.id AND a.name='custom-tags' WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND b.id != '<target-doc-id>' AND (a.value LIKE '%<tag-1>%' OR a.value LIKE '%<tag-2>%') LIMIT 50
```

## 探索性查询

有时问题不是“知识库怎样解释 X”，而是“有哪些知识还没复习或没串起来”。下面的查询可帮助发现这类内容。

### 最近新增

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath, a.value as updated FROM blocks b JOIN attributes a ON a.block_id=b.id AND a.name='custom-updated' WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND a.value >= 'YYYY-MM-DD' ORDER BY a.value DESC LIMIT 30
```

### 可能需要更新的页面

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath, a.value as updated FROM blocks b JOIN attributes a ON a.block_id=b.id AND a.name='custom-updated' WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND a.value < 'YYYY-MM-DD' LIMIT 30
```

### 暂无关联的页面

这类页面只供人工发现潜在关系，不应为指标自动补边：

用已连接的 MCP `sql` 执行：

```sql
SELECT b.id, b.hpath FROM blocks b WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND b.hpath NOT LIKE '/audit/%' AND b.id NOT IN (SELECT root_id FROM refs) AND b.root_id NOT IN (SELECT block_id FROM refs WHERE root_id != b.id) LIMIT 50
```

### 按标签了解知识版图

先列出非空标签，再按标签浏览页面。用已连接的 MCP `sql` 执行：

```sql
SELECT DISTINCT value FROM attributes WHERE box='$SIYUAN_NOTEBOOK_ID' AND name='custom-tags' AND value != '' LIMIT 200
```

```sql
SELECT b.id, b.hpath FROM blocks b JOIN attributes a ON a.block_id=b.id AND a.name='custom-tags' WHERE b.box='$SIYUAN_NOTEBOOK_ID' AND b.type='d' AND a.value LIKE '%<tag>%' LIMIT 50
```

## 结果处理

### 去重

同一页面可能同时出现在属性筛选和全文搜索中。按文档 ID 去重，并保留元数据更完整的结果。

### 排序

优先级如下：

1. 类别匹配：回答“X 是什么”时优先概念页；分析“X 与 Y 的关系”时优先综合页面。
2. 更新时间：`custom-updated` 较新的页面优先。
3. 来源完整度：核心结论和来源定位更完整的页面优先。

### 引用草稿页

引用页面时标明文档路径，便于回溯。

## 回答问题

- 只依据实际读取的知识库页面回答。
- 每条关键结论都能追溯到具体页面和来源。
- 知识库内容不足或缺少来源时，明确说明缺口。
- 用 `custom-title` 或文档路径指出页面；只有写回知识库时才使用 `((<doc-id> 'title'))` 块引用。
- 综合多个页面时，说明各页面分别提供了哪些事实。

## 默认写回

回答中出现可复用的综合结论时，默认建议写回知识库。写回前先展示目标页面和摘要，取得用户确认：

```text
准备将以下洞察写回知识库：
- 创建或更新 `synthesis/<topic>`
- 摘要：...
是否确认写回？
```

用户确认后，写入对应类别并镜像 6 个 `custom-*` 属性。以下情形不默认写回：

- 已被现有页面充分覆盖的简单事实查询。
- 只对当前环境有效的配置问题。
- 用户明确要求快速回答且不更新知识库。

将“实质性查询后的写回比例”作为知识库健康指标，目标不少于 30%。
