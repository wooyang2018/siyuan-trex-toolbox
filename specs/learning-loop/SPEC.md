# 学习闭环 Spec（v3，只含两条轨道）

> **状态：本规格的「Host 工具」部分已放弃（2026-12-04）。**
> 三条理由：① 这些能力本质是内核 HTTP，`mcp__siyuan__http_request` 直接能调，Claude Code 也能用；
> ② 读 `data/storage/riff/**`（msgpack 私有格式）来算掌握度太脆，明确不做；
> ③ 多一层 Host 工具就多一份会漂的实现。
> 现行方案见 `docs/recipes/siyuan-mcp-http.md` 与 `scripts/tools/{riff-due,doc-diff}.mjs`。
> 本文件保留作为当时的任务书与决策记录；`cordis.patch.yml` 现在只留 `siyuan-reference`。

本规格只覆盖**已经批准的两件事**：

- **A 复习数据**：把思源内核的 riff 系统接口**全量**接进 DSH，作为 agent 可调工具。
- **B 上下文引用**：按 DSH 自己的做法（引用 + 读法约定）改造「思源 → DSH」的上下文投递。

**明确不做**（已被用户裁掉，勿顺手加）：审计 hook（`tools/post-execute` / `turn/end`）、重写 `siyuan-knowledge`、`siyuan-flashcard`、主动性/定时任务、溯源属性约定（`custom-src` 等）、长选区附件。

---

## 1. 为什么这样做（实据）

| 事实 | 来源 |
|---|---|
| 思源 riff 共 15 个端点，含 `getRiffDueCards` / `reviewRiffCard` / `batchSetRiffCardsDueTime` / `getRiffCards` 等 | 从本机安装包前端 `.js` 里枚举出的调用点与请求体；`getRiffCards` 与 `getTreeRiffCards`/`getNotebookRiffCards` 已用真实内核验证 |
| 官方 MCP 没有 riff 工具，牌组只能靠 `setup_flashcard_deck.py` 打 HTTP | `skills/siyuan-flashcard/SKILL.md` 第 10 行的自述 |
| 用户 `wiki-cards` 牌组现在 `size=0`：历史上注册过 5 张卡（`storage/riff/20260802201439-lxncb5n.cards` 里全是 `State=New`、`Reps=0`），但对应块已被删除，成了孤儿记录 | 只读冒烟 `getRiffDecks`（2026-12-04）与 `getRiffCardsByBlockIDs`（返回空） |
| DSH 的 `@file` 引用**只插一行文本、不读内容**，另配 `FILE_REFERENCE_PROMPT` 要求「先读再断言」 | `@deepseek-ai/dsh-file-reference` README |
| DSH 注入上下文的正路是 `agent.inject()`，不是往 DOM 里打字 | `@deepseek-ai/dsh-agent-loop` / `practices.md` |
| 工具用 `ctx.tools.register(definition)` 注册，definition 需 `name/description/parameters/output{ schema, render }/execute` | `@deepseek-ai/dsh-tools` README + `src/contracts.ts` |
| 提示词用 `ctx.systemPrompt.section({ name, order, text, interpolate? })` 贡献 | `@deepseek-ai/dsh-system-prompt` README |

---

## 2. 共享契约（所有轨道必须遵守，不得改动）

### 2.1 内核客户端 `dsh-bundle/siyuan-api.js`

```js
export const DEFAULT_BASE = 'http://127.0.0.1:6806'
export class KernelError extends Error { api; code; status }
export function resolveKernelConfig(env = process.env, config = {}) // → { base, token, timeoutMs }
export function createKernelClient({ base, token, fetchImpl?, timeoutMs? })
//   → { base, call(apiPath, body, { signal }?) : Promise<any> /* 返回 SiYuan 的 data */ ,
//       sql(statement) : Promise<any[]>, describe() : { base, hasToken } }
```

