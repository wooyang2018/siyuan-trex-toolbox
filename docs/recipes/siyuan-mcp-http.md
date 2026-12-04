# 用 SiYuan MCP 直接调内核 HTTP（DSH / Claude Code 通用）

思源内核把整套 HTTP API 暴露在本机 `http://127.0.0.1:6806`，而它自己的 MCP 服务里有一个通用工具 `http_request`。也就是说：**不需要任何 DSH 插件、也不需要额外进程**，只要客户端连上思源 MCP，就能调内核的任何接口——包括这个仓库里没有包成工具的那些（复习、历史、快照）。

这份文档是操作手册：能力 → 一次调用 → 可直接复制的参数。

## 工具形态

```
mcp__siyuan__http_request
  action  : get | post | put | delete | patch      （默认 get）
  url     : http://127.0.0.1:6806/api/...
  headers : { "Content-Type": "application/json" } （开了鉴权再带 Authorization: Token <accessAuthCode>）
  body    : 字符串形式的 JSON                        （不是对象！）
```

内核统一返回信封 `{code, msg, data}`：**`code !== 0` 才是错误**，业务数据在 `data`。

## 三条硬规则

1. **空的 200 = 路由不存在。** 内核遇到未知路径返回 `200` + 空 body，与「查到了 0 条」长得一样。`getRiffDeckRiffCards` 就是这样一条不存在的路径（真实端点是 `getRiffCards`）。拿到空响应时不要下结论，改成校验字段。
2. **写操作先把 body 给用户看。** 这里没有 dry-run：`reviewRiffCard` 会真的推进 FSRS 状态，`removeRiffCards` 会真的把卡移出牌组。先发一遍「我准备 POST 这段 JSON」让用户点头。
3. **不要用 `http_request` 碰这些**：`/api/export/*`（大文件、临时目录）、`/api/bazaar/*`（装插件）、`/api/system/set*`、`/api/setting/*`（改配置）、`/api/file/*`（直接写工作区文件）。它们要么有专门的 MCP 工具，要么根本不该由模型触发。

## 复习（riff）

### 列牌组

```json
{ "action": "post", "url": "http://127.0.0.1:6806/api/riff/getRiffDecks",
  "headers": { "Content-Type": "application/json" }, "body": "{}" }
```

返回 `data: [{ id, name, size, created, updated }]`，`size` 是牌组内卡数。

### 某牌组的到期卡

```json
{ "action": "post", "url": "http://127.0.0.1:6806/api/riff/getRiffDueCards",
  "headers": { "Content-Type": "application/json" },
  "body": "{\"deckID\":\"<牌组ID>\"}" }
```

按文档看到期卡用 `/api/riff/getTreeRiffDueCards`（body `{"rootID":"<文档ID>"}`），按笔记本用
`/api/riff/getNotebookRiffDueCards`（body `{"notebook":"<笔记本ID>"}`）。

卡对象里能看到 `state`（0=new / 1=learning / 2=review / 3=relearning）、`reps`、`lapses`、
`lastReview` 等字段；**具体字段以实际返回为准**，缺字段时不要凭空推算。

响应外形是 `data: { cards, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount }`。
注意 `cards: []`（没有到期）与 `cards: null`（**牌组 ID 不存在**）是两种不同的空，别混。

### 看整副牌组的分页卡列表

```json
{ "action": "post", "url": "http://127.0.0.1:6806/api/riff/getRiffCards",
  "headers": { "Content-Type": "application/json" },
  "body": "{\"id\":\"<牌组ID>\",\"page\":1}" }
```

→ `data: { blocks: [...], total, pageCount }`。注意：这里返回的是**块**，不带 FSRS 状态。

### 打分 / 跳过（**写**）

```json
{ "action": "post", "url": "http://127.0.0.1:6806/api/riff/reviewRiffCard",
  "headers": { "Content-Type": "application/json" },
  "body": "{\"deckID\":\"<牌组ID>\",\"cardID\":\"<卡ID>\",\"rating\":3}" }
```

