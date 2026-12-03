/**
 * 复习工具（`siyuan_review`）的验收测试
 *
 * 测的都是「会静默骗人」的点：三个 scope 是不是真的发到三个不同端点、
 * 干跑有没有偷偷发请求、skip 会不会把调用方的 rating 漏出去、内核报错
 * 会不会被当成成功、取消会不会被吞成一次网络错误、输出里会不会带 token。
 *
 * 全部跑在假内核上（`fake-kernel.mjs`），不碰真实思源库。
 */
const { check, assert, summary } = await import('./fake-dom.ts')
const { startFakeKernel } = await import('./fake-kernel.mjs')
const { createKernelClient } = await import('../../dsh-bundle/siyuan-api.js')
const { reviewTool } = await import('../../dsh-bundle/review/review.js')

const kernel = await startFakeKernel()
const tool = reviewTool(createKernelClient({ base: kernel.url }))

/** 只关心「抛没抛、抛的是什么消息」：参数错误必须冒泡，不能被转成 { ok:false } */
async function failure(fn) {
    try {
        const value = await fn()
        return { thrown: false, value }
    } catch (error) {
        return { thrown: true, message: String(error?.message ?? error) }
    }
}

const lastCall = () => kernel.calls.at(-1)

// =====================================================================
// 形状
// =====================================================================
console.log('\n\x1b[1m▸ 工具定义：普通对象、参数面、输出契约\x1b[0m')
{
    check('工具名', tool.name, 'siyuan_review')
    check('action 枚举', tool.parameters.properties.action.enum, ['due', 'grade', 'skip'])
    check('scope 枚举', tool.parameters.properties.scope.enum, ['deck', 'doc', 'notebook'])
    check('只有 action 必填', tool.parameters.required, ['action'])
    check('output.schema', tool.output.schema, {
        type: 'object',
        properties: { ok: { type: 'boolean' }, api: { type: 'string' }, data: {} },
        required: ['ok'],
    })
    check('render 回一段 JSON 文本', tool.output.render({}, { ok: true, api: '/api/x', data: 1 }),
        [{ type: 'text', text: '{"ok":true,"api":"/api/x","data":1}' }])
}

// =====================================================================
// due：三种 scope → 三个端点
// =====================================================================
console.log('\n\x1b[1m▸ due：三个 scope 命中三个不同端点，body 精确\x1b[0m')
{
    kernel.reset()
    kernel.answer('/api/riff/getRiffDueCards', () => ({ code: 0, data: { cards: [{ cardID: 'c1', state: 0 }], unreviewedCount: 1 } }))
    kernel.answer('/api/riff/getTreeRiffDueCards', () => ({ code: 0, data: { cards: [{ cardID: 'c2' }], unreviewedCount: 1 } }))
    kernel.answer('/api/riff/getNotebookRiffDueCards', () => ({ code: 0, data: { cards: [{ cardID: 'c3' }], unreviewedCount: 1 } }))

    const deck = await tool.execute({ action: 'due', scope: 'deck', deckID: 'deck-1' }, {})
    const doc = await tool.execute({ action: 'due', scope: 'doc', rootID: 'root-1' }, {})
    const notebook = await tool.execute({ action: 'due', scope: 'notebook', notebook: 'nb-1' }, {})

    check('deck → getRiffDueCards', kernel.calls[0]?.api, '/api/riff/getRiffDueCards')
    check('deck body', kernel.calls[0]?.body, { deckID: 'deck-1' })
    check('doc → getTreeRiffDueCards', kernel.calls[1]?.api, '/api/riff/getTreeRiffDueCards')
    check('doc body', kernel.calls[1]?.body, { rootID: 'root-1' })
    check('notebook → getNotebookRiffDueCards', kernel.calls[2]?.api, '/api/riff/getNotebookRiffDueCards')
    check('notebook body', kernel.calls[2]?.body, { notebook: 'nb-1' })
    check('三个端点互不相同', new Set(kernel.calls.map((c) => c.api)).size, 3)

    check('返回内核 data 原样', deck.data, { cards: [{ cardID: 'c1', state: 0 }], unreviewedCount: 1 })
    check('due 结果形状', { ok: deck.ok, api: deck.api }, { ok: true, api: '/api/riff/getRiffDueCards' })
    check('doc 结果', { ok: doc.ok, api: doc.api, data: doc.data.cards[0].cardID },
        { ok: true, api: '/api/riff/getTreeRiffDueCards', data: 'c2' })
    check('notebook 结果', { ok: notebook.ok, api: notebook.api, data: notebook.data.cards[0].cardID },
        { ok: true, api: '/api/riff/getNotebookRiffDueCards', data: 'c3' })

    // reviewedCards 只在显式传布尔值时透传
    await tool.execute({ action: 'due', scope: 'deck', deckID: 'deck-1', reviewedCards: true }, {})
    check('reviewedCards 透传', lastCall()?.body, { deckID: 'deck-1', reviewedCards: true })

    // due 是读：dryRun 不能拦住它
    const before = kernel.calls.length
    await tool.execute({ action: 'due', scope: 'deck', deckID: 'deck-1', dryRun: true }, {})
    check('due 无视 dryRun，仍然请求', kernel.calls.length - before, 1)
}

