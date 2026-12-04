> 归档说明：该轨道的产物（Host 工具）已于 2026-12-04 撤掉，能力改为内核 HTTP + 脚本。原文保留作为当时的任务书。

# Lane 2：复习工具（`siyuan_review`）

仓库根目录：`E:\Workspace\Developing\siyuan-trex-toolbox`。先读 `specs/learning-loop/SPEC.md`。

## 交付

只准改/新建：

1. `dsh-bundle/review/review.js` —— 导出 `export function reviewTool(client)`，返回工具定义对象。
2. `scripts/tests/test-review-due.mjs` —— 验收测试。

`client` 来自 `dsh-bundle/siyuan-api.js`：`client.call(apiPath, body, { signal })` → SiYuan 的 `data`；失败抛 `KernelError`（`api/code/status`）。

## 工具定义

`name: 'siyuan_review'`，`action ∈ due | grade | skip`，参数：

| 参数 | 类型 | 何时必填 |
|---|---|---|
| `action` | string enum | 总是 |
| `scope` | string enum `deck/doc/notebook` | `due` 必填；`grade`/`skip` 固定按 deck |
| `deckID` | string | `scope=deck` 或 `grade`/`skip` |
| `rootID` | string | `scope=doc` |
| `notebook` | string | `scope=notebook` |
| `reviewedCards` | boolean | 可选，原样透传 |
| `cardID` | string | `grade`/`skip` |
| `rating` | integer 1..4 | `grade`（1=重来 2=困难 3=良好 4=简单） |
| `dryRun` | boolean 默认 true | `grade`/`skip` |

## 端点映射

| action | 端点 | body |
|---|---|---|
| due `scope=deck` | `/api/riff/getRiffDueCards` | `{ deckID, reviewedCards? }` |
| due `scope=doc` | `/api/riff/getTreeRiffDueCards` | `{ rootID, reviewedCards? }` |
| due `scope=notebook` | `/api/riff/getNotebookRiffDueCards` | `{ notebook, reviewedCards? }` |
| grade | `/api/riff/reviewRiffCard` | `{ deckID, cardID, rating, reviewedCards? }` |
| skip | `/api/riff/skipReviewRiffCard` | `{ deckID, cardID, rating: -3, reviewedCards? }` |

## 行为要求

1. `due` 是读操作：永远直接请求，不被 dryRun 影响。
2. `grade`/`skip` 缺省 dryRun → 返回 `{ ok: true, dryRun: true, api, body }`，不发请求。
3. 参数缺失抛 `Error('siyuan_review grade: cardID is required')`；`rating` 越界抛 `Error('… rating must be 1..4')`。
4. `KernelError` → `{ ok: false, api, error: { code, message } }`；`unauthorized` 提示设置 `SIYUAN_TOKEN`；**任何字符串里都不出现 token**。
5. `exec.signal` 透传。
6. 描述/参数说明用英语；注释用中文且写「为什么」。

## 测试（`scripts/tests/test-review-due.mjs`）

用 `startFakeKernel()` + `createKernelClient()`（见 `scripts/tests/fake-kernel.mjs` 与 Lane 1 的写法）。至少覆盖：

- 三种 scope 的 due 命中**三个不同端点**、body 精确匹配。
- grade 缺省 dryRun 不发请求；`dryRun:false` 时发出 `{deckID, cardID, rating, reviewedCards}` 并返回内核 data。
- skip 发出的 `rating` 恒为 `-3`。
- rating 为 0/5 时抛错；缺 cardID 抛错并含工具名。
- 内核 `code!==0` → `{ ok:false }` 且不含 token。
- abort：`exec.signal` 中断时错误冒泡（fake kernel 支持 `delay`）。

运行：`node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/tests/test-review-due.mjs`。

## 完成标准

测试全绿；只改上述两个文件。回复：文件清单、测试末行、与 spec 的偏差。