约定：
- `call` 只接受 `/api/...` 开头的路径；返回 `resp.data`；`resp.code !== 0` 抛 `KernelError(msg, { code })`；HTTP 非 2xx 也抛 `KernelError`（带 `status`）。
- **Token 不出现在任何错误消息、日志、工具输出里**（`describe()` 只回 `hasToken: boolean`）。
- 默认无 token（本机 `accessAuthCode` 为空）；有 401/403 时抛 `KernelError(code:'unauthorized')`，由工具转成「需要 `SIYUAN_TOKEN`」的提示。

### 2.2 工具定义形态（不用 `defineTool`）

bundle 不 import `@deepseek-ai/*`（除了宿主注入的 ctx），definition 直接用原始对象：

```js
{
  name, description,
  parameters: { type: 'object', properties: {...}, required: [...], additionalProperties: false },
  output: {
    schema: { type: 'object', properties: { ok: {type:'boolean'}, api: {type:'string'}, data: {} }, required: ['ok'] },
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
  },
  async execute(args, exec) { /* 必须观察 exec.signal */ },
}
```

- 参数 schema 只支持 `object/array/string/number/integer/boolean/null` + `enum/const/oneOf`，未知关键字会被拒。
- 输出一律**有界**：端点的 `data` 原样放进 `data` 字段，不做二次裁剪，但列表类调用必须由模型传 `limit`/`page`。

### 2.3 干跑（dry run）

所有写端点（`createRiffDeck`、`renameRiffDeck`、`removeRiffDeck`、`addRiffCards`、`removeRiffCards`、`resetRiffCards`、`batchSetRiffCardsDueTime`、`reviewRiffCard`、`skipReviewRiffCard`）参数都要有 `dryRun`，**缺省 true**：返回将被发送的 `{api, body}` 而不发请求；`dryRun: false` 才真正执行。

### 2.4 测试隔离

- 单测只用 `scripts/tests/fake-kernel.mjs` 的假内核，**不碰真实库**。
- 只读冒烟（`getRiffDecks` / `getRiffCardsByBlockIDs` / `getRiffDueCards`）允许打真实 6806。
- 任何写测试必须走临时牌组，并在 `finally` 里删除。

---

## 3. 工具面（与端点 1:1，名字与参数固定）

### `siyuan_deck`

| action | 端点 | 必填 | 说明 |
|---|---|---|---|
| `list` | `getRiffDecks` `{}` | — | 牌组及其计数 |
| `create` | `createRiffDeck` `{name}` | `name` | |
| `rename` | `renameRiffDeck` `{name, deckID}` | `name, deckID` | |
| `delete` | `removeRiffDeck` `{deckID}` | `deckID` | 先确认再执行 |

### `siyuan_cards`

| action | 端点 | 必填 |
|---|---|---|
| `add` | `addRiffCards` `{deckID, blockIDs}` | `deckID, blockIDs` |
| `remove` | `removeRiffCards` `{deckID, blockIDs}` | `deckID, blockIDs` |
| `reset` | `resetRiffCards` `{type, id, deckID, blockIDs}` | `type, id, blockIDs`；`type ∈ deck/doc/notebook`，与 `id` 的层级一致 |
| `set_due` | `batchSetRiffCardsDueTime` `{cardDues}` | `cardDues`（`due` 为 `YYYYMMDDHHmmss`） |
| `by_blocks` | `getRiffCardsByBlockIDs` `{blockIDs}` | `blockIDs` |
| `list` | `getRiffCards`（deck）/ `getTreeRiffCards`（doc）/ `getNotebookRiffCards`（notebook），body `{id, page}` | `scope, id`；`scope ∈ deck/doc/notebook` |

### `siyuan_review`

| action | 端点 | 必填 |
|---|---|---|
| `due` | `getRiffDueCards` `{deckID, reviewedCards}` / `getTreeRiffDueCards` `{rootID, reviewedCards}` / `getNotebookRiffDueCards` `{notebook, reviewedCards}` | `scope` + 对应 id |
| `grade` | `reviewRiffCard` `{deckID, cardID, rating, reviewedCards}` | `deckID, cardID, rating`（1–4，1=重来…4=简单） |
| `skip` | `skipReviewRiffCard` `{deckID, cardID, rating:-3, reviewedCards}` | `deckID, cardID` |

