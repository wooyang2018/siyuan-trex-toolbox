/**
 * 复习工具（`siyuan_review`）—— 看哪些卡到期、给它打分、跳过。
 *
 * 为什么三个 action 合成一个工具：三者共用「哪张卡、哪个牌组」这组参数，
 * 拆开只会让模型在「哪张该复习」和「给它打分」之间多跳一次工具调用。
 *
 * 为什么 grade/skip 缺省干跑：这两个端点是**写**复习历史，误调会真的推进
 * 用户的复习进度且无法撤销；缺省只回显将要发送的请求，必须被明确要求才落地。
 * `due` 只是读，干跑没有意义，所以永远直接请求，不受 dryRun 影响。
 *
 * 为什么这里不算业务逻辑：端点、body、rating 取值全部照 SPEC 1:1 透出，
 * 一旦在上层「顺手」过滤字段，模型看到的数据与思源里的就不一致了。
 */
import { KernelError } from '../siyuan-api.js'

const TOOL = 'siyuan_review'

/** 三个 scope 对应三个不同端点；id 字段名各不相同，所以连字段一起映射 */
const DUE = {
    deck: { api: '/api/riff/getRiffDueCards', id: 'deckID' },
    doc: { api: '/api/riff/getTreeRiffDueCards', id: 'rootID' },
    notebook: { api: '/api/riff/getNotebookRiffDueCards', id: 'notebook' },
}

const WRITE_API = {
    grade: '/api/riff/reviewRiffCard',
    skip: '/api/riff/skipReviewRiffCard',
}

/** 跳过复习固定用内核的 -3：这个值是内核协议里的哨兵，不能由调用方指定 */
const SKIP_RATING = -3

/**
 * 缺参数要当场说清「哪个 action 缺哪个字段」。
 * 含糊的报错会让模型换个说法重试，而不是去补参数。
 */
function requireField(args, action, field) {
    const raw = args?.[field]
    const value = raw == null ? '' : String(raw).trim()
    if (!value) throw new Error(`${TOOL} ${action}: ${field} is required`)
    return value
}

function requireRating(args) {
    const rating = Number(args?.rating)
    if (!Number.isInteger(rating) || rating < 1 || rating > 4) {
        throw new Error(`${TOOL} grade: rating must be 1..4 (1=again, 2=hard, 3=good, 4=easy)`)
    }
    return rating
}

/** 内核把「没有这个字段」与 `false` 当两种语义，所以只在模型显式传了布尔值时才带 */
function withReviewedCards(body, args) {
    if (typeof args?.reviewedCards === 'boolean') body.reviewedCards = args.reviewedCards
    return body
}

/**
 * 建工具定义。
 *
 * @param {{ call(api: string, body?: object, options?: { signal?: AbortSignal }): Promise<any> }} client
 */
export function reviewTool(client) {
    /**
     * 内核失败转成结构化结果：模型能读到 code 并自己决定下一步，事件流不被一次
     * HTTP 失败打断。参数错误相反 —— 那是调用方写错了，必须抛出去让模型看见。
     */
    async function call(api, body, exec, extra = {}) {
        try {
            const data = await client.call(api, body, { signal: exec?.signal })
            return { ok: true, ...extra, api, data }
        } catch (error) {
            // 取消不是内核故障：原样冒泡，否则运行时的取消会被记成一次网络错误
            if (exec?.signal?.aborted || error?.name === 'AbortError') throw error
            if (!(error instanceof KernelError)) throw error
            const message = error.code === 'unauthorized'
                ? `${error.message} — SiYuan requires authentication: set SIYUAN_TOKEN (the access auth code) and retry`
                : error.message
            return { ok: false, api: error.api ?? api, error: { code: error.code, message } }
        }
    }

    async function runDue(args, exec) {
        const scope = String(args?.scope ?? '').trim()
        if (!Object.hasOwn(DUE, scope)) {
            throw new Error(`${TOOL} due: scope must be one of deck/doc/notebook`)
        }
        const { api, id } = DUE[scope]
        const body = withReviewedCards({ [id]: requireField(args, 'due', id) }, args)
        return call(api, body, exec)
    }

    async function runWrite(action, args, exec) {
        const deckID = requireField(args, action, 'deckID')
        const cardID = requireField(args, action, 'cardID')
        // skip 不看调用方的 rating：端点要求恒为 -3，多传的值一律丢弃
        const rating = action === 'skip' ? SKIP_RATING : requireRating(args)
        const api = WRITE_API[action]
        const body = withReviewedCards({ deckID, cardID, rating }, args)
        // 只有显式 false 才真的写：模型忘传参数时宁可什么都不做
        if (args?.dryRun !== false) return { ok: true, dryRun: true, api, body }
        return call(api, body, exec, { dryRun: false })
    }

    return {
        name: TOOL,
        description:
            'SiYuan flashcard review (riff). action=due lists cards due for review and is read-only: '
            + 'scope=deck needs deckID, scope=doc needs rootID (document block id), scope=notebook needs notebook id. '
            + 'action=grade records one answer for a card and action=skip marks a card as skipped; both are WRITES that '
            + 'advance review history and default to dryRun=true, which only returns the request that would be sent. '
            + 'Pass dryRun=false only after the user has agreed to change their review state. '
            + 'Ratings: 1=again, 2=hard, 3=good, 4=easy (skip always sends -3).',
        parameters: {
            type: 'object',
            properties: {
                action: {
                    type: 'string',
                    enum: ['due', 'grade', 'skip'],
                    description: 'due = list due cards (read-only); grade = record a rating for one card; skip = mark one card as skipped.',
                },
                scope: {
                    type: 'string',
                    enum: ['deck', 'doc', 'notebook'],
                    description: 'Required for action=due. deck = one deck, doc = a document subtree, notebook = a whole notebook.',
                },
                deckID: {
                    type: 'string',
                    description: 'Deck id. Required for scope=deck, and always required for action=grade / action=skip.',
                },
                rootID: {
                    type: 'string',
                    description: 'Root (document) block id. Required for scope=doc.',
                },
                notebook: {
                    type: 'string',
                    description: 'Notebook id. Required for scope=notebook.',
                },
                reviewedCards: {
                    type: 'boolean',
                    description: 'Passed through to the kernel unchanged; omit it to use the kernel default.',
                },
                cardID: {
                    type: 'string',
                    description: 'Card id to answer. Required for action=grade / action=skip.',
                },
                rating: {
                    type: 'integer',
                    description: '1=again, 2=hard, 3=good, 4=easy. Required for action=grade; ignore for action=skip (always -3).',
                },
                dryRun: {
                    type: 'boolean',
                    description: 'For action=grade / action=skip: defaults to true and returns {api, body} without sending. Set false to actually write.',
                },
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
        async execute(rawArgs, exec) {
            const args = rawArgs ?? {}
            const action = String(args.action ?? '').trim()
            if (action === 'due') return runDue(args, exec)
            if (action === 'grade' || action === 'skip') return runWrite(action, args, exec)
            throw new Error(`${TOOL}: action must be one of due/grade/skip`)
        },
    }
}
