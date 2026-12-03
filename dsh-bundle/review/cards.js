/**
 * `siyuan_cards`：牌组里卡片（riff card）的增删、重置进度、改到期时间与查询。
 *
 * 为什么和 `siyuan_deck` 分开：卡片是另一个资源，动作多且参数各异（权限范围
 * `scope`、批量 `cardDues`）。塞进牌组工具会让「改一个牌组的名字」和「批量改
 * 几百张卡的到期时间」共用一份参数表，模型更容易传错键。两者各自独立，
 * 也就能单独替换、单独卸载（与 `review/index.js` 的注释一致）。
 *
 * 写动作**默认干跑**：add/remove 动的是用户的复习计划，set_due 直接改写下次复习
 * 时间，内核都没有撤销接口。先让模型把 `(api, body)` 摆给用户看。
 */
import { KernelError } from '../siyuan-api.js'

const TOOL = 'siyuan_cards'

/** 需要 dryRun 把关的动作。by_blocks / list 是纯读。 */
const WRITES = new Set(['add', 'remove', 'reset', 'set_due'])

/** 三个 list scope 各对应一个端点：思源把它们做成了三个接口，不是同一个接口的参数 */
const LIST_ENDPOINTS = {
    // 实测：分页取卡的真实端点只有 getRiffCards / getTreeRiffCards / getNotebookRiffCards。
    // 前端是模板拼出来的 `get${C}RiffCards`，C 为空时就是 `getRiffCards`——
    // 桌面包里**不存在** `getRiffDeckRiffCards`，请求它会得到空的 200 响应（与未知路由同形）。
    deck: '/api/riff/getRiffCards',
    doc: '/api/riff/getTreeRiffCards',
    notebook: '/api/riff/getNotebookRiffCards',
}

/** 契约要求的 due 形状：YYYYMMDDHHmmss（14 位数字） */
const DUE_PATTERN = /^\d{14}$/

/**
 * 参数 → 请求。端点与 body 按契约表逐字拼，不在这里增删字段。
 */
function buildRequest(action, args) {
    switch (action) {
        case 'add':
            return {
                api: '/api/riff/addRiffCards',
                body: {
                    deckID: requireString(action, args, 'deckID'),
                    blockIDs: requireBlockIDs(action, args),
                },
            }
        case 'remove':
            return {
                api: '/api/riff/removeRiffCards',
                body: {
                    deckID: requireString(action, args, 'deckID'),
                    blockIDs: requireBlockIDs(action, args),
                },
            }
        case 'reset':
            // 契约里 reset 的 body 恒有四个键。type 不是 deck 时 deckID 不参与定位，
            // 但省掉这个键 body 就不再是契约表里的那一份，所以缺省填空串
            // （思源自己的前端也总是带上这个键，从不省略）。
            return {
                api: '/api/riff/resetRiffCards',
                body: {
                    type: requireString(action, args, 'type'),
                    id: requireString(action, args, 'id'),
                    deckID: optionalString(args, 'deckID'),
                    blockIDs: requireBlockIDs(action, args),
                },
            }
        case 'set_due':
            return {
                api: '/api/riff/batchSetRiffCardsDueTime',
                body: { cardDues: requireCardDues(action, args) },
            }
        case 'by_blocks':
            return {
                api: '/api/riff/getRiffCardsByBlockIDs',
                body: { blockIDs: requireBlockIDs(action, args) },
            }
        case 'list':
            return {
                api: listEndpoint(action, args),
                body: {
                    id: requireString(action, args, 'id'),
                    page: requirePage(action, args),
                },
            }
        default:
            // schema 的 enum 已经拦过一次；这里兜住绕过 schema 直接调用的路径
            throw new Error(`${TOOL}: unknown action "${String(action)}"`)
    }
}

/**
 * 必填字符串。缺了直接抛，**不**补空串：补出来的请求只会换回一条与用户输入无关的
 * 内核错误。消息里带工具名 + 动作 + 字段名，模型才知道补哪个。
 */
function requireString(action, args, field) {
    const value = args?.[field]
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`${TOOL} ${action}: ${field} is required`)
    }
    return value
}

