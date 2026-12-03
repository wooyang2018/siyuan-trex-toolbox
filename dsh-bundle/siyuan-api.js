/**
 * 思源内核 HTTP 客户端 —— bundle 里**唯一**允许直连内核的地方。
 *
 * 为什么需要它：官方思源 MCP 没有复习（riff）工具，牌组与卡片只能走
 * `/api/riff/*`。把 HTTP 细节收在一个文件里，好处是工具层只写「端点 + 参数」，
 * 换鉴权方式、换地址、加超时都只改这一处。
 *
 * 三条硬约束：
 *   1. **Token 绝不出现在错误、日志或工具输出里。** `describe()` 只回答有没有，
 *      所有错误消息在返回前都会再过一遍 `redact()`。
 *   2. **返回 SiYuan 的 `data`，不返回信封。** 调用方关心的是牌组/卡片本身。
 *   3. **内核的 `code !== 0` 是错误，不是空数据。** 静默当成空数组会让模型
 *      对着「0 张卡」做决策，而真实原因是鉴权或 SQL 语法。
 */

export const DEFAULT_BASE = 'http://127.0.0.1:6806'

/** 内核调用失败。`api` 便于工具层原样回报，`code` 可能是 HTTP 状态或 SiYuan 的错误码。 */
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
 * 解析连接参数。
 *
 * 顺序：插件 config → 环境变量 → 默认值。本机 `accessAuthCode` 为空，
 * 所以默认**不带 token**；只有用户开了鉴权才需要设 `SIYUAN_TOKEN`。
 */
export function resolveKernelConfig(env = {}, config = {}) {
    const rawBase = String(config.apiUrl || env.SIYUAN_API_URL || '').trim() || DEFAULT_BASE
    const rawToken = String(config.token || env.SIYUAN_TOKEN || '').trim()
    const timeout = Number(config.timeoutMs)
    return {
        base: rawBase.replace(/\/+$/, ''),
        token: rawToken,
        timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 15_000,
    }
}

/** 把 token 从任意文本里抹掉：错误消息会流到模型和日志里 */
function redact(text, token) {
    const value = String(text ?? '')
    if (!token) return value
    return value.split(token).join('<redacted>')
}

/** 合并调用方 signal 与超时：任一触发都中断请求 */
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
 * 建一个客户端。
 *
 * @param {object} [options]
 * @param {string} [options.base]      形如 http://127.0.0.1:6806
 * @param {string} [options.token]     accessAuthCode；空串表示不带鉴权头
 * @param {number} [options.timeoutMs]
 * @param {Function} [options.fetchImpl] 测试注入
 */
export function createKernelClient({ base = DEFAULT_BASE, token = '', timeoutMs = 15_000, fetchImpl } = {}) {
    const origin = String(base || DEFAULT_BASE).replace(/\/+$/, '')
    const secret = String(token || '')
    const doFetch = fetchImpl || globalThis.fetch
    if (typeof doFetch !== 'function') {
        throw new Error('createKernelClient: no fetch implementation available')
    }

    async function call(api, body = {}, { signal } = {}) {
        if (typeof api !== 'string' || !api.startsWith('/api/')) {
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
            const unreachable = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(reason)
                || error?.name === 'TypeError'
            throw new KernelError(api, redact(
                unreachable ? `无法连接思源内核（${origin}），确认思源在运行` : reason, secret,
            ), { code: unreachable ? 'unreachable' : 'network' })
        } finally {
            guard.dispose()
        }

        if (!response.ok) {
            // 401/403 单独标出来：工具层要提示「设置 SIYUAN_TOKEN」，这跟内核报错不是一回事
            const code = response.status === 401 || response.status === 403 ? 'unauthorized' : 'http'
            throw new KernelError(api, redact(`${api} 返回 HTTP ${response.status}`, secret),
                { code, status: response.status })
        }

        let payload
        try {
            payload = await response.json()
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
        call,
        /** 只读 SQL：审计与查重都会用到，单独给个入口免得各处拼 body */
        sql: (statement, options) => call('/api/query/sql', { stmt: String(statement ?? '') }, options),
        /** 给诊断用：只回答「有没有 token」，绝不回显 */
        describe: () => ({ base: origin, hasToken: Boolean(secret) }),
    }
}