console.log('\n\x1b[1m▸ due：缺参数抛错，不猜端点\x1b[0m')
{
    const noScope = await failure(() => tool.execute({ action: 'due', deckID: 'deck-1' }, {}))
    check('缺 scope 抛错', { thrown: noScope.thrown, message: noScope.message },
        { thrown: true, message: 'siyuan_review due: scope must be one of deck/doc/notebook' })

    const badScope = await failure(() => tool.execute({ action: 'due', scope: 'all' }, {}))
    assert(badScope.thrown && badScope.message.includes('siyuan_review'), '非法 scope 抛错并含工具名')

    check('deck 缺 deckID', (await failure(() => tool.execute({ action: 'due', scope: 'deck' }, {}))).message,
        'siyuan_review due: deckID is required')
    check('doc 缺 rootID', (await failure(() => tool.execute({ action: 'due', scope: 'doc' }, {}))).message,
        'siyuan_review due: rootID is required')
    check('notebook 缺 notebook', (await failure(() => tool.execute({ action: 'due', scope: 'notebook' }, {}))).message,
        'siyuan_review due: notebook is required')
}

// =====================================================================
// grade
// =====================================================================
console.log('\n\x1b[1m▸ grade：缺省干跑不发请求，dryRun:false 才写\x1b[0m')
{
    kernel.reset()
    const dry = await tool.execute({ action: 'grade', deckID: 'deck-1', cardID: 'card-1', rating: 3 }, {})
    check('干跑返回将要发送的请求', dry, {
        ok: true,
        dryRun: true,
        api: '/api/riff/reviewRiffCard',
        body: { deckID: 'deck-1', cardID: 'card-1', rating: 3 },
    })
    check('干跑没有发请求', kernel.calls.length, 0)

    kernel.answer('/api/riff/reviewRiffCard', () => ({ code: 0, data: { state: 2, reps: 1 } }))
    const graded = await tool.execute(
        { action: 'grade', deckID: 'deck-1', cardID: 'card-1', rating: 2, reviewedCards: true, dryRun: false },
        {},
    )
    check('grade 端点', lastCall()?.api, '/api/riff/reviewRiffCard')
    check('grade body', lastCall()?.body,
        { deckID: 'deck-1', cardID: 'card-1', rating: 2, reviewedCards: true })
    check('grade 返回', { ok: graded.ok, dryRun: graded.dryRun, data: graded.data },
        { ok: true, dryRun: false, data: { state: 2, reps: 1 } })

    // 不传 reviewedCards 时 body 里就不该有这一段（内核把它和 false 当两种语义）
    kernel.reset()
    await tool.execute({ action: 'grade', deckID: 'deck-1', cardID: 'card-1', rating: 1, dryRun: false }, {})
    check('未传 reviewedCards 就不带该字段', lastCall()?.body,
        { deckID: 'deck-1', cardID: 'card-1', rating: 1 })
}