---

## 4. 上下文引用契约（B）

### 引用行（思源侧产出）

默认模板（就是 `DEFAULT_BLOCK_REF_TEMPLATE`，实现为准）：

```
<siyuan-block id="{id}" type="{type}" doc="{doc}" anchor="{anchor}"{selection} />
```

- `id` 块 ID；`type` 归一化后的块类型；`doc` 所属文档 ID；`anchor` 块首文本摘要（截断 40 字符）。
- `{selection}` 只在拖拽选区时替换为 ` selection="12-48"`（以**块原始 `textContent`** 为基准的码点区间；不是 `anchor` 的偏移），其余情况为空串。
- **不加 `root` / `hpath`**：拖拽路径不许新增网络请求，DOM 上也取不到这两者；自定义模板需要时用户自己填 `{doc}` 即可。
- 用户自定义模板继续可用；模板里不含 `{selection}` 时输出与旧版逐字节一致。

### 读法约定（DSH 侧产出，与工具同属 `siyuan-agent` 行）

用 `ctx.systemPrompt.section({ name: 'siyuan-reference', order: 60, interpolate: false, text })` 贡献一段说明，核心三句：

1. `<siyuan-block …/>` 是**引用不是内容**；
2. 引用它之前必须用 `mcp__siyuan__block`（`get_kramdown`）读取，未读就断言内容视为错误；
3. 需要整块正文时自己去取，不要让用户粘贴。

---

## 5. 轨道与文件所有权

| Lane | 归属 | 独占文件（只准改这些） | 验证 |
|---|---|---|---|
| 0 契约 | 主线（已完成） | `specs/**`、`dsh-bundle/siyuan-api.js`、`dsh-bundle/agent/index.js`、`cordis.patch.yml`、`package.json`、`scripts/tests/fake-kernel.mjs`、`scripts/tests/test-siyuan-api.mjs`、`scripts/tests/run-all.mjs` | `node scripts/tests/test-siyuan-api.mjs` |
| 1 牌组+卡片 | 子 agent A | `dsh-bundle/review/{deck,cards}.js`、`scripts/tests/test-review-deck-cards.mjs` | 自己的测试全绿 |
| 2 复习 | 子 agent B | `dsh-bundle/review/review.js`、`scripts/tests/test-review-due.mjs` | 自己的测试全绿 |
| 3 思源侧引用 | 子 agent C | `src/func/dsh-bridge/{block-payload,drag-payload}.ts`、`scripts/tests/test-dsh-bridge-drag.ts`、`scripts/e2e/scenarios/drag.mjs`（如需要） | `pnpm test` + `e2e:ui` |
| 4 读法约定 | 子 agent D | `dsh-bundle/agent/reference.js`、`dsh-bundle/docs/DETAIL.md`（新增一节） | 静态检查 + 安装后提示词可见 |

**禁止**：改别人的文件；改 `cordis.patch.yml`/`package.json`（需要新行由主线加）；往真实库写入；新增依赖。

---

## 6. 验收

见 `ACCEPTANCE.md`。全绿标准：

1. `node scripts/tests/run-all.mjs` 全绿（含新增 `.mjs`）。`siyuan-review` 与 `siyuan-reference` 两行已在实现后合并为 `siyuan-agent`（同一读者、同一客户端、同一生命周期；`siyuan-web-url` 因绑 `connection` 而独立）。
2. 真实库只读冒烟：`siyuan_deck list` → 含 `wiki-cards`（当前 `size=0`）；`siyuan_review due scope=deck` 能正常返回（当前 0 张，旧卡已成孤儿）。
3. `pnpm build` 通过；`dsh-bundle` 静态复制产物包含新文件。
4. `pnpm run e2e:ui` 全绿（思源侧引用改动）。
5. `npx tsc --noEmit -p .` 相对基线无新增报错（只比对被改文件）。
