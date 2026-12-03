/**
 * 内核客户端的验收测试
 *
 * 这层是所有复习工具的地基，它错了上层全错。测的都是「会静默骗人」的点：
 * 没带 token 却被当成没数据、内核报错被当成空数组、token 被写进错误消息、
 * 请求超时了却一直挂着。
 */
const { check, assert, summary } = await import('./fake-dom.ts')
const { startFakeKernel } = await import('./fake-kernel.mjs')
const { createKernelClient, resolveKernelConfig, KernelError, DEFAULT_BASE } =
    await import('../../dsh-bundle/siyuan-api.js')

// =====================================================================
// 配置解析
// =====================================================================
console.log('\n\x1b[1m▸ 连接参数：config > env > 默认\x1b[0m')
{
    check('全空时用默认地址', resolveKernelConfig({}, {}).base, DEFAULT_BASE)
    check('默认不带 token', resolveKernelConfig({}, {}).token, '')
    check('env 生效', resolveKernelConfig({ SIYUAN_API_URL: 'http://127.0.0.1:7000' }, {}).base,
        'http://127.0.0.1:7000')
    check('config 覆盖 env',
        resolveKernelConfig({ SIYUAN_API_URL: 'http://a:1' }, { apiUrl: 'http://b:2' }).base, 'http://b:2')
    check('尾部斜杠被吃掉',
        resolveKernelConfig({}, { apiUrl: 'http://127.0.0.1:6806///' }).base, 'http://127.0.0.1:6806')
    check('超时默认 15s', resolveKernelConfig({}, {}).timeoutMs, 15000)
    check('非法超时回落默认', resolveKernelConfig({}, { timeoutMs: -5 }).timeoutMs, 15000)
}

// =====================================================================
// 请求形状
// =====================================================================
const kernel = await startFakeKernel()
const client = createKernelClient({ base: kernel.url })

console.log('\n\x1b[1m▸ 请求：端点原样、body 原样、无 token 时不发鉴权头\x1b[0m')
{
    kernel.reset()
    kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'deck-1', name: 'wiki-cards' }] }))
    const decks = await client.call('/api/riff/getRiffDecks', {})
    check('返回的是 data 而不是信封', decks, [{ id: 'deck-1', name: 'wiki-cards' }])
    check('端点原样', kernel.calls[0]?.api, '/api/riff/getRiffDecks')
    check('body 原样', kernel.calls[0]?.body, {})
    check('没有 token 就不发 Authorization', kernel.calls[0]?.auth, '')

    kernel.answer('/api/riff/createRiffDeck', (body) => ({ code: 0, data: { id: 'd2', name: body.name } }))
    await client.call('/api/riff/createRiffDeck', { name: 'study' })
    check('写请求带 body', kernel.calls[1]?.body, { name: 'study' })

    await client.sql("SELECT 1 FROM blocks LIMIT 1")
    check('sql 走 query/sql', kernel.calls[2]?.api, '/api/query/sql')
    check('sql 用 stmt 字段', kernel.calls[2]?.body, { stmt: 'SELECT 1 FROM blocks LIMIT 1' })

    check('describe 不回显 token', client.describe(), { base: kernel.url, hasToken: false })
}

// =====================================================================
// 错误
// =====================================================================
console.log('\n\x1b[1m▸ 错误：内核 code 必须当错误，不能当空数据\x1b[0m')
{
    kernel.reset()
    kernel.fail('/api/riff/addRiffCards', { code: 7, msg: 'deck not found' })
    let caught = null
    try { await client.call('/api/riff/addRiffCards', { deckID: 'x', blockIDs: ['a'] }) } catch (e) { caught = e }
    check('抛的是 KernelError', caught instanceof KernelError, true)
    check('带内核错误码', caught?.code, 7)
    check('带内核消息', caught?.message, 'deck not found')
    check('带端点名', caught?.api, '/api/riff/addRiffCards')

    let badPath = null
    try { await client.call('riff/getRiffDecks') } catch (e) { badPath = e }
    check('非 /api/ 路径直接拒绝', badPath?.code, 'invalid-api')
}

console.log('\n\x1b[1m▸ 鉴权：401 归为 unauthorized，且 token 不进消息\x1b[0m')
{
    const guarded = await startFakeKernel({ token: 'secret-abc' })
    try {
        const noToken = createKernelClient({ base: guarded.url })
        let bad = null
        try { await noToken.call('/api/riff/getRiffDecks') } catch (e) { bad = e }
        check('401 归类为 unauthorized', bad?.code, 'unauthorized')
        assert(!String(bad?.message).includes('secret-abc'), '错误消息里没有 token');

        // 内核把 token 回显进 msg 时也不许漏出去
        guarded.configure({ token: '' })
        guarded.answer('/api/riff/getRiffDecks', () => ({ code: -1, msg: 'bad token secret-abc' }))
        const withToken = createKernelClient({ base: guarded.url, token: 'secret-abc' })
        let echoed = null
        try { await withToken.call('/api/riff/getRiffDecks') } catch (e) { echoed = e }
        assert(!String(echoed?.message).includes('secret-abc'), '内核回显 token 时被抹掉');
        assert(String(echoed?.message).includes('<redacted>'), '抹掉的位置可辨认');

        guarded.reset()
        guarded.configure({ token: 'secret-abc' })
        const ok = createKernelClient({ base: guarded.url, token: 'secret-abc' })
        await ok.call('/api/riff/getRiffDecks')
        check('带对了 token 才放行', guarded.calls.at(-1)?.auth, 'Token secret-abc')
    } finally {
        await guarded.close()
    }
}

console.log('\n\x1b[1m▸ 连不上 / 超时 / 取消\x1b[0m')
{
    const closed = createKernelClient({ base: 'http://127.0.0.1:1' })
    let unreachable = null
    try { await closed.call('/api/riff/getRiffDecks') } catch (e) { unreachable = e }
    check('连不上归为 unreachable', unreachable?.code, 'unreachable')
    assert(/思源/.test(String(unreachable?.message)), '提示确认思源在运行');

    kernel.reset()
    kernel.configure({ delayMs: 300 })
    const slow = createKernelClient({ base: kernel.url, timeoutMs: 40 })
    let timeout = null
    try { await slow.call('/api/riff/getRiffDecks') } catch (e) { timeout = e }
    assert(Boolean(timeout), '超时被当成错误而不是挂着');

    kernel.configure({ delayMs: 300 })
    const controller = new AbortController()
    const pending = client.call('/api/riff/getRiffDecks', {}, { signal: controller.signal })
    controller.abort(new Error('user cancelled'))
    let aborted = null
    try { await pending } catch (e) { aborted = e }
    assert(Boolean(aborted), '调用方的 signal 能中断请求');
    kernel.configure({ delayMs: 0 })
}

await kernel.close()

summary('思源内核客户端')
