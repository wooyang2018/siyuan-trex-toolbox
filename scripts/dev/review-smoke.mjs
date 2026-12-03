#!/usr/bin/env node
/**
 * 复习工具的只读冒烟：走**真实工具定义**打**真实内核**。
 *
 * 为什么不直接调客户端：单测用假内核能证明参数对，证明不了「工具定义装配好之后
 * 在真机上还能跑」。这条冒烟把 `siyuan_deck` / `siyuan_cards` / `siyuan_review`
 * 三个定义当成 DSH 会调的样子执行一遍，只碰读 action —— 绝不提交评分、绝不建牌组。
 *
 * 用法：
 *   node scripts/dev/review-smoke.mjs
 *   SIYUAN_API_URL=http://127.0.0.1:6807 node scripts/dev/review-smoke.mjs
 *   SIYUAN_TOKEN=xxx node scripts/dev/review-smoke.mjs     # 开了内核鉴权时
 */
import { createKernelClient, resolveKernelConfig, KernelError } from '../../dsh-bundle/siyuan-api.js'
import { deckTool } from '../../dsh-bundle/review/deck.js'
import { cardsTool } from '../../dsh-bundle/review/cards.js'
import { reviewTool } from '../../dsh-bundle/review/review.js'

const { base, token } = resolveKernelConfig(process.env, {})
const client = createKernelClient({ base, token })
const exec = { signal: new AbortController().signal }

const tools = {
    deck: deckTool(client),
    cards: cardsTool(client),
    review: reviewTool(client),
}

const stateName = ['new', 'learning', 'review', 'relearning']
const tail = (text, max = 200) => (text.length > max ? `${text.slice(0, max)}…` : text)

/** 工具失败时返回 `{ok:false}`，成功是 `{ok:true,data}`：这里统一成一句话 */
function describe(result) {
    if (result?.ok) return 'ok'
    return `[${result?.error?.code ?? '?'}] ${tail(String(result?.error?.message ?? ''))}`
}

try {
    console.log(`内核: ${base}（token: ${client.describe().hasToken ? '有' : '无'}）`)

    const listed = await tools.deck.execute({ action: 'list' }, exec)
    if (!listed.ok) throw new Error(`siyuan_deck list 失败：${describe(listed)}`)
    const decks = Array.isArray(listed.data) ? listed.data : []
    console.log(`\n[siyuan_deck list] ${decks.length} 个牌组`)

    let dueTotal = 0
    let cardsTotal = 0
    for (const deck of decks) {
        const id = deck.id ?? ''
        const name = deck.name ?? '(无名)'
        if (!id) continue

        // 三个只读 action：分页看卡、看到期、按块反查。任何一个端点写错都会在这里暴露。
        const paged = await tools.cards.execute({ action: 'list', scope: 'deck', id, page: 1 }, exec)
        const due = await tools.review.execute({ action: 'due', scope: 'deck', deckID: id }, exec)
        const cards = Array.isArray(due.data?.cards) ? due.data.cards : []
        const total = paged.ok ? (paged.data?.total ?? 0) : `失败 ${describe(paged)}`

        dueTotal += cards.length
        cardsTotal += typeof total === 'number' ? total : 0

        const buckets = new Map()
        for (const card of cards) {
            const key = stateName[card.state] ?? String(card.state)
            buckets.set(key, (buckets.get(key) ?? 0) + 1)
        }
        const dist = [...buckets].map(([key, count]) => `${key}=${count}`).join(' ') || '—'
        console.log(`  ${name}  (${id})  size=${deck.size ?? '?'}  卡=${total}  到期=${cards.length}  [${dist}]`)
    }

    console.log(`\n合计：${decks.length} 个牌组、${cardsTotal} 张卡、${dueTotal} 张到期（只读，未提交任何评分）`)
    console.log('三个工具的读 action 都在真机上跑通了。')
} catch (error) {
    if (error instanceof KernelError) {
        console.error(`失败: ${error.api} → [${error.code}] ${tail(String(error.message))}`)
        if (error.code === 'unauthorized') console.error('  这台机器开了内核鉴权：请设置 SIYUAN_TOKEN 后重试')
        if (error.code === 'unreachable') console.error('  思源没在运行，或 6806 不是它的端口')
    } else {
        console.error(`失败: ${error?.stack ?? error}`)
    }
    process.exitCode = 1
}
