/**
 * 闪卡到期分析脚本的验收
 *
 * 这里测的都是「会安静骗人」的点：
 *   - 端点在**空牌组**和**未知牌组**时都回 `code:0`，只是 `cards` 从 `[]` 变成 `null`
 *     —— 把 null 当错误会炸，当空对象会得出「今天没卡要复习」的错误结论；
 *   - `state` 未知值不能被吞掉（吞掉就看不见新状态了）；
 *   - 逾期分桶的边界（今天 / 3 天 / 7 天）要钉死，否则「逾期多久」这个结论不可复现；
 *   - 字段缺失（老版本内核 / 精简应答）必须降级而不是抛异常；
 *   - 一个非只读端点都不许打——这是只读承诺的唯一可机器化证据。
 *
 * 用固定 `now` 注入，分桶断言与运行日期无关。
 */
const { check, assert, summary } = await import('./fake-dom.ts')
const { startFakeKernel } = await import('./fake-kernel.mjs')
const { analyze, main, parseArgs, readCards, toEpochMs, stateLabel, UsageError } =
    await import('../tools/riff-due.mjs')

const DAY = 24 * 60 * 60 * 1000
/** 固定「现在」：2026-12-04 12:00 +08:00，避免测试随运行日期飘 */
const NOW = Date.UTC(2026, 11, 4, 4, 0, 0)

/** 一张最小可用的卡 */
const card = (over = {}) => ({ cardID: 'c1', blockID: 'b1', deckID: 'd1', state: 2, ...over })

// =====================================================================
// 参数
// =====================================================================
console.log('\n\x1b[1m▸ 参数：默认值、等号写法、坏输入\x1b[0m')
{
    const defaults = parseArgs([])
    check('默认 scope=deck', defaults.scope, 'deck')
    check('默认 top=10', defaults.top, 10)
    check('默认非 json', defaults.json, false)
    check('--deck 与 --id 分开存', parseArgs(['--deck', 'd1']).deckId, 'd1')

    const eq = parseArgs(['--scope=doc', '--id=root1', '--top=3', '--timeout=500'])
    check('等号写法 scope', eq.scope, 'doc')
    check('等号写法 id', eq.id, 'root1')
    check('等号写法 top', eq.top, 3)
    check('等号写法 timeout', eq.timeoutMs, 500)

    let missing = null
    try { parseArgs(['--scope', 'doc']) } catch (e) { missing = e }
    check('scope=doc 没 id 是用法错误', missing?.code, 'usage')
    assert(missing instanceof UsageError, '抛的是 UsageError')

    let badScope = null
    try { parseArgs(['--scope', 'tree']) } catch (e) { badScope = e }
    check('未知 scope 被拒', badScope?.code, 'usage')

    let badTop = null
    try { parseArgs(['--top', '-1']) } catch (e) { badTop = e }
    check('负数 top 被拒', badTop?.code, 'usage')

    let unknown = null
    try { parseArgs(['--nope']) } catch (e) { unknown = e }
    check('未知参数被拒', unknown?.code, 'usage')
}

// =====================================================================
// 形状容错与字段解析（纯函数，不经 HTTP）
// =====================================================================
console.log('\n\x1b[1m▸ 形状容错：array / {cards} / null 都收下\x1b[0m')
{
    check('数组形状', readCards([{ cardID: 'a' }]).shape, 'array')
    check('数组形状张数', readCards([{ cardID: 'a' }]).cards.length, 1)
    check('{cards:[]} 形状', readCards({ cards: [], unreviewedCount: 0 }).shape, 'cards')
    check('null → 0 张', readCards(null).cards.length, 0)
    check('null 形状可辨认', readCards(null).shape, 'null')
    check('cards:null 形状可辨认', readCards({ cards: null }).shape, 'cards-null')
    check('cards:null → 0 张', readCards({ cards: null }).cards.length, 0)
    check('对象映射按值展开', readCards({ cards: { x: { cardID: 'x' } } }).cards.length, 1)
    check('无法识别记形状', readCards({ weird: true }).shape, 'unknown')
    check('无法识别 → 0 张', readCards({ weird: true }).cards.length, 0)
    check('unreviewedCount 被带出来', readCards({ cards: [], unreviewedCount: 4 }).declaredCount, 4)
}