console.log('\n\x1b[1m▸ grade：rating 越界与缺 cardID 抛错\x1b[0m')
{
    kernel.reset()
    for (const rating of [0, 5, -1, 2.5, 'x', undefined]) {
        const bad = await failure(() => tool.execute({ action: 'grade', deckID: 'd', cardID: 'c', rating }, {}))
        assert(bad.thrown && bad.message.startsWith('siyuan_review grade: rating must be 1..4'),
            `rating=${String(rating)} 被拒：${bad.message ?? '没有抛错'}`)
    }
    check('越界时一个请求都没发', kernel.calls.length, 0)

    const noCard = await failure(() => tool.execute({ action: 'grade', deckID: 'deck-1', rating: 3 }, {}))
    check('缺 cardID 的消息', { thrown: noCard.thrown, message: noCard.message },
        { thrown: true, message: 'siyuan_review grade: cardID is required' })

    const noDeck = await failure(() => tool.execute({ action: 'grade', cardID: 'card-1', rating: 3 }, {}))
    assert(noDeck.thrown && noDeck.message.includes('siyuan_review grade') && noDeck.message.includes('deckID'),
        '缺 deckID 的消息含工具名与字段名')
}

// =====================================================================
// skip
// =====================================================================
console.log('\n\x1b[1m▸ skip：rating 恒为 -3，调用方给什么都一样\x1b[0m')
{
    kernel.reset()
    const dry = await tool.execute({ action: 'skip', deckID: 'deck-1', cardID: 'card-1' }, {})
    check('skip 干跑', dry, {
        ok: true,
        dryRun: true,
        api: '/api/riff/skipReviewRiffCard',
        body: { deckID: 'deck-1', cardID: 'card-1', rating: -3 },
    })
    check('skip 干跑没发请求', kernel.calls.length, 0)

    const overridden = await tool.execute(
        { action: 'skip', deckID: 'deck-1', cardID: 'card-1', rating: 4, reviewedCards: false }, {},
    )
    check('调用方传 rating 也被压成 -3', overridden.body,
        { deckID: 'deck-1', cardID: 'card-1', rating: -3, reviewedCards: false })

    await tool.execute({ action: 'skip', deckID: 'deck-1', cardID: 'card-1', rating: 1, dryRun: false }, {})
    check('skip 端点', lastCall()?.api, '/api/riff/skipReviewRiffCard')
    check('真正发出的 rating 是 -3', lastCall()?.body,
        { deckID: 'deck-1', cardID: 'card-1', rating: -3 })

    const noCard = await failure(() => tool.execute({ action: 'skip', deckID: 'deck-1' }, {}))
    check('skip 缺 cardID', noCard.message, 'siyuan_review skip: cardID is required')

    const badAction = await failure(() => tool.execute({ action: 'review' }, {}))
    assert(badAction.thrown && badAction.message.includes('siyuan_review'), '未知 action 抛错并含工具名')
}

// =====================================================================
// 内核错误
// =====================================================================
console.log('\n\x1b[1m▸ 内核 code!==0：回 ok:false，不抛、不吞\x1b[0m')
{
    kernel.reset()
    kernel.fail('/api/riff/getRiffDueCards', { code: 7, msg: 'deck not found' })
    const failed = await tool.execute({ action: 'due', scope: 'deck', deckID: 'missing' }, {})
    check('ok 为 false', failed.ok, false)
    check('错误码与消息', failed.error, { code: 7, message: 'deck not found' })
    check('失败也带回端点', failed.api, '/api/riff/getRiffDueCards')
    assert(!('data' in failed), '失败时不冒充空数据');

    kernel.reset()
    kernel.fail('/api/riff/skipReviewRiffCard', { code: 9, msg: 'card is not due' })
    const skipFail = await tool.execute({ action: 'skip', deckID: 'd', cardID: 'c', dryRun: false }, {})
    check('写端点失败同样结构化', { ok: skipFail.ok, api: skipFail.api, code: skipFail.error.code },
        { ok: false, api: '/api/riff/skipReviewRiffCard', code: 9 })
}