`rating`：1=重来 2=困难 3=良好 4=简单。跳过用 `/api/riff/skipReviewRiffCard`，`rating` 固定 `-3`。

### 牌组与卡片的增删（**写**）

| 动作 | 端点 | body |
|---|---|---|
| 建牌组 | `/api/riff/createRiffDeck` | `{"name":"study"}` |
| 改名 | `/api/riff/renameRiffDeck` | `{"name":"新名","deckID":"…"}` |
| 删牌组 | `/api/riff/removeRiffDeck` | `{"deckID":"…"}` |
| 加卡 | `/api/riff/addRiffCards` | `{"deckID":"…","blockIDs":["…"]}` |
| 移出 | `/api/riff/removeRiffCards` | `{"deckID":"…","blockIDs":["…"]}` |
| 重置 | `/api/riff/resetRiffCards` | `{"type":"deck","id":"<牌组ID>","deckID":"<牌组ID>","blockIDs":["…"]}` |
| 改到期 | `/api/riff/batchSetRiffCardsDueTime` | `{"cardDues":[{"id":"<卡ID>","due":"20261205080000"}]}` |

## 历史与快照

文档历史版本的**查询参数没有文档化**（`getDocHistorySnapshots` 要 `created` 数组 + `op`，
`getHistoryItems` 要 `created` 字符串），实测难以稳定构造 —— 所以文档级差异走下面的 repo 快照。

### 某文档在快照里的版本

```json
{ "action": "post", "url": "http://127.0.0.1:6806/api/repo/getRepoDocHistory",
  "headers": { "Content-Type": "application/json" },
  "body": "{\"id\":\"<文档ID>\",\"page\":1}" }
```

→ `data: { files: [{ fileID, title, hSize, updated, snapshots }], pageCount, totalCount }`。

### 读某个版本的内容

```json
{ "action": "post", "url": "http://127.0.0.1:6806/api/repo/openRepoSnapshotFile",
  "headers": { "Content-Type": "application/json" },
  "body": "{\"id\":\"<fileID>\"}" }
```

→ `data: { title, content(HTML), displayInText, updated }`。`content` 是块级 HTML，
比较两个版本时先转成纯文本再 diff（本仓的 `scripts/tools/doc-diff.mjs` 就是这么做的）。

### 整库快照

MCP 已经有专门工具，不用 `http_request`：

- `repo` → `create(memo?)` 建快照、`list` 列快照、`diff(left, right)` 比两个快照、
  `file_get(id)` 读快照内文件、`file_rollback(id)` 回滚单个文件、`checkout(id)` 整体检出。

**改多篇文档前先 `repo.create("before: <你要做什么>")`** —— 这是这套体系里唯一可靠的
「改坏了能回退」。

## 需要聚合/解码时的脚本

`http_request` 只返回原始 JSON，跨分页聚合、或把 HTML 版本内容转成可读 diff，交给脚本更稳：

| 脚本 | 用途 |
|---|---|
| `scripts/tools/riff-due.mjs` | 汇总各牌组的到期负载、状态分布、风险最高的卡（只读） |
| `scripts/tools/doc-diff.mjs` | 取某文档两个快照版本，输出统一 diff（只读） |

两个脚本都只依赖 Node 与上面这些端点，因此在 Claude Code 里 `node scripts/tools/…` 同样可用。

## 排错

| 现象 | 含义 |
|---|---|
| `data: null` 且 `code: 0` | 端点存在但没有结果（例如牌组是空的） |
| `data.cards: null` 且 `code: 0` | **牌组 ID 不存在**（三个 due 端点都这样回，和「没有到期卡」的 `cards: []` 不是一个意思） |
| 空字符串 body、`200` | 路由不存在（见规则 1） |
| `code: -1, msg: "... is required"` | 参数名或类型不对，对照上面的表逐个字段核 |
| `401` / 需要 token | 工作区开了 `accessAuthCode`：加 `headers.Authorization: "Token <值>"`，值从 设置 → 关于 → API token 取 |
