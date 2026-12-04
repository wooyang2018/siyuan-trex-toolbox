> 归档说明：该轨道的产物（Host 工具）已于 2026-12-04 撤掉，能力改为内核 HTTP + 脚本。原文保留作为当时的任务书。

# Lane 1：牌组与卡片工具（`siyuan_deck` / `siyuan_cards`）

你是本仓的一个实现者。仓库根目录：`E:\Workspace\Developing\siyuan-trex-toolbox`。
先读 `specs/learning-loop/SPEC.md`（契约与工具面在这里，本文件不重复全部细节）。

## 你要交付的东西

两个文件（只准新建/修改这两个 + 你的测试文件）：

1. `dsh-bundle/review/deck.js` —— 导出 `export function deckTool(client)`，返回一个工具定义对象。
2. `dsh-bundle/review/cards.js` —— 导出 `export function cardsTool(client)`，返回一个工具定义对象。
3. `scripts/tests/test-review-deck-cards.mjs` —— 你的验收测试。

`client` 是 `dsh-bundle/siyuan-api.js` 的 `createKernelClient()` 返回值：`client.call(apiPath, body, { signal })`，返回 SiYuan 的 `data`，失败抛 `KernelError`（有 `api/code/status`）。

## 工具定义形态（不要 import `@deepseek-ai/*`）

```js
export function deckTool(client) {
    return {
        name: 'siyuan_deck',
        description: 'Manage SiYuan flashcard decks: list, create, rename, delete.',
        parameters: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['list', 'create', 'rename', 'delete'], description: '…' },
                name: { type: 'string', description: 'Deck name; create/rename only.' },
                deckID: { type: 'string', description: 'Deck id; rename/delete only.' },
                dryRun: { type: 'boolean', default: true, description: '…' },
            },
            required: ['action'],
            additionalProperties: false,
        },
        output: {
            schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' }, api: { type: 'string' }, data: {} },
                required: ['ok'],
            },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        async execute(args, exec) { /* … */ },
    }
}
```

## 端点映射（必须一字不差）

`siyuan_deck`
| action | 端点 | body |
|---|---|---|
| list | `/api/riff/getRiffDecks` | `{}` |
| create | `/api/riff/createRiffDeck` | `{ name }` |
| rename | `/api/riff/renameRiffDeck` | `{ name, deckID }` |
| delete | `/api/riff/removeRiffDeck` | `{ deckID }` |

`siyuan_cards`
| action | 端点 | body |
|---|---|---|
| add | `/api/riff/addRiffCards` | `{ deckID, blockIDs }` |
| remove | `/api/riff/removeRiffCards` | `{ deckID, blockIDs }` |
| reset | `/api/riff/resetRiffCards` | `{ type, id, deckID, blockIDs }` |
| set_due | `/api/riff/batchSetRiffCardsDueTime` | `{ cardDues }`（`due` 形如 `20261204080000`） |
| by_blocks | `/api/riff/getRiffCardsByBlockIDs` | `{ blockIDs }` |
| list | `scope=deck` → `/api/riff/getRiffDeckRiffCards`；`scope=doc` → `/api/riff/getTreeRiffCards`；`scope=notebook` → `/api/riff/getNotebookRiffCards` | `{ id, page }` |

## 行为要求

1. **dryRun 缺省 true**：写 action 在 `dryRun !== false` 时**不发请求**，返回 `{ ok: true, dryRun: true, api, body }`；`dryRun: false` 才调 `client.call`，返回 `{ ok: true, data }`。读 action（`list`/`by_blocks`）忽略该参数。
2. **参数校验**：缺必填参数时抛 `Error('siyuan_deck rename: deckID is required')` 这种带工具名与字段名的错误（模型会看到）。不要静默补默认值。
3. **失败不抛内核错误**：`client.call` 抛 `KernelError` 时返回 `{ ok: false, api, error: { code, message } }`；`code === 'unauthorized'` 时 message 里要提示「设置 SIYUAN_TOKEN」。**不要**把 token 写进任何字符串。
4. `exec.signal` 必须透传给 `client.call`。
5. 描述与参数说明用**英语**（这些进模型提示词）；代码注释用中文，写「为什么」不写「做什么」。

## 测试（`scripts/tests/test-review-deck-cards.mjs`）

用 `scripts/tests/fake-kernel.mjs`（已存在）：

```js
import { check, assert, summary } from './fake-dom.ts'
import { startFakeKernel } from './fake-kernel.mjs'
import { createKernelClient } from '../../dsh-bundle/siyuan-api.js'
import { deckTool } from '../../dsh-bundle/review/deck.js'
import { cardsTool } from '../../dsh-bundle/review/cards.js'
```

至少覆盖：
- 每个 action 都真的打到**正确端点**、body **完全等于**契约表（用 `kernel.calls` 断言）。
- 写 action 在缺省 dryRun 时不产生请求（`kernel.calls.length` 不变）。
- 缺必填参数抛错且错误消息含工具名与字段名。
- 内核返回 `code: 1` 时得到 `{ ok: false }` 且不含 token。
- `list` 三种 scope 分别命中三个端点。
- `exec.signal` 透传（可用 `kernel.delay` + abort 断言）。

运行：`node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/tests/test-review-deck-cards.mjs`，最后一行必须是 `summary('…')` 的统计。

## 完成标准

测试全绿；只改了你的三个文件；`git status` 里没有别的改动。回复我：改了哪些文件、测试输出最后一行、以及任何与 spec 不一致（需要我改 spec）的地方。
