/**
 * 牌组与卡片工具（`siyuan_deck` / `siyuan_cards`）的验收测试 —— lane 1。
 *
 * 断言只打假内核：这一层的每条检查都是「发了哪个端点、body 是什么」，
 * 换成真实库会写脏用户的牌组与复习计划。测的都是会静默骗人的点：
 * 干跑其实发了请求、body 少一个键、缺参被补成空串、内核报错被当成空数据、
 * 取消被记成网络故障、token 漏进输出。
 *
 * 运行：node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/tests/test-review-deck-cards.mjs
 */
import { readFileSync } from 'node:fs'
import { check, assert, summary } from './fake-dom.ts'
import { startFakeKernel } from './fake-kernel.mjs'
import { createKernelClient } from '../../dsh-bundle/siyuan-api.js'
import { deckTool } from '../../dsh-bundle/review/deck.js'
import { cardsTool } from '../../dsh-bundle/review/cards.js'

/**
 * 键序无关的严格序列化：契约要求的是「内容完全相等」，
 * 属性书写顺序不是契约的一部分，用它比较不会因为键序变了就红。
 */
function canon(value) {
    if (Array.isArray(value)) return value.map(canon)
    if (value && typeof value === 'object') {
        return Object.keys(value).sort().reduce((acc, key) => {
            acc[key] = canon(value[key])
            return acc
        }, {})
    }
    return value
}

const same = (value) => JSON.stringify(canon(value))

/** 断言「最近一次调用」的端点与 body，不关心它是第几次 */
function checkCall(label, api, body) {
    const call = kernel.calls.at(-1) ?? {}
    check(label, { api: call.api ?? null, body: call.body === undefined ? null : same(call.body) },
        { api, body: same(body) })
}

/** 断言 execute 抛出指定消息：缺参的错误消息本身就是给模型看的契约 */
async function throwsWith(label, run, message) {
    let caught = null
    try { await run() } catch (error) { caught = error }
    check(label, caught?.message ?? null, message)
}

const kernel = await startFakeKernel()
const client = createKernelClient({ base: kernel.url, timeoutMs: 5000 })
const deck = deckTool(client)
const cards = cardsTool(client)

// =====================================================================
// 工具定义形态
// =====================================================================
console.log('\n\x1b[1m▸ 工具定义：普通对象，不 import @deepseek-ai/*\x1b[0m')
{
    const deckSource = readFileSync(new URL('../../dsh-bundle/review/deck.js', import.meta.url), 'utf8')
    const cardsSource = readFileSync(new URL('../../dsh-bundle/review/cards.js', import.meta.url), 'utf8')
    assert(!deckSource.includes('@deepseek-ai') && !cardsSource.includes('@deepseek-ai'),
        'bundle 模块不 import @deepseek-ai/*');

    check('deck 工具名', deck.name, 'siyuan_deck')
    check('cards 工具名', cards.name, 'siyuan_cards')
    check('deck 参数顶层形状', {
        required: deck.parameters.required,
        additionalProperties: deck.parameters.additionalProperties,
        actionEnum: deck.parameters.properties.action.enum,
        tools: Object.keys(deck.parameters.properties),
    }, {
        required: ['action'],
        additionalProperties: false,
        actionEnum: ['list', 'create', 'rename', 'delete'],
        tools: ['action', 'name', 'deckID', 'dryRun'],
    })
    check('cards 参数顶层形状', {
        required: cards.parameters.required,
        additionalProperties: cards.parameters.additionalProperties,
        actionEnum: cards.parameters.properties.action.enum,
        tools: Object.keys(cards.parameters.properties),
    }, {
        required: ['action'],
        additionalProperties: false,
        actionEnum: ['add', 'remove', 'reset', 'set_due', 'by_blocks', 'list'],
        tools: ['action', 'deckID', 'blockIDs', 'type', 'id', 'scope', 'page', 'cardDues', 'dryRun'],
    })
    check('blockIDs 是字符串数组', {
        type: cards.parameters.properties.blockIDs.type,
        items: cards.parameters.properties.blockIDs.items,
    }, { type: 'array', items: { type: 'string' } })
    check('两个工具的 dryRun 都默认 true', [
        deck.parameters.properties.dryRun.default,
        cards.parameters.properties.dryRun.default,
    ], [true, true])
    check('output 只强制 ok', [deck.output.schema.required, cards.output.schema.required], [['ok'], ['ok']])
    check('render 把结果序列化成单段文本', deck.output.render({}, { ok: true, api: '/api/x', data: [1] }),
        [{ type: 'text', text: '{"ok":true,"api":"/api/x","data":[1]}' }])

    // 描述与参数说明会进模型提示词：混进中文等于给模型两种语言
    const prompts = [deck.description, ...Object.values(deck.parameters.properties).map((p) => p.description),
        cards.description, ...Object.values(cards.parameters.properties).map((p) => p.description)].join(' ')
    assert(!/[\u4e00-\u9fff]/.test(prompts), '描述与参数说明都是英语');
}

