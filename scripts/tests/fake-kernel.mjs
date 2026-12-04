/**
 * 假内核：让复习工具在**不碰真实库**的前提下被完整测到。
 *
 * 它只做三件事：收下 POST、按 `api` 路由到用例给的应答、记录每一次调用
 * （端点 + body + 鉴权头）。断言因此可以精确到「发了哪个端点、参数一不一样」，
 * 而不是只看函数有没有返回值。
 *
 * 与 RPC 版 `window.require` 替身（`scripts/e2e/rpc/`）的区别：那个是给**浏览器里的
 * 面板**假装 Node，这个是给**Node 里的工具**假装思源内核。二者不要混用。
 */
import { createServer } from 'node:http'

/** 每个端点给一个形状正确的空答案，避免用例为了无关端点写噪音 */
const EMPTY_DATA = {
    '/api/riff/getRiffDecks': [],
    '/api/riff/getRiffDueCards': { cards: [], unreviewedCount: 0 },
    '/api/riff/getTreeRiffDueCards': { cards: [], unreviewedCount: 0 },
    '/api/riff/getNotebookRiffDueCards': { cards: [], unreviewedCount: 0 },
    '/api/riff/getRiffCardsByBlockIDs': { blocks: [] },
    '/api/riff/getRiffDeckRiffCards': { cards: [], pageCount: 1 },
    '/api/riff/getTreeRiffCards': { cards: [], pageCount: 1 },
    '/api/riff/getNotebookRiffCards': { cards: [], pageCount: 1 },
    '/api/query/sql': [],
}

const reply = (res, status, payload) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(payload))
}

/**
 * @param {object} [options]
 * @param {string} [options.token]  非空时要求 `Authorization: Token <token>`，否则回 401
 * @param {number} [options.delayMs] 每个应答延迟多少毫秒（测超时/取消）
 */
export async function startFakeKernel({ token = '', delayMs = 0 } = {}) {
    /** @type {Array<{api: string, body: any, auth: string}>} */
    const calls = []
    /** 用例可覆盖任意端点的应答 */
    const responders = new Map()
    /** 用例可让某端点返回裸文本（模拟未知路由的「200 + 空 body」） */
    const rawReplies = new Map()
    let delay = delayMs
    let requiredToken = token

    const server = createServer((req, res) => {
        if (req.method !== 'POST') {
            reply(res, 405, { code: -1, msg: 'method not allowed' })
            return
        }
        let raw = ''
        req.on('data', (chunk) => { raw += chunk })
        req.on('end', () => {
            const api = req.url ?? ''
            let body = {}
            try { body = JSON.parse(raw || '{}') } catch { body = { '__unparsable': raw } }
            const auth = req.headers.authorization ?? ''
            calls.push({ api, body, auth })

            if (requiredToken && auth !== `Token ${requiredToken}`) {
                reply(res, 401, { code: -1, msg: 'unauthorized' })
                return
            }

            const responder = responders.get(api)
            if (rawReplies.has(api)) {
                const raw = rawReplies.get(api)
                const send = () => {
                    res.statusCode = raw.status ?? 200
                    res.setHeader('content-type', raw.contentType ?? 'text/plain')
                    res.end(raw.body ?? '')
                }
                if (delay > 0) setTimeout(send, delay)
                else send()
                return
            }
            const answer = responder
                ? responder(body)
                : { code: 0, data: EMPTY_DATA[api] ?? {} }
            const send = () => reply(res, 200, answer)
            if (delay > 0) setTimeout(send, delay)
            else send()
        })
    })

    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    const { port } = server.address()

    return {
        url: `http://127.0.0.1:${port}`,
        calls,
        /** 覆盖某端点的应答：`fn(body)` 返回 SiYuan 信封 `{code, msg, data}` */
        answer(api, fn) { responders.set(api, fn) },
        /** 让某端点直接报错（内核形态：code !== 0） */
        fail(api, { code = 1, msg = 'kernel failed' } = {}) {
            responders.set(api, () => ({ code, msg }))
        },
        /** 让某端点返回裸文本/空 body（模拟未知路由：200 + 空） */
        raw(api, { status = 200, body = '', contentType = 'text/plain' } = {}) {
            rawReplies.set(api, { status, body, contentType })
        },
        /** 改延迟与鉴权要求，测超时/401 时用 */
        configure({ delayMs: nextDelay, token: nextToken } = {}) {
            if (nextDelay !== undefined) delay = nextDelay
            if (nextToken !== undefined) requiredToken = nextToken
        },
        reset() {
            calls.length = 0
            responders.clear()
            rawReplies.clear()
            delay = delayMs
            requiredToken = token
        },
        close: () => new Promise((done) => server.close(done)),
    }
}
