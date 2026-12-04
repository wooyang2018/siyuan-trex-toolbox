/**
 * 内核 HTTP 客户端的验收
 *
 * 这层是两个脚本的地基，它错了上层全错。测的都是会「静默骗人」的点：
 * 只读白名单形同虚设、内核报错被当空数据、未知路由的空 200 被当成功、
 * token 漏进错误消息。
 */
const { check, assert, summary } = await import('./fake-dom.ts')
const { startFakeKernel } = await import('./fake-kernel.mjs')
const { createClient, resolveTarget, assertReadOnly, KernelError, DEFAULT_BASE } =
    await import('../tools/lib/siyuan-http.mjs')

// =====================================================================
// 连接参数
// =====================================================================
console.log('\n\x1b[1m▸ 连接参数：overrides > env > 默认\x1b[0m')
{
    check('全空用默认地址', resolveTarget({}, {}).base, DEFAULT_BASE)
    check('默认不带 token', resolveTarget({}, {}).token, '')
    check('env 生效', resolveTarget({ SIYUAN_API_URL: 'http://127.0.0.1:7000' }, {}).base, 'http://127.0.0.1:7000')
    check('overrides 覆盖 env',
        resolveTarget({ SIYUAN_API_URL: 'http://a:1' }, { apiUrl: 'http://b:2' }).base, 'http://b:2')
    check('尾部斜杠被吃掉', resolveTarget({}, { apiUrl: 'http://127.0.0.1:6806///' }).base, 'http://127.0.0.1:6806')
    check('非法超时回落默认', resolveTarget({}, { timeoutMs: -1 }).timeoutMs, 15000)
}

// =====================================================================
// 只读白名单
// =====================================================================
console.log('\n\x1b[1m▸ 只读白名单：分析脚本不该有写副作用\x1b[0m')
{
    for (const api of ['/api/riff/getRiffDecks', '/api/riff/getRiffDueCards', '/api/history/getHistoryItems',
        '/api/history/diffDocVersions', '/api/repo/getRepoSnapshots', '/api/query/sql', '/api/system/getWorkspaces']) {
        let error = null
        try { assertReadOnly(api) } catch (e) { error = e }
        check(`放行 ${api}`, error, null)
    }
    for (const api of ['/api/riff/reviewRiffCard', '/api/riff/addRiffCards', '/api/system/setAccessAuthCode',
        '/api/history/rollbackDocHistory', '/api/bazaar/install', 'not-an-api']) {
        let error = null
        try { assertReadOnly(api) } catch (e) { error = e }
        assert(Boolean(error), `拒绝 ${api}`)
        check(`拒绝码 ${api}`, error?.code, api === 'not-an-api' ? 'invalid-api' : 'read-only')
    }
}