// =====================================================================
// siyuan_deck：读
// =====================================================================
console.log('\n\x1b[1m▸ siyuan_deck list：打 getRiffDecks，data 原样透传\x1b[0m')
{
    kernel.reset()
    kernel.answer('/api/riff/getRiffDecks', () => ({ code: 0, data: [{ id: 'd1', name: 'wiki-cards', size: 5 }] }))
    const result = await deck.execute({ action: 'list' })
    checkCall('list → getRiffDecks，body 是空对象', '/api/riff/getRiffDecks', {})
    check('list 返回内核 data', result,
        { ok: true, api: '/api/riff/getRiffDecks', data: [{ id: 'd1', name: 'wiki-cards', size: 5 }] })

    kernel.reset()
    await deck.execute({ action: 'list', dryRun: true })
    check('读动作忽略 dryRun：照样发请求', kernel.calls.length, 1)
}

// =====================================================================
// siyuan_deck：写
// =====================================================================
console.log('\n\x1b[1m▸ siyuan_deck 写动作：缺省干跑，一个请求都不发\x1b[0m')
{
    kernel.reset()
    const cases = [
        ['create', { action: 'create', name: 'study' }, '/api/riff/createRiffDeck', { name: 'study' }],
        ['rename', { action: 'rename', name: 'study-2', deckID: 'd1' }, '/api/riff/renameRiffDeck',
            { name: 'study-2', deckID: 'd1' }],
        ['delete', { action: 'delete', deckID: 'd1' }, '/api/riff/removeRiffDeck', { deckID: 'd1' }],
    ]
    for (const [label, args, api, body] of cases) {
        const result = await deck.execute(args)
        check(`${label} 干跑返回待发送的 {api, body}`, result, { ok: true, dryRun: true, api, body })
    }
    check('三个写动作都没发请求', kernel.calls.length, 0)
}

console.log('\n\x1b[1m▸ siyuan_deck 写动作：dryRun:false 才真的发\x1b[0m')
{
    kernel.reset()
    kernel.answer('/api/riff/createRiffDeck', () => ({ code: 0, data: { id: 'd9', name: 'study' } }))
    kernel.answer('/api/riff/renameRiffDeck', () => ({ code: 0, data: null }))
    kernel.answer('/api/riff/removeRiffDeck', () => ({ code: 0, data: null }))

    const created = await deck.execute({ action: 'create', name: 'study', dryRun: false })
    checkCall('create → createRiffDeck {name}', '/api/riff/createRiffDeck', { name: 'study' })
    check('create 返回内核 data', created, { ok: true, api: '/api/riff/createRiffDeck', data: { id: 'd9', name: 'study' } })

    await deck.execute({ action: 'rename', name: 'study-2', deckID: 'd1', dryRun: false })
    checkCall('rename → renameRiffDeck {name, deckID}', '/api/riff/renameRiffDeck', { name: 'study-2', deckID: 'd1' })

    await deck.execute({ action: 'delete', deckID: 'd1', dryRun: false })
    checkCall('delete → removeRiffDeck {deckID}', '/api/riff/removeRiffDeck', { deckID: 'd1' })

    check('三个写动作各发一次', kernel.calls.length, 3)
}

console.log('\n\x1b[1m▸ siyuan_deck 缺参：抛错，消息带工具名与字段名\x1b[0m')
{
    kernel.reset()
    await throwsWith('create 缺 name', () => deck.execute({ action: 'create' }),
        'siyuan_deck create: name is required')
    await throwsWith('rename 缺 name', () => deck.execute({ action: 'rename', deckID: 'd1' }),
        'siyuan_deck rename: name is required')
    await throwsWith('rename 缺 deckID', () => deck.execute({ action: 'rename', name: 'x' }),
        'siyuan_deck rename: deckID is required')
    await throwsWith('delete 缺 deckID', () => deck.execute({ action: 'delete' }),
        'siyuan_deck delete: deckID is required')
    await throwsWith('空白 name 不算给了', () => deck.execute({ action: 'create', name: '   ' }),
        'siyuan_deck create: name is required')
    await throwsWith('未知 action 指名道姓', () => deck.execute({ action: 'purge' }),
        'siyuan_deck: unknown action "purge"')
    check('校验失败不发请求', kernel.calls.length, 0)
}