/** 可省略的字符串：给了就必须是字符串（不接受数字冒充 id），没给回空串维持 body 形状 */
function optionalString(args, field) {
    const value = args?.[field]
    if (value === undefined || value === null) return ''
    if (typeof value !== 'string') throw new Error(`${TOOL} reset: ${field} must be a string`)
    return value
}

/**
 * blockIDs 既必填、又只能是「非空 id 串的数组」。
 *
 * 空数组单独拦：`add` 带空数组在内核里是「什么也不做」，调用方却会以为自己加过卡了。
 */
function requireBlockIDs(action, args) {
    const ids = args?.blockIDs
    if (!Array.isArray(ids) || ids.length === 0) {
        throw new Error(`${TOOL} ${action}: blockIDs is required`)
    }
    if (ids.some((id) => typeof id !== 'string' || id.trim() === '')) {
        throw new Error(`${TOOL} ${action}: blockIDs must be an array of block id strings`)
    }
    return ids
}

/**
 * cardDues 是批量接口，一个坏元素会连累整批。
 *
 * `due` 在这里就按契约的 14 位形状拦下：交给内核时它只会报一条看不出
 * 是第几个元素、哪个字段错了的错误，而模型要改的正是那一个元素。
 */
function requireCardDues(action, args) {
    const dues = args?.cardDues
    if (!Array.isArray(dues) || dues.length === 0) {
        throw new Error(`${TOOL} ${action}: cardDues is required`)
    }
    return dues.map((entry, index) => {
        const id = entry?.id
        if (typeof id !== 'string' || id.trim() === '') {
            throw new Error(`${TOOL} ${action}: cardDues[${index}].id is required`)
        }
        const due = entry?.due
        if (typeof due !== 'string' || !DUE_PATTERN.test(due)) {
            throw new Error(`${TOOL} ${action}: cardDues[${index}].due must be a YYYYMMDDHHmmss string`)
        }
        return { id, due }
    })
}

/** scope → 端点。写错 scope 时直接说不接受哪些值，别让模型去猜端点表 */
function listEndpoint(action, args) {
    const scope = args?.scope
    if (typeof scope !== 'string' || scope === '') {
        throw new Error(`${TOOL} ${action}: scope is required`)
    }
    const api = LIST_ENDPOINTS[scope]
    if (!api) throw new Error(`${TOOL} ${action}: scope must be deck, doc or notebook`)
    return api
}

/**
 * page 缺省 1。
 *
 * 契约里 list 的 body 恒为 `{id, page}`；第一页是唯一合理的起点，想翻页必须
 * 显式传（上一页的 pageCount 决定翻到哪为止）。这是补齐端点的形状，不是替
 * 模型决定取哪一页。
 */
function requirePage(action, args) {
    const page = args?.page
    if (page === undefined || page === null) return 1
    if (!Number.isInteger(page) || page < 1) {
        throw new Error(`${TOOL} ${action}: page must be a positive integer`)
    }
    return page
}

/**
 * 内核失败 → 模型可读的错误。
 *
 * 客户端已经把 token 从消息里抹掉了，这里也不能再拼任何连接凭据：工具输出会进
 * 模型上下文、也会被用户看见，token 一旦进来就收不回去。401/403 单独给一句
 * 「设 SIYUAN_TOKEN」——用户能直接动手，而不是被丢去查网络。
 */
function toError(error) {
    const code = error?.code ?? 'kernel'
    const message = String(error?.message ?? error ?? 'kernel call failed')
    if (code !== 'unauthorized') return { code, message }
    return {
        code,
        message: `${message} — SiYuan rejected the request as unauthorized: set the SIYUAN_TOKEN environment variable to your SiYuan API token (Settings > About > API token) and restart the host.`,
    }
}