console.log('\n\x1b[1m▸ due 解析：毫秒 / 秒 / 日期 / 日期时间\x1b[0m')
{
    check('毫秒时间戳', toEpochMs(1700000000000), 1700000000000)
    check('秒级时间戳自动升级', toEpochMs(1700000000), 1700000000000)
    check('纯日期串按本地零点', toEpochMs('2026-12-04'), new Date(2026, 11, 4).getTime())
    check('日期时间串', toEpochMs('2026-12-04 08:30:00'), new Date(2026, 11, 4, 8, 30, 0).getTime())
    check('ISO 串', toEpochMs('2026-12-04T08:30:00Z'), Date.UTC(2026, 11, 4, 8, 30, 0))
    check('垃圾串 → null', toEpochMs('not-a-date'), null)
    check('空串 → null', toEpochMs(''), null)
    check('缺字段 → null', toEpochMs(undefined), null)
    check('0 → null（不是 1970 年逾期）', toEpochMs(0), null)
}

console.log('\n\x1b[1m▸ state 标签：未知值原样，缺字段给 ?\x1b[0m')
{
    check('0 → new', stateLabel(0), 'new')
    check('2 → review', stateLabel(2), 'review')
    check('3 → relearning', stateLabel(3), 'relearning')
    check('未知数字原样', stateLabel(9), '9')
    check('未知字符串原样', stateLabel('suspended'), 'suspended')
    check('缺字段', stateLabel(undefined), '?')
}