// =====================================================================
// 请求与错误
// =====================================================================
const kernel = await startFakeKernel()
try {
    const client = createClient({ base: kernel.url })

    console.log('\n\x1b[1m▸ 请求形状\x1b[0m')
    kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'd1', name: 'wiki-cards', size: 0 }] }))
    const decks = await client.post('/api/riff/getRiffDecks', {})
    check('返回 data 而不是信封', decks, [{ id: 'd1', name: 'wiki-cards', size: 0 }])
    check('端点原样', kernel.calls.at(-1)?.api, '/api/riff/getRiffDecks')
    check('无 token 不发鉴权头', kernel.calls.at(-1)?.auth, '')
    check('describe 标记只读', client.describe().readOnly, true)

    console.log('\n\x1b[1m▸ 错误：内核 code、未知路由、鉴权\x1b[0m')
    kernel.reset()
    kernel.fail('/api/riff/getRiffDueCards', { code: 7, msg: 'deck not found' })
    let failed = null
    try { await client.post('/api/riff/getRiffDueCards', { deckID: 'x' }) } catch (e) { failed = e }
    check('内核错误码带出来', failed?.code, 7)
    check('内核消息带出来', failed?.message, 'deck not found')

    // 未知路由：200 + 空 body。这不是「没有数据」，必须当错误
    kernel.reset()
    kernel.raw('/api/riff/getRiffDeckRiffCards', { status: 200, body: '' })
    let empty = null
    try { await client.post('/api/riff/getRiffDeckRiffCards', { id: 'x' }) } catch (e) { empty = e }
    check('空响应被当错误', empty?.code, 'empty-response')
    assert(/可能不存在/.test(String(empty?.message)), '说明这是未知路由的形态')

    kernel.reset()
    kernel.raw('/api/riff/getRiffDecks', { status: 200, body: '<html>oops</html>' })
    let bad = null
    try { await client.post('/api/riff/getRiffDecks', {}) } catch (e) { bad = e }
    check('非 JSON 被当错误', bad?.code, 'bad-response')

    console.log('\n\x1b[1m▸ 写端点默认拒绝；显式 allowWrite 才发\x1b[0m')
    kernel.reset()
    let denied = null
    try { await client.post('/api/riff/reviewRiffCard', { deckID: 'd', cardID: 'c', rating: 3 }) } catch (e) { denied = e }
    check('只读客户端拒绝写端点', denied?.code, 'read-only')
    check('拒绝时一个请求都没发', kernel.calls.length, 0)

    const writer = createClient({ base: kernel.url, allowWrite: true })
    kernel.answer('/api/riff/reviewRiffCard', () => ({ code: 0, data: { ok: true } }))
    await writer.post('/api/riff/reviewRiffCard', { deckID: 'd', cardID: 'c', rating: 3 })
    check('显式允许后真的发出去', kernel.calls.length, 1)

    console.log('\n\x1b[1m▸ Token 不外泄\x1b[0m')
    const guarded = await startFakeKernel({ token: 'secret-abc' })
    try {
        const noToken = createClient({ base: guarded.url })
        let unauthorized = null
        try { await noToken.post('/api/riff/getRiffDecks', {}) } catch (e) { unauthorized = e }
        check('401 归为 unauthorized', unauthorized?.code, 'unauthorized')
        assert(!String(unauthorized?.message).includes('secret-abc'), '错误里没有 token')

        guarded.configure({ token: '' })
        guarded.answer('/api/riff/getRiffDecks', () => ({ code: -1, msg: 'bad token secret-abc' }))
        const echoed = createClient({ base: guarded.url, token: 'secret-abc' })
        let leaked = null
        try { await echoed.post('/api/riff/getRiffDecks', {}) } catch (e) { leaked = e }
        assert(!String(leaked?.message).includes('secret-abc'), '内核回显时被抹掉')
        assert(String(leaked?.message).includes('<redacted>'), '抹掉的位置可辨认')
    } finally {
        await guarded.close()
    }

    console.log('\n\x1b[1m▸ 超时与取消\x1b[0m')
    kernel.reset()
    kernel.configure({ delayMs: 300 })
    const slow = createClient({ base: kernel.url, timeoutMs: 40 })
    let timeout = null
    try { await slow.post('/api/riff/getRiffDecks', {}) } catch (e) { timeout = e }
    assert(Boolean(timeout), '超时被当错误而不是挂着')
    kernel.configure({ delayMs: 0 })

    kernel.configure({ delayMs: 300 })
    const controller = new AbortController()
    const pending = client.post('/api/riff/getRiffDecks', {}, { signal: controller.signal })
    controller.abort(new Error('cancelled'))
    let aborted = null
    try { await pending } catch (e) { aborted = e }
    assert(Boolean(aborted), '调用方 signal 能中断请求')
    kernel.configure({ delayMs: 0 })

    console.log('\n\x1b[1m▸ 连不上内核\x1b[0m')
    const closed = createClient({ base: 'http://127.0.0.1:1' })
    let unreachable = null
    try { await closed.post('/api/riff/getRiffDecks', {}) } catch (e) { unreachable = e }
    check('连不上归为 unreachable', unreachable?.code, 'unreachable')
    assert(/思源/.test(String(unreachable?.message)), '提示确认思源在运行')
    assert(unreachable instanceof KernelError, '抛的是 KernelError')
} finally {
    await kernel.close()
}

summary('思源内核 HTTP 客户端')