// =====================================================================
// siyuan_cards：写
// =====================================================================
console.log('\n\x1b[1m▸ siyuan_cards 写动作：body 与契约表逐字相等（干跑）\x1b[0m')
{
    kernel.reset()
    const cases = [
        ['add', { action: 'add', deckID: 'd1', blockIDs: ['b1', 'b2'] }, '/api/riff/addRiffCards',
            { deckID: 'd1', blockIDs: ['b1', 'b2'] }],
        ['remove', { action: 'remove', deckID: 'd1', blockIDs: ['b1'] }, '/api/riff/removeRiffCards',
            { deckID: 'd1', blockIDs: ['b1'] }],
        ['reset', { action: 'reset', type: 'deck', id: 'd1', deckID: 'd1', blockIDs: ['b1'] },
            '/api/riff/resetRiffCards', { type: 'deck', id: 'd1', deckID: 'd1', blockIDs: ['b1'] }],
        ['reset 不带 deckID', { action: 'reset', type: 'tree', id: 'root1', blockIDs: ['b1'] },
            '/api/riff/resetRiffCards', { type: 'tree', id: 'root1', deckID: '', blockIDs: ['b1'] }],
        ['set_due', { action: 'set_due', cardDues: [{ id: 'b1', due: '20261204080000' }] },
            '/api/riff/batchSetRiffCardsDueTime', { cardDues: [{ id: 'b1', due: '20261204080000' }] }],
    ]
    for (const [label, args, api, body] of cases) {
        const result = await cards.execute(args)
        check(`${label} 干跑返回待发送的 {api, body}`, result, { ok: true, dryRun: true, api, body })
    }
    check('五个写动作都没发请求', kernel.calls.length, 0)
}

console.log('\n\x1b[1m▸ siyuan_cards 写动作：dryRun:false 打到正确端点\x1b[0m')
{
    kernel.reset()
    kernel.answer('/api/riff/addRiffCards', () => ({ code: 0, data: null }))

    const added = await cards.execute({ action: 'add', deckID: 'd1', blockIDs: ['b1'], dryRun: false })
    checkCall('add → addRiffCards {deckID, blockIDs}', '/api/riff/addRiffCards', { deckID: 'd1', blockIDs: ['b1'] })
    check('add 返回内核 data', added, { ok: true, api: '/api/riff/addRiffCards', data: null })

    await cards.execute({ action: 'remove', deckID: 'd1', blockIDs: ['b1'], dryRun: false })
    checkCall('remove → removeRiffCards {deckID, blockIDs}', '/api/riff/removeRiffCards',
        { deckID: 'd1', blockIDs: ['b1'] })

    await cards.execute({ action: 'reset', type: 'deck', id: 'd1', deckID: 'd1', blockIDs: ['b1'], dryRun: false })
    checkCall('reset → resetRiffCards {type, id, deckID, blockIDs}', '/api/riff/resetRiffCards',
        { type: 'deck', id: 'd1', deckID: 'd1', blockIDs: ['b1'] })

    await cards.execute({ action: 'set_due', cardDues: [{ id: 'b1', due: '20261204080000' }], dryRun: false })
    checkCall('set_due → batchSetRiffCardsDueTime {cardDues}', '/api/riff/batchSetRiffCardsDueTime',
        { cardDues: [{ id: 'b1', due: '20261204080000' }] })

    check('四个写动作各发一次', kernel.calls.length, 4)
}

// =====================================================================
// siyuan_cards：读
// =====================================================================
console.log('\n\x1b[1m▸ siyuan_cards by_blocks：忽略 dryRun，data 原样透传\x1b[0m')
{
    kernel.reset()
    kernel.answer('/api/riff/getRiffCardsByBlockIDs', () => ({ code: 0, data: { blocks: [{ id: 'b1', state: 0 }] } }))
    const byBlocks = await cards.execute({ action: 'by_blocks', blockIDs: ['b1'], dryRun: true })
    checkCall('by_blocks → getRiffCardsByBlockIDs {blockIDs}', '/api/riff/getRiffCardsByBlockIDs', { blockIDs: ['b1'] })
    check('by_blocks 返回内核 data', byBlocks,
        { ok: true, api: '/api/riff/getRiffCardsByBlockIDs', data: { blocks: [{ id: 'b1', state: 0 }] } })
}