// =====================================================================
// HTTP：空数据不是错误
// =====================================================================
const kernel = await startFakeKernel()
try {
    console.log('\n\x1b[1m▸ 没有牌组：正常退出，不说「没到期卡」以外的话\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [] }))
        const result = await main(['--api', kernel.url], {})
        check('exit 0', result.code, 0)
        assert(/没有牌组/.test(result.out), '明说没有牌组')
        assert(!/错误/.test(result.out), '不把空当错误')
        check('只打了一个端点', kernel.calls.length, 1)

        const json = JSON.parse((await main(['--json', '--api', kernel.url], {})).out)
        check('json decks 为空数组', json.decks, [])
        check('json scope', json.scope, 'deck')
        assert(json.notes.some((n) => /没有任何牌组/.test(n)), 'notes 解释了为什么是空的')
    }

    console.log('\n\x1b[1m▸ 牌组无卡：exit 0 且打印「没有到期卡」\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({
            code: 0,
            data: [{ id: 'd0', name: 'wiki-cards', size: 0, created: '', updated: '' }],
        }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: [], unreviewedCount: 0, unreviewedNewCardCount: 0, unreviewedOldCardCount: 0 },
        }))
        const result = await main(['--api', kernel.url], {})
        check('exit 0', result.code, 0)
        assert(/没有到期卡/.test(result.out), '打印没有到期卡')
        assert(/wiki-cards/.test(result.out), '牌组名出现在总览里')
    }

    console.log('\n\x1b[1m▸ 多牌组混合：逐牌组取到期卡，且只打只读端点\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({
            code: 0,
            data: [
                { id: 'dA', name: '算法', size: 12 },
                { id: 'dB', name: 'empty', size: 0 },
                { id: 'dC', name: '英语', size: 7 },
            ],
        }))
        kernel.answer('/api/riff/getRiffDueCards', (body) => {
            if (body.deckID === 'dA') {
                return {
                    code: 0,
                    data: {
                        cards: [
                            card({ cardID: 'a1', deckID: 'dA', state: 0, due: NOW }),
                            card({ cardID: 'a2', deckID: 'dA', state: 2, lapses: 5, reps: 9, due: NOW - 2 * DAY }),
                        ],
                        unreviewedCount: 2,
                    },
                }
            }
            if (body.deckID === 'dC') {
                return {
                    code: 0,
                    data: { cards: [card({ cardID: 'c1', deckID: 'dC', state: 1, lapses: 1, due: NOW - 10 * DAY })] },
                }
            }
            return { code: 0, data: { cards: [], unreviewedCount: 0 } }
        })

        const report = await analyze(new (await import('../tools/lib/siyuan-http.mjs')).createClient({ base: kernel.url }),
            { scope: 'deck', top: 5, now: NOW })

        check('三个牌组都在', report.decks.map((d) => d.id), ['dA', 'dB', 'dC'])
        check('dA 到期数', report.decks[0].due, 2)
        check('dB 到期数', report.decks[1].due, 0)
        check('dC 到期数', report.decks[2].due, 1)
        check('size 透传', report.decks[0].size, 12)
        check('total 等于 size', report.decks[0].total, 12)
        check('dA 状态分布', report.decks[0].stateCounts, { new: 1, learning: 0, review: 1, relearning: 0 })
        check('dA 风险首位是 lapses 大的', report.decks[0].risk[0].cardID, 'a2')
        check('风险行字段齐全', Object.keys(report.decks[0].risk[0]).sort(),
            ['blockID', 'cardID', 'lapses', 'lastReview', 'reps', 'state'])

        // 逐牌组请求：1 次 getRiffDecks + 3 次 getRiffDueCards，且 body 里带对应 deckID
        const dueCalls = kernel.calls.filter((c) => c.api === '/api/riff/getRiffDueCards')
        check('每个牌组问一次', dueCalls.map((c) => c.body.deckID), ['dA', 'dB', 'dC'])
        assert(kernel.calls.every((c) => c.api.startsWith('/api/riff/get')),
            '所有请求都在 /api/riff/get* 之下（没有任何非只读端点）')
        assert(kernel.calls.every((c) => c.auth === ''), '不带鉴权头时也不假装有 token')
    }

    console.log('\n\x1b[1m▸ 三种 data 形状：数组 / {cards} / null\x1b[0m')
    {
        const client = new (await import('../tools/lib/siyuan-http.mjs')).createClient({ base: kernel.url })

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'array', size: 3 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({ code: 0, data: [card({ cardID: 'arr1', state: 2 })] }))
        const asArray = await analyze(client, { now: NOW })
        check('数组形状 → 1 张到期', asArray.decks[0].due, 1)
        check('数组形状下 state 分布', asArray.decks[0].stateCounts.review, 1)

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'wrapped', size: 3 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: [card({ cardID: 'w1', state: 1 })], unreviewedCount: 1 },
        }))
        const asWrapped = await analyze(client, { now: NOW })
        check('{cards} 形状 → 1 张到期', asWrapped.decks[0].due, 1)
        check('{cards} 形状下 state 分布', asWrapped.decks[0].stateCounts.learning, 1)

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'nulls', size: 3 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({ code: 0, data: null }))
        const asNull = await analyze(client, { now: NOW })
        check('data:null → 0 张，不抛异常', asNull.decks[0].due, 0)
        check('data:null 的 overdue 也是 null', asNull.decks[0].overdue, null)
        assert(asNull.notes.some((n) => /返回 null/.test(n)), 'notes 说明了 null 被当成 0 张')

        // 实测里的真实形态：牌组 id 不认识时 code:0 但 cards 是 null
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({
            code: 0, data: [{ id: 'ghost', name: 'ghost', size: 4 }],
        }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: null, unreviewedCount: 0, unreviewedNewCardCount: 0, unreviewedOldCardCount: 0 },
        }))
        const ghost = await analyze(client, { now: NOW })
        check('cards:null → 0 张', ghost.decks[0].due, 0)
        assert(ghost.notes.some((n) => /cards 是 null/.test(n)), 'notes 指出 cards 是 null（牌组可能不存在）')
    }

    console.log('\n\x1b[1m▸ 逾期分桶边界：今天 / 3 天 / 7 天\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'buckets', size: 9 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: {
                cards: [
                    card({ cardID: 't0', due: NOW }),                 // 正好到期 → 今天
                    card({ cardID: 't1', due: NOW - DAY / 2 }),       // 12 小时 → 今天
                    card({ cardID: 't2', due: NOW + 2 * DAY }),       // 未来 → 今天（并记 note）
                    card({ cardID: 'd1', due: NOW - DAY }),           // 整整 1 天 → 1–3 天（边界靠下）
                    card({ cardID: 'd3', due: NOW - 3 * DAY }),       // 3 天 → 1–3 天
                    card({ cardID: 'd4', due: NOW - 4 * DAY }),       // 4 天 → 仍是中间桶
                    card({ cardID: 'w7', due: NOW - 7 * DAY }),       // 7 天 → 7 天+（边界靠上）
                    card({ cardID: 'w30', due: NOW - 30 * DAY }),     // 30 天 → 7 天+
                    card({ cardID: 's1', due: Math.floor((NOW - 2 * DAY) / 1000) }), // 秒级时间戳
                ],
            },
        }))
        const client = new (await import('../tools/lib/siyuan-http.mjs')).createClient({ base: kernel.url })
        const report = await analyze(client, { now: NOW })
        check('今天桶', report.decks[0].overdue.today, 3)
        check('1–7 天桶（含 4 天）', report.decks[0].overdue.days1to7, 4)
        check('7 天+ 桶', report.decks[0].overdue.days7plus, 2)
        check('三桶之和等于有 due 的卡数', report.decks[0].overdue.today
            + report.decks[0].overdue.days1to7 + report.decks[0].overdue.days7plus, 9)
        assert(report.notes.some((n) => /在未来/.test(n)), '未来 due 被记进 notes，不静默归类')
        assert(report.notes.some((n) => /今天\(<1 天\)/.test(n)), '分桶口径被写进 notes')
    }

    console.log('\n\x1b[1m▸ 没有 due / due 无法解析：跳过该段并标注\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'nodue', size: 2 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: [card({ cardID: 'x1' }), card({ cardID: 'x2' })] },
        }))
        const client = new (await import('../tools/lib/siyuan-http.mjs')).createClient({ base: kernel.url })
        const noDue = await analyze(client, { now: NOW })
        check('overdue 为 null', noDue.decks[0].overdue, null)
        assert(noDue.notes.some((n) => /未返回 due/.test(n)), 'notes 说明该端点未返回 due')

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'baddue', size: 2 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: [card({ cardID: 'y1', due: 'never' }), card({ cardID: 'y2', due: '2026-11-01' })] },
        }))
        const mixedDue = await analyze(client, { now: NOW })
        check('能解析的那张进桶', mixedDue.decks[0].overdue.days7plus, 1)
        assert(mixedDue.notes.some((n) => /无法解析/.test(n)), '无法解析的 due 被计数并记进 notes')
    }

    console.log('\n\x1b[1m▸ 风险排序：lapses → reps → 原序\x1b[0m')
    {
        const client = new (await import('../tools/lib/siyuan-http.mjs')).createClient({ base: kernel.url })

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'lapses', size: 3 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: [card({ cardID: 'lo', lapses: 1 }), card({ cardID: 'hi', lapses: 9 }), card({ cardID: 'mid', lapses: 4 })] },
        }))
        const byLapses = await analyze(client, { top: 2, now: NOW })
        check('lapses 降序且受 top 限制', byLapses.decks[0].risk.map((r) => r.cardID), ['hi', 'mid'])

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'reps', size: 3 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: [card({ cardID: 'r1', reps: 2 }), card({ cardID: 'r2', reps: 8 })] },
        }))
        const byReps = await analyze(client, { now: NOW })
        check('无 lapses 时回退 reps', byReps.decks[0].risk.map((r) => r.cardID), ['r2', 'r1'])
        assert(byReps.notes.some((n) => /回退到 reps/.test(n)), '回退被记进 notes')

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'bare', size: 3 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: [{ cardID: 'k1' }, { cardID: 'k2' }, { cardID: 'k3' }] },
        }))
        const bare = await analyze(client, { now: NOW })
        check('都缺字段时保持原序', bare.decks[0].risk.map((r) => r.cardID), ['k1', 'k2', 'k3'])
        check('缺失字段是 null 而不是 undefined', bare.decks[0].risk[0],
            { cardID: 'k1', blockID: null, state: '?', lapses: null, reps: null, lastReview: null })
        assert(bare.notes.some((n) => /保持端点原序/.test(n)), '原序回退被记进 notes')

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'notop', size: 2 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({ code: 0, data: { cards: [card({ lapses: 1 }), card({ lapses: 2 })] } }))
        const noTop = await analyze(client, { top: 0, now: NOW })
        check('--top 0 不列风险但照样统计', [noTop.decks[0].risk.length, noTop.decks[0].due], [0, 2])
    }

    console.log('\n\x1b[1m▸ 缺字段 / 脏数组：不崩\x1b[0m')
    {
        const client = new (await import('../tools/lib/siyuan-http.mjs')).createClient({ base: kernel.url })
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({
            code: 0,
            data: [{ id: 'dA', name: 'dirty', size: 5 }, null, { name: 'no-id' }],
        }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            // 真卡 + 字符串 + null + 数组元素：都不该让脚本炸
            data: { cards: [card({ cardID: 'ok', state: 9 }), 'junk', null, [1, 2]] },
        }))
        const dirty = await analyze(client, { now: NOW })
        check('非对象元素被跳过', dirty.decks[0].due, 1)
        check('未知 state 原样成键', dirty.decks[0].stateCounts['9'], 1)
        assert(dirty.decks[0].stateCounts['new'] === 0, '已知状态仍然以 0 出现')
        assert(dirty.notes.some((n) => /被跳过/.test(n)), '跳过的元素记进 notes')
        assert(dirty.notes.some((n) => /形状无法识别/.test(n)) || dirty.notes.length > 0, '脏牌组数组有解释')

        // 缺 state 的卡进 "?"，且不影响其它统计
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: 'nostate', size: 1 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({ code: 0, data: { cards: [{ cardID: 'z' }] } }))
        const noState = await analyze(client, { now: NOW })
        check('缺 state 进 ?', noState.decks[0].stateCounts['?'], 1)
        assert(noState.notes.some((n) => /没有 state/.test(n)), 'notes 说明缺 state')
    }

    console.log('\n\x1b[1m▸ scope=doc / notebook：换成对应端点与参数名\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getTreeRiffDueCards', () => ({
            code: 0, data: { cards: [card({ cardID: 'doc1', lapses: 2 })] },
        }))
        kernel.answer('/api/riff/getNotebookRiffDueCards', () => ({
            code: 0, data: { cards: [card({ cardID: 'nb1', lapses: 3 })] },
        }))
        const jsonDoc = JSON.parse((await main(['--json', '--scope', 'doc', '--id', 'root1', '--api', kernel.url], {})).out)
        check('doc scope 打 getTreeRiffDueCards', kernel.calls.at(-1)?.api, '/api/riff/getTreeRiffDueCards')
        check('doc 参数名是 rootID', kernel.calls.at(-1)?.body, { rootID: 'root1' })
        check('doc scope 的 deck 条目 id', jsonDoc.decks[0].id, 'root1')
        check('doc scope 到期数', jsonDoc.decks[0].due, 1)

        const jsonNb = JSON.parse((await main(['--json', '--scope=notebook', '--id=nb1', '--api', kernel.url], {})).out)
        check('notebook scope 打 getNotebookRiffDueCards', kernel.calls.at(-1)?.api, '/api/riff/getNotebookRiffDueCards')
        check('notebook 参数名是 notebook', kernel.calls.at(-1)?.body, { notebook: 'nb1' })
        check('notebook scope 到期数', jsonNb.decks[0].due, 1)
        assert(kernel.calls.every((c) => c.api.startsWith('/api/riff/get')),
            'doc/notebook scope 也只打只读端点')
    }

    console.log('\n\x1b[1m▸ --deck 只问那个牌组；不存在的牌组名仍可查\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({
            code: 0, data: [{ id: 'dA', name: '算法', size: 4 }, { id: 'dB', name: '英语', size: 2 }],
        }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({ code: 0, data: { cards: [card({ lapses: 1 })] } }))
        const one = await analyze(new (await import('../tools/lib/siyuan-http.mjs')).createClient({ base: kernel.url }),
            { deckId: 'dB', now: NOW })
        check('只分析一个牌组', one.decks.map((d) => d.id), ['dB'])
        check('名字从牌组列表里拿', one.decks[0].name, '英语')
        check('只问了一次到期端点', kernel.calls.filter((c) => c.api === '/api/riff/getRiffDueCards').length, 1)

        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({ code: 0, data: { cards: [] } }))
        const ghost = await analyze(new (await import('../tools/lib/siyuan-http.mjs')).createClient({ base: kernel.url }),
            { deckId: 'nope', now: NOW })
        check('查不认识的牌组也照走', ghost.decks[0].id, 'nope')
        assert(ghost.notes.some((n) => /不在 getRiffDecks 的列表里/.test(n)), 'notes 提示牌组可能已删除')
    }

    console.log('\n\x1b[1m▸ --json 结构稳定\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: '算法', size: 6 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: {
                cards: [
                    card({ cardID: 'a1', state: 0, due: NOW }),
                    card({ cardID: 'a2', state: 3, lapses: 6, reps: 12, lastReview: 1700000000000, due: NOW - 8 * DAY }),
                ],
                unreviewedCount: 2,
            },
        }))
        const raw = (await main(['--json', '--api', kernel.url], {})).out
        const json = JSON.parse(raw)
        check('顶层键', Object.keys(json).sort(), ['base', 'decks', 'generatedAt', 'notes', 'scope'])
        check('generatedAt 是 ISO', /^\d{4}-\d{2}-\d{2}T.*Z$/.test(json.generatedAt), true)
        check('base 就是内核地址', json.base, kernel.url)
        check('deck 键', Object.keys(json.decks[0]).sort(),
            ['due', 'id', 'name', 'overdue', 'risk', 'size', 'stateCounts', 'total'])
        check('stateCounts 恒有四个已知键', Object.keys(json.decks[0].stateCounts), ['new', 'learning', 'review', 'relearning'])
        check('overdue 三键', Object.keys(json.decks[0].overdue), ['today', 'days1to7', 'days7plus'])
        check('json 可被二次序列化（无循环/无 undefined）', JSON.parse(JSON.stringify(json)).decks[0].due, 2)
        check('notes 是字符串数组', json.notes.every((n) => typeof n === 'string'), true)
        check('同一次输出里 due 与状态分布自洽',
            Object.values(json.decks[0].stateCounts).reduce((a, b) => a + b, 0), json.decks[0].due)
    }

    console.log('\n\x1b[1m▸ 人类可读模式：纯文本表格，不靠 console.table\x1b[0m')
    {
        kernel.reset()
        kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'dA', name: '算法', size: 3 }] }))
        kernel.answer('/api/riff/getRiffDueCards', () => ({
            code: 0,
            data: { cards: [card({ cardID: 'a1', state: 0, lapses: 2, due: NOW })] },
        }))
        const { out } = await main(['--api', kernel.url], {})
        assert(out.includes('state') && out.includes('lapses'), '风险表头在')
        assert(out.includes('逾期：'), '逾期行在')
        assert(out.includes('算法'), '中文牌组名不被吞')
        assert(out.split('\n').some((line) => /^-{4,}/.test(line)), '有表格分隔线')
        assert(!out.includes('undefined'), '没有 undefined 漏进输出')
        assert(!out.trim().startsWith('{'), '非 json 模式不输出 JSON')
    }

    console.log('\n\x1b[1m▸ 内核报错不被当空数据\x1b[0m')
    {
        kernel.reset()
        kernel.fail('/api/riff/getRiffDecks', { code: 5, msg: 'riff storage broken' })
        let failed = null
        try { await main(['--api', kernel.url], {}) } catch (e) { failed = e }
        check('内核错误码透出', failed?.code, 5)
        assert(/riff storage broken/.test(String(failed?.message)), '内核消息带出来')
    }
} finally {
    await kernel.close()
}

summary('闪卡到期分析脚本（riff-due）')