/** 发请求：只有内核失败折成 `ok:false`，其余错误原样冒泡 */
async function send(client, request, exec) {
    try {
        const data = await client.call(request.api, request.body, { signal: exec?.signal })
        return { ok: true, api: request.api, data }
    } catch (error) {
        // 取消要原样冒泡：折成 `ok:false` 会把一次用户取消记成内核网络故障，
        // 会话里留下一条假的「思源连不上」。
        if (exec?.signal?.aborted || error?.name === 'AbortError') throw error
        // 非内核错误是程序缺陷（比如我们自己传错了参数类型），吞掉就再也查不出来
        if (!(error instanceof KernelError)) throw error
        return { ok: false, api: request.api, error: toError(error) }
    }
}

/**
 * @param {{ call: (api: string, body: object, options?: { signal?: AbortSignal }) => Promise<any> }} client
 *   即 `createKernelClient()` 的返回值。
 */
export function cardsTool(client) {
    return {
        name: TOOL,
        description: 'Work with the flashcards (riff cards) stored in SiYuan decks: add blocks as cards, remove '
            + 'them, reset their schedule, set their next due time, or list cards for blocks / a deck / a document '
            + 'subtree / a notebook. Writes are dry-run by default: they return the exact request that would be sent '
            + 'and do not touch SiYuan, so show that plan to the user and only re-run with dryRun set to false after '
            + 'they agree. Results carry SiYuan\'s raw response in "data"; list endpoints page, so pass "page" and '
            + 'stop at the returned pageCount.',
        parameters: {
            type: 'object',
            properties: {
                action: {
                    type: 'string',
                    enum: ['add', 'remove', 'reset', 'set_due', 'by_blocks', 'list'],
                    description: 'Operation to run.',
                },
                deckID: {
                    type: 'string',
                    description: 'Target deck id. Required by add and remove; optional for reset '
                        + '(ignored when type is not a deck).',
                },
                blockIDs: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Block ids, never empty. For add/remove/reset: the blocks to act on. For '
                        + 'by_blocks: the blocks whose card state you want back.',
                },
                type: {
                    type: 'string',
                    description: 'Reset only: which scope "id" identifies — "deck" for a deck, "doc" for a document '
                        + 'subtree, "notebook" for a notebook. Passed to the kernel unchanged.',
                },
                id: {
                    type: 'string',
                    description: 'Reset and list: the resource id, matching "type"/"scope" — deck id, document root '
                        + 'id, or notebook id.',
                },
                scope: {
                    type: 'string',
                    enum: ['deck', 'doc', 'notebook'],
                    description: 'List only: which collection to page through — "deck" (all cards in a deck), '
                        + '"doc" (a document subtree) or "notebook" (a whole notebook).',
                },
                page: {
                    type: 'integer',
                    default: 1,
                    description: 'List only: 1-based page number, default 1. Use the returned pageCount to know '
                        + 'when to stop.',
                },
                cardDues: {
                    type: 'array',
                    description: 'set_due only: cards whose next due time to set, e.g. '
                        + '[{ "id": "20240101120000-abc123", "due": "20261204080000" }]. due is YYYYMMDDHHmmss.',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', description: 'Card id (the block id the card belongs to).' },
                            due: { type: 'string', description: 'Next due time as YYYYMMDDHHmmss.' },
                        },
                        required: ['id', 'due'],
                        additionalProperties: false,
                    },
                },
                dryRun: {
                    type: 'boolean',
                    default: true,
                    description: 'Writes only. Default true returns {api, body} without sending it; set false to '
                        + 'actually call the kernel. Ignored by by_blocks and list.',
                },
            },
            required: ['action'],
            additionalProperties: false,
        },
        output: {
            schema: {
                type: 'object',
                properties: {
                    ok: { type: 'boolean' },
                    api: { type: 'string' },
                    data: {},
                },
                required: ['ok'],
            },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        async execute(args = {}, exec = {}) {
            const action = args?.action
            if (typeof action !== 'string' || action === '') {
                throw new Error(`${TOOL}: action is required`)
            }
            const request = buildRequest(action, args)
            // 先校验再干跑：干跑返回的 body 必须是真会发出去的那一份，缺参时
            // 返回一个带空字段的 body 等于教模型照着一个坏请求去确认。
            if (WRITES.has(action) && args.dryRun !== false) {
                return { ok: true, dryRun: true, api: request.api, body: request.body }
            }
            return send(client, request, exec)
        },
    }
}