console.log('\n\x1b[1m▸ siyuan_cards list：三种 scope 命中三个不同端点\x1b[0m')
{
    kernel.reset()
    await cards.execute({ action: 'list', scope: 'deck', id: 'd1' })
    checkCall('scope=deck → getRiffCards {id, page:1}', '/api/riff/getRiffCards', { id: 'd1', page: 1 })

    await cards.execute({ action: 'list', scope: 'doc', id: 'root1', page: 2 })
    checkCall('scope=doc → getTreeRiffCards {id, page:2}', '/api/riff/getTreeRiffCards', { id: 'root1', page: 2 })

    await cards.execute({ action: 'list', scope: 'notebook', id: 'nb1' })
    checkCall('scope=notebook → getNotebookRiffCards {id, page:1}', '/api/riff/getNotebookRiffCards',
        { id: 'nb1', page: 1 })

    check('三种 scope 是三个端点', new Set(kernel.calls.map((c) => c.api)).size, 3)
}

console.log('\n\x1b[1m▸ siyuan_cards 缺参：抛错并指到具体元素\x1b[0m')
{
    kernel.reset()
    await throwsWith('add 缺 deckID', () => cards.execute({ action: 'add', blockIDs: ['b1'] }),
        'siyuan_cards add: deckID is required')
    await throwsWith('add 缺 blockIDs', () => cards.execute({ action: 'add', deckID: 'd1' }),
        'siyuan_cards add: blockIDs is required')
    await throwsWith('空 blockIDs 不算给了', () => cards.execute({ action: 'add', deckID: 'd1', blockIDs: [] }),
        'siyuan_cards add: blockIDs is required')
    await throwsWith('blockIDs 混入非字符串', () => cards.execute({ action: 'remove', deckID: 'd1', blockIDs: ['b1', 2] }),
        'siyuan_cards remove: blockIDs must be an array of block id strings')
    await throwsWith('reset 缺 type', () => cards.execute({ action: 'reset', id: 'd1', blockIDs: ['b1'] }),
        'siyuan_cards reset: type is required')
    await throwsWith('reset 缺 id', () => cards.execute({ action: 'reset', type: 'deck', blockIDs: ['b1'] }),
        'siyuan_cards reset: id is required')
    await throwsWith('set_due 缺 cardDues', () => cards.execute({ action: 'set_due' }),
        'siyuan_cards set_due: cardDues is required')
    await throwsWith('set_due 缺 cardDues[0].id', () => cards.execute({ action: 'set_due', cardDues: [{ due: '20261204080000' }] }),
        'siyuan_cards set_due: cardDues[0].id is required')
    await throwsWith('due 格式错指到第几个元素', () => cards.execute({ action: 'set_due', cardDues: [{ id: 'b1', due: '2026-12-04' }] }),
        'siyuan_cards set_due: cardDues[0].due must be a YYYYMMDDHHmmss string')
    await throwsWith('list 缺 scope', () => cards.execute({ action: 'list', id: 'd1' }),
        'siyuan_cards list: scope is required')
    await throwsWith('list scope 写错', () => cards.execute({ action: 'list', scope: 'tree', id: 'd1' }),
        'siyuan_cards list: scope must be deck, doc or notebook')
    await throwsWith('list 缺 id', () => cards.execute({ action: 'list', scope: 'deck' }),
        'siyuan_cards list: id is required')
    await throwsWith('page 不是正整数', () => cards.execute({ action: 'list', scope: 'deck', id: 'd1', page: 0 }),
        'siyuan_cards list: page must be a positive integer')
    check('校验失败不发请求', kernel.calls.length, 0)
}

// =====================================================================
// 内核失败
// =====================================================================
console.log('\n\x1b[1m▸ 内核报错：折成 ok:false，不抛、不漏 token\x1b[0m')
{
    kernel.reset()
    kernel.fail('/api/riff/createRiffDeck', { code: 1, msg: 'deck already exists' })
    const deckFailed = await deck.execute({ action: 'create', name: 'study', dryRun: false })
    check('deck：code=1 → ok:false', deckFailed,
        { ok: false, api: '/api/riff/createRiffDeck', error: { code: 1, message: 'deck already exists' } })

    kernel.fail('/api/riff/addRiffCards', { code: 7, msg: 'deck not found' })
    const cardsFailed = await cards.execute({ action: 'add', deckID: 'nope', blockIDs: ['b1'], dryRun: false })
    check('cards：code=7 → ok:false', cardsFailed,
        { ok: false, api: '/api/riff/addRiffCards', error: { code: 7, message: 'deck not found' } })

    kernel.reset()
    kernel.fail('/api/riff/getRiffDecks', { code: -1, msg: 'kernel exploded' })
    const readFailed = await deck.execute({ action: 'list' })
    check('读动作同样折成 ok:false', readFailed,
        { ok: false, api: '/api/riff/getRiffDecks', error: { code: -1, message: 'kernel exploded' } })
}

