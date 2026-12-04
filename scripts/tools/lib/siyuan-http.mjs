/**
 * 思源内核 HTTP 客户端 —— 脚本与（将来的）任何调用方共用的一份。
 *
 * 为什么放在 `scripts/tools/lib/` 而不是 bundle 里：这些脚本要在**任何** agent 环境里
 * 跑（DSH、Claude Code、手工终端）。它们的依赖必须是「Node + 内核 HTTP」，不能是
 * DSH 的 Host 插件 API —— 那正是这一轮把工具从 bundle 里搬走的原因。
 *
 * 三条约束：
 *   1. **默认只读。** 这些脚本是分析工具，不该有写副作用；写操作要显式 `allowWrite`
 *      才会放行，且只放行白名单里的端点。防线在代码里，不靠调用者自觉。
 *   2. **Token 不进任何输出。** 错误消息、日志、抛出的异常都要先过 `redact`。
 *   3. **内核 `code !== 0` 是错误。** 静默当空数据会让分析结论骗人。
 */

export const DEFAULT_BASE = 'http://127.0.0.1:6806'

/** 内核调用失败。`api` 便于调用方原样回报，`code` 可能是 HTTP 状态或思源错误码。 */
export class KernelError extends Error {
    constructor(api, message, { code, status } = {}) {
        super(message)
        this.name = 'KernelError'
        this.api = api
        this.code = code
        this.status = status
    }
}

/**
 * 只读白名单。
 *
 * 用「允许前缀」而不是「禁止前缀」：新出现的写端点默认被拒，而不是默认被放行。
 * 需要写的时候由调用方显式传 `allowWrite: true`，并且仍然受这张表约束 ——
 * 这里列的都是分析所需：读牌组/到期、读历史版本、读快照、只读 SQL。
 */
const READ_ONLY_APIS = [
    /^\/api\/riff\/get/,
    /^\/api\/history\/(get|search|diff)/,
    /^\/api\/repo\/(get|search|check)/,
    // openRepoSnapshotFile 名字像写操作，实际是「读出某个快照版本的内容」，只读
    /^\/api\/repo\/openRepoSnapshotFile$/,
    /^\/api\/system\/get/,
    /^\/api\/query\/sql$/,
    /^\/api\/notebook\/ls/,
    /^\/api\/filetree\/get/,
    /^\/api\/search\//,
    /^\/api\/block\/get/,
    /^\/api\/attr\/get/,
]

export function assertReadOnly(api) {
    if (typeof api !== 'string' || !api.startsWith('/api/')) {
        throw new KernelError(String(api), `not a kernel API path: ${api}`, { code: 'invalid-api' })
    }
    if (!READ_ONLY_APIS.some((pattern) => pattern.test(api))) {
        throw new KernelError(api, `script is read-only: ${api} is not on the allow list`, { code: 'read-only' })
    }
    return api
}

/** 解析连接参数：调用方 → 环境变量 → 默认值。本机 `accessAuthCode` 为空，默认不带 token。 */
export function resolveTarget(env = {}, overrides = {}) {
    const rawBase = String(overrides.apiUrl || env.SIYUAN_API_URL || '').trim() || DEFAULT_BASE
    const rawToken = String(overrides.token || env.SIYUAN_TOKEN || '').trim()
    const timeout = Number(overrides.timeoutMs)
    return {
        base: rawBase.replace(/\/+$/, ''),
        token: rawToken,
        timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 15_000,
    }
}

function redact(text, token) {
    const value = String(text ?? '')
    if (!token) return value
    return value.split(token).join('<redacted>')
}

function withTimeout(signal, timeoutMs) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
    const onAbort = () => controller.abort(signal.reason)
    if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
    }
    return {
        signal: controller.signal,
        dispose: () => {
            clearTimeout(timer)
            signal?.removeEventListener?.('abort', onAbort)
        },
    }
}

/**
 * @param {object} [options]
 * @param {string} [options.base]
 * @param {string} [options.token]
 * @param {number} [options.timeoutMs]
 * @param {boolean} [options.allowWrite] 默认为 false：只放行只读端点
 * @param {Function} [options.fetchImpl] 测试注入
 */
export function createClient({ base = DEFAULT_BASE, token = '', timeoutMs = 15_000, allowWrite = false, fetchImpl } = {}) {
    const origin = String(base || DEFAULT_BASE).replace(/\/+$/, '')
    const secret = String(token || '')
    const doFetch = fetchImpl || globalThis.fetch
    if (typeof doFetch !== 'function') throw new Error('createClient: no fetch implementation available')

    async function post(api, body = {}, { signal } = {}) {
        if (!allowWrite) assertReadOnly(api)
        else if (typeof api !== 'string' || !api.startsWith('/api/')) {
            throw new KernelError(String(api), `not a kernel API path: ${api}`, { code: 'invalid-api' })
        }
        if (signal?.aborted) throw signal.reason ?? new Error('aborted')

        const headers = { 'Content-Type': 'application/json' }
        if (secret) headers.Authorization = `Token ${secret}`
        const guard = withTimeout(signal, timeoutMs)
        let response
        try {
            response = await doFetch(`${origin}${api}`, {
                method: 'POST',
                headers,
                body: JSON.stringify(body ?? {}),
                signal: guard.signal,
            })
        } catch (error) {
            const reason = String(error?.message ?? error)
            const unreachable = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(reason) || error?.name === 'TypeError'
            throw new KernelError(api, redact(
                unreachable ? `无法连接思源内核（${origin}），确认思源在运行` : reason, secret,
            ), { code: unreachable ? 'unreachable' : 'network' })
        } finally {
            guard.dispose()
        }

        if (!response.ok) {
            const code = response.status === 401 || response.status === 403 ? 'unauthorized' : 'http'
            throw new KernelError(api, redact(`${api} 返回 HTTP ${response.status}`, secret), { code, status: response.status })
        }

        // 未知路由会返回 200 + 空 body：这不是「没有数据」，必须当错误抛出来
        const text = await response.text()
        if (!text.trim()) {
            throw new KernelError(api, `内核返回空响应：${api} 可能不存在（未知路由与空结果同形）`, { code: 'empty-response' })
        }
        let payload
        try {
            payload = JSON.parse(text)
        } catch (error) {
            throw new KernelError(api, redact(`内核响应不是 JSON：${String(error)}`, secret), { code: 'bad-response' })
        }
        if (!payload || payload.code !== 0) {
            throw new KernelError(api, redact(payload?.msg || `内核返回错误码 ${payload?.code}`, secret),
                { code: payload?.code ?? 'kernel' })
        }
        return payload.data
    }

    return {
        base: origin,
        post,
        /** 只读 SQL：聚合统计常用，单独给入口免得各处拼 body */
        sql: (statement, options) => post('/api/query/sql', { stmt: String(statement ?? '') }, options),
        describe: () => ({ base: origin, hasToken: Boolean(secret), readOnly: !allowWrite }),
    }
}
