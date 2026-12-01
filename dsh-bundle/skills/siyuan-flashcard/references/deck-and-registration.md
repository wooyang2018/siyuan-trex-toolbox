# 闪卡牌组管理与块属性注册规范

把 L1–L4 卡片块写进思源文档只是第一步——**只有把目标牌组 ID 写到外层卡片块的 `custom-riff-decks` 属性上，思源的「间隔重复（闪卡）」界面才会真正收录这些卡片**。

## 1. 获取或创建目标牌组 ID

确定本次使用的牌组：
- **Wiki 知识库兼容模式**：若 `~/.siyuan-wiki/config` 已存在且包含非空的 `SIYUAN_FLASHCARD_DECK_ID`，可直接复用该 ID（默认牌组名 `wiki-cards`）。
- **通用思源笔记模式（或配置中尚无牌组 ID）**：运行本技能自带的牌组初始化脚本（无 `~/.siyuan-wiki/config` 时同样可直接运行，默认牌组名 `study-cards`，也可按用户心愿传 `--deck <牌组名>`，如 `--deck interview-prep`）：

```bash
SIYUAN_API_URL=http://127.0.0.1:6806 SIYUAN_TOKEN=<思源 API Token> \
  python plugins/siyuan-skills/skills/siyuan-flashcard/scripts/setup_flashcard_deck.py --deck study-cards
```

**安全与环境说明**：
- `SIYUAN_API_URL` 填思源实际监听地址；若宿主的环境变量或本机历史配置已就绪，直接运行脚本即可。**严禁要求用户在聊天框明文粘贴 Token，也严禁在任何输出中打印 Token**。
- 脚本标准输出（stdout）仅有一行牌组 ID（如 `20260301120000-abcdefg`），日志走 stderr。
- 若本机无法运行该脚本（例如远程宿主未暴露 HTTP 端口且无环境变量），可通过 MCP `sql` 查询库内已有卡片使用过的现成牌组 ID 供用户选择复用：

```sql
SELECT DISTINCT value AS deck_id FROM attributes WHERE box='<笔记本 ID>' AND name='custom-riff-decks' AND value != '' LIMIT 20
```

---

## 2. 精准定位文档中的外层卡片块

卡片写入思源页面后，使用已连接的官方 MCP `sql` 查询目标文档（`<doc-id>`）下的候选卡片块（遵守 `box`、身份列 `id` 与 `LIMIT` 铁律）：

```sql
SELECT id, type, content
FROM blocks
WHERE box='<笔记本 ID>'
  AND root_id='<doc-id>'
  AND (
    (type='p' AND content LIKE 'L1（%')
    OR (type='s' AND (content LIKE 'L2（%' OR content LIKE 'L3（%' OR content LIKE 'L4（%'))
  )
LIMIT 50
```

### 关键防坑：区分 L3 / L4 嵌套超级块的内外层！

对于 L3（单选）和 L4（多选），由于采用了双层 `{{{row` 嵌套结构，内层超级块（仅含题干与选项）和外层超级块（含内层超级块 + 答案 + 解析）在 `blocks` 表中都是 `type='s'`，且 `content` 字段都会以 `L3（...` 或 `L4（...` 开头，**上述 SQL 会同时返回内层和外层两个块 ID**！

如果误把属性注册在内层块上，复习翻面时将完全看不到答案与解析！因此对命中的 L3 / L4 候选块：
1. 用 MCP `block`（`get_kramdown`）逐个读取候选块的 kramdown。
2. **只保留同时包含内层 `{{{row` 以及后续「答案」「解析」段落的那个外层超级块 ID**；丢弃只含题干和选项的内层超级块 ID。

---

## 3. 内容对齐校验与属性注册

注册前对照同页正文做最后一眼质检：
- **L1（`type='p'`）**：确认包含合法的 `==挖空词==`，未挖空虚词。
- **L2（`type='s'`）**：确认首子块是问题、后续子块是答案，与正文结论一致。
- **L3 / L4（外层 `type='s'`）**：确认正面选项被内层 `{{{row` 包住，背面有明确答案与解析，且每个选项有正文依据。

若发现块结构写坏（如少写了闭合 `}}}`），先用 MCP `block` 修正该块并重查块 ID，**切勿对同一路径再次调用 `document` create**。

对校验通过的外层卡片块，调用 MCP `attr` 写入以下三个属性：

| 卡片层级 | 写入的 `custom-*` 属性键值对 |
|---|---|
| **L1** | `custom-card-level`: `"L1"`, `custom-card-type`: `"cloze"`, `custom-riff-decks`: `"<牌组 ID>"` |
| **L2** | `custom-card-level`: `"L2"`, `custom-card-type`: `"qa"`, `custom-riff-decks`: `"<牌组 ID>"` |
| **L3** | `custom-card-level`: `"L3"`, `custom-card-type`: `"single-choice"`, `custom-riff-decks`: `"<牌组 ID>"` |
| **L4** | `custom-card-level`: `"L4"`, `custom-card-type`: `"multi-choice"`, `custom-riff-decks`: `"<牌组 ID>"` |

注：若该块此前已挂在其他牌组且需同时保留多牌组，`custom-riff-decks` 在思源中以英文逗号分隔多个牌组 ID；常规单牌组直接填入目标 `<牌组 ID>` 即可。

---

## 4. 查看、维护与增量更新闪卡

### 查询某笔记本或页面已注册的闪卡

```sql
SELECT b.id, b.root_id, b.hpath, a_level.value AS level, a_deck.value AS decks, b.content
FROM blocks b
LEFT JOIN attributes a_level ON a_level.block_id = b.id AND a_level.name = 'custom-card-level'
LEFT JOIN attributes a_deck ON a_deck.block_id = b.id AND a_deck.name = 'custom-riff-decks'
WHERE b.box = '<笔记本 ID>'
  AND (a_level.value IS NOT NULL OR a_deck.value IS NOT NULL)
LIMIT 100
```

- 若发现 `custom-card-level` 已设置但 `custom-riff-decks` 为空，说明上次制卡漏了注册步骤：回读该块确认有效后补写 `custom-riff-decks`。

### 增量修改与移除闪卡

- 修改已有卡片措辞时，优先原地 `block` update 该外层块，其块 ID 与已积累的思源复习排期记忆（间隔重复历史）可完整保留！若删块重建，块 ID 变化会丢失旧复习排期，操作前须知会用户。
- **移除闪卡前必须确认**：要将某张卡移出牌组（清空 `custom-riff-decks`）或删除卡片块前，必须复述受影响的卡片内容并询问：「准备执行 `移除闪卡`，将影响 `<文档路径及卡片标题>`，是否继续？」，用户明确同意后再执行。