console.log('\n\x1b[1m▸ 鉴权：401 提示 SIYUAN_TOKEN，输出里没有 token\x1b[0m')
{
    const guarded = await startFakeKernel({ token: 'secret-xyz' })
    try {
        const anonymous = await reviewTool(createKernelClient({ base: guarded.url }))
            .execute({ action: 'due', scope: 'deck', deckID: 'd' }, {})
        check('401 归为 unauthorized', anonymous.error.code, 'unauthorized')
        assert(String(anonymous.error.message).includes('SIYUAN_TOKEN'), '提示设置 SIYUAN_TOKEN')
        assert(!JSON.stringify(anonymous).includes('secret-xyz'), '输出里不含 token')

        // 内核把 token 回显进 msg 时也不许漏出去（客户端的 redact 兜住，工具层再验一次）
        guarded.configure({ token: '' })
        guarded.fail('/api/riff/getRiffDueCards', { code: -1, msg: 'bad token secret-xyz' })
        const echoed = await reviewTool(createKernelClient({ base: guarded.url, token: 'secret-xyz' }))
            .execute({ action: 'due', scope: 'deck', deckID: 'd' }, {})
        check('内核报错码透出', echoed.error.code, -1)
        assert(!JSON.stringify(echoed).includes('secret-xyz'), '内核回显 token 时输出里也没有 token')
        assert(String(echoed.error.message).includes('<redacted>'), '抹掉的位置可辨认')

        // 带对 token 时工具照常工作
        guarded.reset()
        guarded.answer('/api/riff/getRiffDueCards', () => ({ code: 0, data: { cards: [], unreviewedCount: 0 } }))
        const ok = await reviewTool(createKernelClient({ base: guarded.url, token: 'secret-xyz' }))
            .execute({ action: 'due', scope: 'deck', deckID: 'd' }, {})
        check('带对 token 就成功', { ok: ok.ok, auth: guarded.calls.at(-1)?.auth },
            { ok: true, auth: 'Token secret-xyz' })
    } finally {
        await guarded.close()
    }
}

// =====================================================================
// 取消
// =====================================================================
console.log('\n\x1b[1m▸ 取消：exec.signal 让错误冒泡，不被记成内核故障\x1b[0m')
{
    kernel.reset()
    kernel.configure({ delayMs: 200 })
    const controller = new AbortController()
    const pending = tool.execute({ action: 'due', scope: 'deck', deckID: 'd' }, { signal: controller.signal })
    setTimeout(() => controller.abort(new Error('user cancelled')), 20)
    let aborted = null
    try {
        const value = await pending
        check('取消不该拿到结果', value, null)
    } catch (error) {
        aborted = error
    }
    assert(Boolean(aborted), '取消时抛出而不是返回')
    assert(aborted && typeof aborted === 'object' && !('ok' in aborted),
        `取消没有被转成 { ok:false }（实际：${JSON.stringify(aborted?.message ?? aborted)}）`)

    // 已经取消的 signal：请求根本不发出去
    kernel.reset()
    kernel.configure({ delayMs: 0 })
    const dead = new AbortController()
    dead.abort(new Error('already cancelled'))
    const early = await failure(() => tool.execute({ action: 'due', scope: 'deck', deckID: 'd' }, { signal: dead.signal }))
    assert(early.thrown, '预取消的 signal 直接抛错')
}

await kernel.close()

summary('思源复习工具 siyuan_review')
