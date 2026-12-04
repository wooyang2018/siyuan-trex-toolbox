# 闪卡牌组管理与块属性注册规范

把 L1–L4 卡片块写进思源文档只是第一步——**只有把目标牌组 ID 写到外层卡片块的 `custom-riff-decks` 属性上，思源的「间隔重复（闪卡）」界面才会真正收录这些卡片**。

## 1. 获取或创建目标牌组 ID

确定本次使用的牌组：
- 知识库页面默认 `wiki-cards`；通用页面默认 `study-cards`；用户点名某个牌组时优先。
- 无论哪种，都在写属性前运行脚本并**显式传名**，确认牌组仍存在（用户可能在思源里删了它）：

```powershell
# Windows PowerShell（SIYUAN_TOKEN 已在用户环境变量中设置）
python <SKILL_DIR>\scripts\setup_flashcard_deck.py --deck wiki-cards
```

```bash
# macOS / Linux（SIYUAN_TOKEN 已在 shell 配置中 export）
python3 <SKILL_DIR>/scripts/setup_flashcard_deck.py --deck study-cards
```

脚本从内核实时列出牌组，找到就输出现有 ID，找不到就新建；它不读写任何本地配置文件。**不要直接拿记忆里的旧 ID 去写属性**——牌组被删后照样写 `custom-riff-decks` 不会报错，卡片却不会出现在任何牌组里。

**安全与环境说明**：
- `SIYUAN_API_URL` 默认 `http://127.0.0.1:6806`，思源不在本机或端口不同时才需要设置。**严禁要求用户在聊天框明文粘贴 Token，也严禁在任何输出中打印 Token**；环境变量缺失时请用户自己在系统里设置，然后重跑。
- 脚本标准输出（stdout）仅有一行牌组 ID（如 `20260301120000-abcdefg`），日志走 stderr。
- 退出码：`0` 就绪；`2` 缺 Token、连不上内核、请求超时，或存在多个同名牌组（脚本会列出候选，请用户改名后重跑，不要替用户选）；`3` 创建失败。
- 若本机无法运行该脚本（例如远程宿主未暴露 HTTP 端口且无环境变量），可通过 MCP `sql` 查询库内已有卡片使用过的牌组 ID 供用户选择复用。这条兜底**无法证明牌组仍存在**，复用前要向用户说明：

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

这条查询只认首行以全角 `L1（` … `L4（` 开头的块。写卡时就把前缀固定成全角；若发现某张卡写成了半角 `L1(` 或改了前缀，先用 `block` update 改回全角再查，不要扩大 `LIKE` 去猜。查完并按下文剔除 L3/L4 的内层块后，把剩下的块数和本次写入的卡片数对一下，对不上就说明有卡漏了。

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

对校验通过的外层卡片块，调用 MCP `attr` **只写一个属性**：`custom-riff-decks: "<牌组 ID>"`，L1–L4 都一样。

层级和题型不另存属性：层级就是首行的 `L1（` … `L4（`，题型由正文标记决定——含 `==挖空==` 是填空，`【单选题】` 是单选，`【多选题】` 是多选，其余是问答。思源本身不区分题型，正反面只看块结构；`siyuan-trex-toolbox` 的复习面板按这些标记推断题型，所以**单选、多选题干里的 `【单选题】`/`【多选题】` 不能省**，否则会被当成问答卡显示。卡片注册完成后可直接用该面板的「复习本篇/此处闪卡」按 L1–L4 层级练习。

**`custom-riff-decks` 是整值替换**，写入会覆盖原值。一个块可以同时属于多个牌组，值是英文逗号分隔的牌组 ID。所以写之前先用 MCP `attr` 读出该块现有属性：
- 没有 `custom-riff-decks`：直接写目标牌组 ID。
- 已有值：按逗号拆开、去掉空白，目标 ID 不在里面就追加，再整体写回。直接写新 ID 会把卡片从原牌组里静默移走——这等同"移除闪卡"，要走下文的确认话术。

---

## 4. 查看、维护与增量更新闪卡

### 查询某笔记本或页面已注册的闪卡

```sql
SELECT b.id, b.root_id, b.hpath, a.value AS decks, b.content
FROM blocks b
JOIN attributes a ON a.block_id = b.id AND a.name = 'custom-riff-decks'
WHERE b.box = '<笔记本 ID>' AND a.value != ''
LIMIT 100
```

- 漏注册的卡片查法：用第 2 节的定位 SQL 找出本页所有以 `L1（`…`L4（` 开头的外层卡片块，与上面的结果比对，不在里面的就是漏了，回读确认有效后补写 `custom-riff-decks`。
- 早期写过 `custom-card-level` / `custom-card-type` 的旧卡片不用清理：它们已经没人读，留着不影响复习。

### 增量修改与移除闪卡

- 修改已有卡片措辞时，优先原地 `block` update 该外层块，其块 ID 与已积累的思源复习排期记忆（间隔重复历史）可完整保留！若删块重建，块 ID 变化会丢失旧复习排期，操作前须知会用户。
- **移除闪卡前必须确认**：要将某张卡移出牌组（清空 `custom-riff-decks`）或删除卡片块前，必须复述受影响的卡片内容并询问：「准备执行 `移除闪卡`，将影响 `<文档路径及卡片标题>`，是否继续？」，用户明确同意后再执行。