console.log('\n\x1b[1m▸ 鉴权：unauthorized 提示设 SIYUAN_TOKEN，token 不进任何字段\x1b[0m')
{
    const guarded = await startFakeKernel({ token: 'tok-abcdef' })
    try {
        const anonymous = createKernelClient({ base: guarded.url, timeoutMs: 5000 })
        const denied = await deckTool(anonymous).execute({ action: 'list' })
        check('401 → ok:false', denied.ok, false)
        check('401 → code 归为 unauthorized', denied.error?.code, 'unauthorized')
        assert(String(denied.error?.message).includes('SIYUAN_TOKEN'), '错误消息提示设置 SIYUAN_TOKEN');
        assert(!JSON.stringify(denied).includes('tok-abcdef'), '输出里没有 token');

        // 内核把 token 回显进 msg 时，工具输出里也必须看不到它
        guarded.configure({ token: '' })
        guarded.answer('/api/riff/getRiffDecks', () => ({ code: -1, msg: 'bad token tok-abcdef' }))
        const leaky = await deckTool(createKernelClient({ base: guarded.url, token: 'tok-abcdef', timeoutMs: 5000 }))
            .execute({ action: 'list' })
        check('内核回显 token 也被抹掉', leaky.error?.message, 'bad token <redacted>')
        assert(!JSON.stringify(leaky).includes('tok-abcdef'), '回显的 token 没进输出');
    } finally {
        await guarded.close()
    }
}

// =====================================================================
// 取消与 signal
// =====================================================================
console.log('\n\x1b[1m▸ exec.signal：原样透传；取消原样冒泡\x1b[0m')
{
    const controller = new AbortController()
    let seen = null
    const stub = {
        call: (api, body, options) => {
            seen = { api, body, options }
            return Promise.resolve({ stub: true, options })
        },
    }

    const readResult = await deckTool(stub).execute({ action: 'list' }, { signal: controller.signal })
    check('读动作透传的就是同一个 signal 对象', seen?.options?.signal === controller.signal, true)
    check('读动作透传端点与 body', { api: seen?.api, body: seen?.body },
        { api: '/api/riff/getRiffDecks', body: {} })
    check('桩返回值进 data', readResult.data.stub, true)

    const writeSeen = await cardsTool(stub).execute(
        { action: 'add', deckID: 'd1', blockIDs: ['b1'], dryRun: false }, { signal: controller.signal })
    check('写动作同样透传 signal', writeSeen.data.options.signal === controller.signal, true)

    // 非内核错误是程序缺陷，不能被这个 catch 吞成 ok:false
    const boom = new Error('bug in tool')
    let thrown = null
    try { await deckTool({ call: () => Promise.reject(boom) }).execute({ action: 'list' }) } catch (e) { thrown = e }
    assert(thrown === boom, '非内核错误原样抛，不折成 ok:false')

    // AbortError 同理：取消不是内核故障
    const abortLike = new Error('The operation was aborted')
    abortLike.name = 'AbortError'
    let bubbled = null
    try { await cardsTool({ call: () => Promise.reject(abortLike) }).execute({ action: 'by_blocks', blockIDs: ['b1'] }) } catch (e) { bubbled = e }
    assert(bubbled === abortLike, 'AbortError 原样冒泡，不折成 ok:false')

    // 真内核 + 延迟：取消必须立刻结束在途请求，而不是等满 delayMs 再报网络错误
    kernel.reset()
    kernel.configure({ delayMs: 200 })
    const live = new AbortController()
    const startedAt = Date.now()
    const pending = deck.execute({ action: 'list' }, { signal: live.signal })
    setTimeout(() => live.abort(new Error('user cancelled')), 30)
    let cancelled = null
    try { await pending } catch (error) { cancelled = error }
    const elapsed = Date.now() - startedAt
    assert(cancelled !== null, '取消后 execute 抛错（不返回 ok:false）')
    assert(elapsed < 150, `中断立刻生效（用时 ${elapsed}ms，没等满 200ms 的应答延迟）`)
    assert(kernel.calls.length >= 1, '取消前请求确实发出去了')
    kernel.configure({ delayMs: 0 })
    // 等假内核那次应答的定时器走完：留下未触发的定时器，会在 server.close() 之后
    // 打到已销毁的响应上，变成一条与本次断言无关的进程级错误。
    await new Promise((done) => setTimeout(done, 220))
}

await kernel.close()

summary('牌组与卡片工具（siyuan_deck / siyuan_cards）')
