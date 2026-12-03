/**
 * `siyuan_deck`：思源闪卡牌组（riff deck）的增删改查。
 *
 * 为什么是一个工具带 `action` 而不是四个工具：牌组是同一个资源，「先 list 拿到
 * deckID，再 rename/delete」是一条链，同一条工具名下模型看得见全部合法动作，
 * 少猜一次参数名。端点仍与思源 1:1、不做业务化裁剪（`specs/learning-loop/SPEC.md` §3）。
 *
 * 写动作**默认干跑**：改名会让用户记忆里的旧牌组名消失，删除更没得撤销。
 * 先把 `(api, body)` 交给模型看一遍，比事后道歉便宜。
 */
import { KernelError } from '../siyuan-api.js'

const TOOL = 'siyuan_deck'

/** 需要 dryRun 把关的动作。list 是纯读，没有「先看一眼」的必要。 */
const WRITES = new Set(['create', 'rename', 'delete'])

/**
 * 参数 → 请求。
 *
 * 端点与 body 按契约表逐字拼，不在这里增删字段：思源那边就是按这几个键取值，
 * 多一个少一个都是另一种请求。
 */
function buildRequest(action, args) {
    switch (action) {
        case 'list':
            return { api: '/api/riff/getRiffDecks', body: {} }
        case 'create':
            return { api: '/api/riff/createRiffDeck', body: { name: requireString(action, args, 'name') } }
        case 'rename':
            return {
                api: '/api/riff/renameRiffDeck',
                body: {
                    name: requireString(action, args, 'name'),
                    deckID: requireString(action, args, 'deckID'),
                },
            }
        case 'delete':
            return { api: '/api/riff/removeRiffDeck', body: { deckID: requireString(action, args, 'deckID') } }
        default:
            // schema 的 enum 已经拦过一次；这里兜住绕过 schema 直接调用（测试、脚本）的路径
            throw new Error(`${TOOL}: unknown action "${String(action)}"`)
    }
}

/**
 * 必填字符串。缺了直接抛，**不**补空串：补出来的请求只会换回一条与用户输入无关的
 * 内核错误，模型只能对着它猜。消息里带工具名 + 动作 + 字段名，模型才知道补哪个。
 */
function requireString(action, args, field) {
    const value = args?.[field]
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`${TOOL} ${action}: ${field} is required`)
    }
    return value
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
export function deckTool(client) {
    return {
        name: TOOL,
        description: 'Manage SiYuan flashcard (riff) decks: list, create, rename, delete. '
            + 'Action "list" returns every deck with its card counts; the other actions change the library. '
            + 'Writes are dry-run by default: they return the exact request that would be sent and do not touch '
            + 'SiYuan, so show that plan to the user and only re-run with dryRun set to false after they agree '
            + '(renaming or deleting a deck cannot be undone). Results carry SiYuan\'s raw response in "data".',
        parameters: {
            type: 'object',
            properties: {
                action: {
                    type: 'string',
                    enum: ['list', 'create', 'rename', 'delete'],
                    description: 'Operation to run.',
                },
                name: {
                    type: 'string',
                    description: 'Deck name: the new name for create and rename. Ignored by list and delete.',
                },
                deckID: {
                    type: 'string',
                    description: 'Deck id as returned by action "list". Required by rename and delete.',
                },
                dryRun: {
                    type: 'boolean',
                    default: true,
                    description: 'Writes only. Default true returns {api, body} without sending it; '
                        + 'set false to actually call the kernel. Ignored by list.',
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
