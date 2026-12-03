/**
 * 复习工具行的装配测试
 *
 * 守的不是某个端点，而是「三组工具都被登记、名字没写错、能端到端跑一次」。
 * 单测按文件拆开后，最容易漏的就是接线：文件都对，`apply()` 里却少登记一个，
 * 或者导入名写错 —— 这种错在 DSH 里表现为「工具就是没有」，没有任何报错。
 *
 * 用假 ctx + 假内核，不连真实思源。
 */
const { check, assert, summary } = await import('./fake-dom.ts')
const { startFakeKernel } = await import('./fake-kernel.mjs')
const plugin = await import('../../dsh-bundle/review/index.js')

const kernel = await startFakeKernel()
try {
    kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'd1', name: 'wiki-cards', size: 0 }] }))

    /** 假 ctx：只实现 apply 用到的三样东西 */
    const registered = []
    const disposers = []
    const logs = []
    const ctx = {
        tools: { register: (definition) => { registered.push(definition); return () => {} } },
        effect: (fn) => { const disposer = fn(); if (typeof disposer === 'function') disposers.push(disposer) },
        logger: { info: (line) => logs.push(line), warn: (line) => logs.push(line) },
    }

    plugin.apply(ctx, { apiUrl: kernel.url, timeoutMs: 2000 })

    check('登记了三个工具', registered.map((d) => d.name).sort(), ['siyuan_cards', 'siyuan_deck', 'siyuan_review'])
    check('inject 声明了 tools', plugin.inject, ['tools'])
    assert(disposers.length >= 3, `每个登记都有 disposer（拿到 ${disposers.length} 个）`)
    assert(logs.some((line) => line.includes('siyuan-review')), '启动时打一行连接信息（不含 token）')
    // 用「正向白名单」而不是负向环视：`token:\s*(?!yes|no)` 里 `\s*` 会回溯到 0 个字符，
    // 连 `token: no` 也判成命中。这里只允许 `token:} yes|no` 这一种形状。
    assert(
        logs.every((line) => !line.includes('token:') || /token: (yes|no)(?:\b|\))/.test(line)),
        `日志里只出现 token 的有无（实际：${logs.join(' | ')}）`,
    )

    // 端到端走一次只读 action：证明定义对象的 execute 形状与 client 对得上
    const deck = registered.find((d) => d.name === 'siyuan_deck')
    const result = await deck.execute({ action: 'list' }, { signal: new AbortController().signal })
    check('list 端到端可用', result?.ok, true)
    check('拿到内核数据', result?.data?.[0]?.name, 'wiki-cards')
    check('打开的是 getRiffDecks', kernel.calls.at(-1)?.api, '/api/riff/getRiffDecks')

    // 输出契约：output.schema 必须存在（缺了 DSH 会直接拒绝登记）
    for (const definition of registered) {
        assert(typeof definition.output?.render === 'function', `${definition.name} 有 render`)
        assert(typeof definition.output?.schema === 'object', `${definition.name} 有 output.schema`)
        assert(typeof definition.parameters?.type === 'string', `${definition.name} 的 parameters 是 JSON Schema`)
    }
} finally {
    await kernel.close()
}

summary('复习工具装配')
