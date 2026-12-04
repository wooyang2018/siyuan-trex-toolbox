#!/usr/bin/env node
/**
 * 思源闪卡到期分析（只读）
 *
 * ================================== 为什么 ==================================
 *
 * ## 为什么只读
 * 这个脚本的产出是「报告」，不是「复习」。报告的价值在于可以被反复跑、被别的脚本
 * 引用、在别人机器上跑 —— 一旦它顺手评了分或者建了牌组，同一份报告跑两次的结果
 * 就不同，而且用户的数据被工具悄悄改了。写操作在闪卡里尤其危险：评分会改写
 * `nextDues`，那是不可逆的调度状态。所以这里只依赖 `siyuan-http.mjs` 的只读白名单，
 * 不去碰 `allowWrite`。想复习请去思源界面。
 *
 * ## 为什么处处容错
 * 到期端点的返回形状是**实测出来的，不是文档里的**。本机实测（2026-12）：
 *   - `/api/riff/getRiffDueCards {deckID}` → `{cards:[...], unreviewedCount, ...}`
 *   - 牌组 id 不存在时 —— 注意，仍然是 `code:0`，但 `cards` 是 **`null`**
 * 也就是说同一个端点在「有卡」「没卡」「牌组不认识」三种情况下给出的 `data` 分别是
 * `{cards:[…]}` / `{cards:[]}` / `{cards:null}`，而 `data` 本身是否为数组取决于版本。
 * 把 `null` 当错误会在「牌组是空的」这种最常见的情况下炸；把 `{}` 当数组会静默输出
 * 0 张卡然后让人误以为「今天没到期」。所以三种形状都收下，并且**明确记进 notes**：
 * 报告要能自己说明「我跳过了什么、为什么」，而不是安静地少显示一列。
 * 卡片字段同理：`lapses`/`reps`/`due` 在实测里没能观察到（本机牌组是 `size:0`，
 * 一张真卡都没有），所以缺失字段一律降级（排序回退、分桶跳过），绝不抛异常。
 *
 * ## 为什么不做遗忘曲线 / 记忆强度
 * 那需要读 `data/storage/riff/**` 下的底层 msgpack（FSRS 的 stability/difficulty
 * 就在里面），是私有二进制格式，会随内核版本变。本脚本只走 HTTP 公开端点，
 * 因此只能给出「到期了什么、逾期多久、哪些卡反复遗忘」，给不出「记忆保持率」。
 * 这是有意的取舍，不是遗漏 —— 曲线请用思源自带的复习界面看。
 *
 * ================================== 用法 ==================================
 *
 *   node scripts/tools/riff-due.mjs                      # 全部牌组 + 到期卡
 *   node scripts/tools/riff-due.mjs --deck <id> --top 5
 *   node scripts/tools/riff-due.mjs --scope doc --id <rootID>
 *   node scripts/tools/riff-due.mjs --scope notebook --id <boxID>
 *   node scripts/tools/riff-due.mjs --json               # 稳定结构，给别的脚本吃
 *
 * ============================== 字段口径 ==============================
 *
 * - `due` = 到期端点**实际返回**的卡数；`size`/`total` = 牌组元数据里的卡总数。
 *   内核另有个 `unreviewedCount`，与 `cards.length` 不一致时以实际返回的卡为准，
 *   并把差异写进 notes —— 整份报告（状态分布、分桶、风险清单）都基于同一批卡，
 *   所以 `due` 必须和它们自洽。
 * - `overdue` 三桶**互斥且覆盖全部**有 due 的卡，所以三个数相加等于到期数。
 *   分界是「今天（<1 天）」「1–7 天」「7 天+」：刻意不拆 1–3 / 4–7，
 *   否则桶数一多、标签一多，读报告的人先怀疑脚本算错，再怀疑数据。
 *   全程拿不到可解析的 `due` 时，`overdue` 为 `null`（不是三个 0）。
 *
 * 空数据不是错误：没有牌组、没有到期卡都以 exit 0 结束。
 */
import { createClient, resolveTarget, KernelError } from './lib/siyuan-http.mjs'

const DAY_MS = 24 * 60 * 60 * 1000

/** 思源复习状态。未知值原样显示，不猜。 */
const STATE_NAMES = { 0: 'new', 1: 'learning', 2: 'review', 3: 'relearning' }
/** JSON 里恒定出现的四个状态键：缺字段时也要能看出「确实是 0」而不是「没统计」 */
const KNOWN_STATES = ['new', 'learning', 'review', 'relearning']

const USAGE = `思源闪卡到期分析（只读）

用法: node scripts/tools/riff-due.mjs [选项]

  --deck <id>            只分析这一个牌组（等价于 --scope deck --id <id>）
  --scope <s>            deck | doc | notebook（默认 deck）
  --id <id>              配合 --scope：doc 给文档 rootID，notebook 给笔记本 id
  --top <n>              风险清单长度（默认 10，0 表示不列）
  --json                 输出稳定 JSON（不再输出人类可读部分）
  --api <url>            内核地址（默认 http://127.0.0.1:6806，可用 SIYUAN_API_URL）
  --timeout <ms>         单次请求超时（默认 15000）
  -h, --help             显示本帮助

只读脚本：只调用 /api/riff/get* ，不建牌组、不加卡、不评分。`

// ===========================================================================
// 参数
// ===========================================================================

function parseNumber(raw, label, { min = 0 } = {}) {
    const value = Number(raw)
    if (!Number.isFinite(value) || value < min) {
        throw new UsageError(`${label} 需要一个 ${min} 或更大的数字，收到 ${JSON.stringify(raw)}`)
    }
    return Math.floor(value)
}

export class UsageError extends Error {
    constructor(message) {
        super(message)
        this.name = 'UsageError'
        this.code = 'usage'
    }
}

/** 解析命令行。纯函数，测试可直接断言，不必起进程。 */
export function parseArgs(argv = []) {
    const opts = { scope: 'deck', deckId: '', id: '', top: 10, json: false, help: false, api: '', timeoutMs: undefined }
    const rest = [...argv]
    while (rest.length) {
        const token = String(rest.shift())
        const eq = token.indexOf('=')
        const flag = eq > 0 ? token.slice(0, eq) : token
        const inline = eq > 0 ? token.slice(eq + 1) : undefined
        const take = () => {
            if (inline !== undefined) return inline
            const next = rest.shift()
            if (next === undefined || String(next).startsWith('--')) {
                throw new UsageError(`${flag} 缺少值`)
            }
            return next
        }
        switch (flag) {
            case '--deck': opts.deckId = String(take()).trim(); break
            case '--id': opts.id = String(take()).trim(); break
            case '--api': opts.api = String(take()).trim(); break
            case '--scope': {
                const scope = String(take()).trim().toLowerCase()
                if (!['deck', 'doc', 'notebook'].includes(scope)) {
                    throw new UsageError(`--scope 只支持 deck / doc / notebook，收到 ${JSON.stringify(scope)}`)
                }
                opts.scope = scope
                break
            }
            case '--top': opts.top = parseNumber(take(), '--top', { min: 0 }); break
            case '--timeout': opts.timeoutMs = parseNumber(take(), '--timeout', { min: 1 }); break
            case '--json': opts.json = true; break
            case '-h':
            case '--help': opts.help = true; break
            default:
                throw new UsageError(`未知参数 ${JSON.stringify(token)}（用 --help 看用法）`)
        }
    }
    if (opts.scope !== 'deck' && !opts.id) throw new UsageError(`--scope ${opts.scope} 需要 --id`)
    if (opts.scope !== 'deck' && opts.deckId && !opts.id) throw new UsageError('--deck 只能配 --scope deck')
    return opts
}

// ===========================================================================
// 形状容错：所有「可能是 array / {cards} / null」的地方都从这里过
// ===========================================================================

/** 取到期卡数组。返回 `{ cards, declaredCount, shape }`，shape 用于 notes。 */
export function readCards(data) {
    if (data === null || data === undefined) return { cards: [], declaredCount: null, shape: 'null' }
    if (Array.isArray(data)) return { cards: data, declaredCount: null, shape: 'array' }
    if (typeof data !== 'object') return { cards: [], declaredCount: null, shape: 'scalar' }

    // 内核自己也报了个到期数；它与 cards.length 不一致时由 summarize 记 note
    const declared = finiteOrNull(data.unreviewedCount)
    if (data.cards === null) return { cards: [], declaredCount: declared, shape: 'cards-null' }
    if (Array.isArray(data.cards)) return { cards: data.cards, declaredCount: declared, shape: 'cards' }
    if (data.cards === undefined && Array.isArray(data.blocks)) {
        return { cards: data.blocks, declaredCount: declared, shape: 'blocks' }
    }
    if (data.cards && typeof data.cards === 'object') {
        return { cards: Object.values(data.cards), declaredCount: declared, shape: 'cards-map' }
    }
    return { cards: [], declaredCount: declared, shape: 'unknown' }
}

/** 取牌组数组：`[]` 或 `{decks:[]}` 都认。 */
export function readDecks(data) {
    if (Array.isArray(data)) return { decks: data, shape: 'array' }
    if (data && typeof data === 'object' && Array.isArray(data.decks)) return { decks: data.decks, shape: 'decks' }
    if (data === null || data === undefined) return { decks: [], shape: 'null' }
    return { decks: [], shape: 'unknown' }
}

/** `due` 可能是毫秒时间戳、秒级时间戳、`YYYY-MM-DD HH:mm:ss` 或 `YYYY-MM-DD`。 */
export function toEpochMs(value) {
    if (value === null || value === undefined) return null
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value <= 0) return null
        // 秒级（10 位）与毫秒级（13 位）都见过；1e11 是二者的分界，远大于任何 10 位数
        return Math.abs(value) < 1e11 ? Math.round(value * 1000) : Math.round(value)
    }
    if (typeof value === 'string') {
        const text = value.trim()
        if (!text) return null
        if (/^\d+$/.test(text)) return toEpochMs(Number(text))
        if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
            const [y, m, d] = text.split('-').map(Number)
            return new Date(y, m - 1, d).getTime()
        }
        const normalized = text.includes('T') ? text : text.replace(' ', 'T')
        const ms = new Date(normalized).getTime()
        return Number.isFinite(ms) ? ms : null
    }
    return null
}

function finiteOrNull(value) {
    if (value === null || value === undefined || value === '') return null
    const num = Number(value)
    return Number.isFinite(num) ? num : null
}

/** 卡片 state → 显示名；未知值原样（字符串化），缺字段给 `?`。 */
export function stateLabel(value) {
    if (value === null || value === undefined || value === '') return '?'
    if (typeof value === 'number') return STATE_NAMES[value] ?? String(value)
    const text = String(value).trim()
    if (!text) return '?'
    if (/^\d+$/.test(text) && STATE_NAMES[Number(text)]) return STATE_NAMES[Number(text)]
    return text
}

// ===========================================================================
// 单个目标的汇总
// ===========================================================================

/**
 * 逾期分桶。
 *
 * 三个桶互斥且**覆盖全部**到期卡，所以 `today + days1to7 + days7plus === 有 due 的卡数`。
 * 这一点是刻意选的：拆出 1–3 / 4–7 两桶后，任何一个边界判错都会让三数之和对不上，
 * 而读报告的人无法判断是脚本错了还是数据怪。宁可少一个桶。
 */
function bucketOverdue(cards, now, notes, label) {
    const buckets = { today: 0, days1to7: 0, days7plus: 0 }
    let withDue = 0
    let unparsable = 0
    let future = 0
    for (const card of cards) {
        if (!card || typeof card !== 'object' || !('due' in card)) continue
        const dueMs = toEpochMs(card.due)
        if (dueMs === null) { unparsable++; continue }
        withDue++
        let late = now - dueMs
        if (late < 0) { future++; late = 0 }
        if (late < DAY_MS) buckets.today++
        else if (late < 7 * DAY_MS) buckets.days1to7++
        else buckets.days7plus++
    }
    if (withDue === 0) {
        if (unparsable > 0) {
            notes.push(`${label}: 有 ${unparsable} 张卡的 due 无法解析为时间，跳过逾期分桶（该端点未返回可用的 due）`)
        } else {
            notes.push(`${label}: 该端点未返回 due，跳过逾期分桶`)
        }
        return null
    }
    if (unparsable > 0) notes.push(`${label}: ${unparsable} 张卡的 due 无法解析为时间，未计入分桶`)
    if (future > 0) notes.push(`${label}: ${future} 张卡的 due 在未来，按「今天」桶计入`)
    notes.push(`${label}: 逾期分桶为今天(<1 天) / 1–7 天 / 7 天+，三桶之和等于有 due 的到期卡数`)
    return buckets
}

function riskScore(card) {
    const lapses = finiteOrNull(card?.lapses)
    if (lapses !== null) return lapses
    const reps = finiteOrNull(card?.reps)
    if (reps !== null) return reps
    return null
}

/**
 * 把一次到期端点的应答汇总成一个 deck 条目。
 * @param {{id:string,name:string,size:number|null}} meta
 */
function summarize({ meta, data, top, now, notes }) {
    const label = meta.name || meta.id
    const { cards, declaredCount, shape } = readCards(data)

    if (shape === 'null') notes.push(`${label}: 到期端点返回 null（按 0 张处理）`)
    if (shape === 'cards-null') notes.push(`${label}: 到期端点的 cards 是 null（牌组可能不存在，按 0 张处理）`)
    if (shape === 'unknown' || shape === 'scalar') notes.push(`${label}: 到期端点的 data 形状无法识别，按 0 张处理`)
    if (shape === 'cards-map') notes.push(`${label}: 到期端点的 cards 是对象映射，已按值展开`)

    const objects = []
    let skipped = 0
    for (const card of cards) {
        if (card && typeof card === 'object' && !Array.isArray(card)) objects.push(card)
        else skipped++
    }
    if (skipped > 0) notes.push(`${label}: ${skipped} 个非对象元素被跳过`)

    if (declaredCount !== null && declaredCount !== objects.length) {
        notes.push(`${label}: 内核声明 unreviewedCount=${declaredCount}，实际返回 ${objects.length} 张卡；`
            + '本报告一律以实际返回的卡为准')
    }

    const stateCounts = {}
    for (const name of KNOWN_STATES) stateCounts[name] = 0
    let missingState = 0
    for (const card of objects) {
        const name = stateLabel(card.state)
        if (name === '?') missingState++
        stateCounts[name] = (stateCounts[name] ?? 0) + 1
    }
    if (missingState > 0) notes.push(`${label}: ${missingState} 张卡没有 state 字段，单独计入 "?"`)

    const overdue = bucketOverdue(objects, now, notes, label)

    let fallback = ''
    const hasLapses = objects.some((card) => finiteOrNull(card.lapses) !== null)
    const hasReps = objects.some((card) => finiteOrNull(card.reps) !== null)
    if (objects.length > 0 && !hasLapses) fallback = hasReps ? 'reps' : 'original'
    if (fallback === 'reps') notes.push(`${label}: 没有 lapses 字段，风险排序回退到 reps`)
    if (fallback === 'original') notes.push(`${label}: lapses 与 reps 都缺，风险清单保持端点原序`)

    const limit = Math.max(0, Number(top) || 0)
    const risk = objects
        .map((card, index) => ({ card, index, score: riskScore(card) }))
        .sort((a, b) => {
            if (a.score === null && b.score === null) return a.index - b.index
            if (a.score === null) return 1
            if (b.score === null) return -1
            if (b.score !== a.score) return b.score - a.score
            return a.index - b.index
        })
        .slice(0, limit)
        .map(({ card }) => ({
            cardID: card.cardID ?? card.id ?? null,
            blockID: card.blockID ?? null,
            state: stateLabel(card.state),
            lapses: finiteOrNull(card.lapses),
            reps: finiteOrNull(card.reps),
            lastReview: card.lastReview ?? null,
        }))

    return {
        id: String(meta.id),
        name: String(meta.name || meta.id),
        size: meta.size,
        due: objects.length,
        total: meta.size,
        stateCounts,
        overdue,
        risk,
    }
}

// ===========================================================================
// 主流程
// ===========================================================================

/**
 * 跑一次分析。`client` 由调用方给（测试注入假内核），`now` 便于确定性测分桶。
 * @returns {Promise<object>} 稳定的报告结构
 */
export async function analyze(client, options = {}) {
    const { scope = 'deck', id = '', deckId = '', top = 10, now = Date.now() } = options
    const notes = []
    const decks = []
    const target = String(deckId || id || '').trim()

    if (scope === 'deck') {
        const deckData = await client.post('/api/riff/getRiffDecks', {})
        const { decks: listed, shape } = readDecks(deckData)
        if (shape !== 'array' && shape !== 'decks') {
            notes.push(`getRiffDecks 返回的形状无法识别（${shape}），按 0 个牌组处理`)
        }
        if (listed.length === 0) notes.push('内核里没有任何牌组')

        const targets = []
        if (target) {
            const known = listed.find((deck) => String(deck?.id) === target)
            if (!known) notes.push(`牌组 ${target} 不在 getRiffDecks 的列表里，仍尝试查询（可能已删除）`)
            targets.push({
                id: target,
                name: known?.name ?? target,
                size: finiteOrNull(known?.size),
            })
        } else {
            for (const deck of listed) {
                if (!deck || typeof deck !== 'object') { notes.push('getRiffDecks 里有非对象元素被跳过'); continue }
                targets.push({
                    id: String(deck.id ?? deck.deckID ?? ''),
                    name: String(deck.name ?? deck.id ?? ''),
                    size: finiteOrNull(deck.size),
                })
            }
        }

        for (const meta of targets) {
            const data = await client.post('/api/riff/getRiffDueCards', { deckID: meta.id })
            decks.push(summarize({ meta, data, top, now, notes }))
        }
    } else if (scope === 'doc') {
        const data = await client.post('/api/riff/getTreeRiffDueCards', { rootID: id })
        notes.push('scope=doc 时 size/total 未知：该端点只回答到期卡，不回答文档里共有多少卡')
        decks.push(summarize({ meta: { id, name: `doc:${id}`, size: null }, data, top, now, notes }))
    } else {
        const data = await client.post('/api/riff/getNotebookRiffDueCards', { notebook: id })
        notes.push('scope=notebook 时 size/total 未知：该端点只回答到期卡，不回答笔记本里共有多少卡')
        decks.push(summarize({ meta: { id, name: `notebook:${id}`, size: null }, data, top, now, notes }))
    }

    return {
        generatedAt: new Date(now).toISOString(),
        base: client.base,
        scope,
        decks,
        notes,
    }
}

// ===========================================================================
// 输出
// ===========================================================================

/** CJK 占两列宽，否则中文牌组名会把表头挤歪。 */
function visualWidth(text) {
    let width = 0
    for (const char of String(text)) {
        const code = char.codePointAt(0)
        const wide = (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf)
            || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff)
            || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60)
            || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff)
        width += wide ? 2 : 1
    }
    return width
}

function pad(text, width) {
    const str = String(text ?? '')
    return str + ' '.repeat(Math.max(0, width - visualWidth(str)))
}

/** 纯文本表格。不用第三方，也不用 console.table —— 它没法处理 CJK 宽度。 */
export function renderTable(headers, rows) {
    const widths = headers.map((header, index) => Math.max(
        visualWidth(header),
        ...rows.map((row) => visualWidth(row[index] ?? '')),
    ))
    const line = (cells) => cells.map((cell, index) => pad(cell ?? '', widths[index])).join('  ').trimEnd()
    const out = [line(headers), widths.map((w) => '-'.repeat(w)).join('  ')]
    for (const row of rows) out.push(line(row))
    return out.join('\n')
}

function formatTime(iso) {
    const date = new Date(iso)
    if (!Number.isFinite(date.getTime())) return String(iso)
    const p = (n, w = 2) => String(n).padStart(w, '0')
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} `
        + `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
}

/** 人类可读报告（纯文本）。 */
export function formatReport(report) {
    const out = []
    out.push('思源闪卡到期分析（只读）')
    out.push(`  内核   ${report.base}`)
    out.push(`  scope  ${report.scope}`)
    out.push(`  生成于 ${formatTime(report.generatedAt)}`)
    out.push('')

    const dueTotal = report.decks.reduce((sum, deck) => sum + deck.due, 0)
    const totalCards = report.decks.reduce((sum, deck) => sum + (Number.isFinite(deck.size) ? deck.size : 0), 0)

    if (report.decks.length === 0) {
        out.push('没有牌组：内核里还没有建过闪卡牌组。')
        out.push('')
    } else {
        out.push('牌组总览')
        out.push(renderTable(
            ['牌组', 'id', 'size', '到期', ...KNOWN_STATES],
            report.decks.map((deck) => [
                deck.name,
                deck.id,
                Number.isFinite(deck.size) ? deck.size : '-',
                deck.due,
                ...KNOWN_STATES.map((name) => deck.stateCounts[name] ?? 0),
            ]),
        ))
        out.push('')
    }

    if (dueTotal === 0) {
        out.push(report.decks.length === 0
            ? '没有到期卡（连牌组都还没有）。'
            : `没有到期卡（${report.decks.length} 个牌组合计 ${totalCards} 张卡，今天都不用到）。`)
        out.push('')
    } else {
        out.push(`明细：合计 ${dueTotal} 张到期卡`)
        for (const deck of report.decks) {
            if (deck.due === 0) {
                out.push(`  [${deck.name}] 没有到期卡`)
                continue
            }
            const unknown = Object.entries(deck.stateCounts)
                .filter(([name]) => !KNOWN_STATES.includes(name) && name !== '?')
                .map(([name, count]) => `${name}=${count}`)
            const states = KNOWN_STATES
                .filter((name) => (deck.stateCounts[name] ?? 0) > 0)
                .map((name) => `${name}=${deck.stateCounts[name]}`)
            const missing = deck.stateCounts['?'] ? ` ?=${deck.stateCounts['?']}` : ''
            out.push(`  [${deck.name}] ${deck.due} 张到期：${states.join(' ') || '(无已识别状态)'}${missing}`
                + (unknown.length ? ` 未知状态: ${unknown.join(' ')}` : ''))
            if (deck.overdue) {
                const { today, days1to7, days7plus } = deck.overdue
                out.push(`      逾期：今天 ${today} · 1–7 天 ${days1to7} · 7 天+ ${days7plus}`)
            } else {
                out.push('      逾期：该端点未返回 due，跳过')
            }
        }
        out.push('')

        out.push('风险 Top（lapses 降序，缺字段依次回退 reps / 原序）')
        const rows = []
        for (const deck of report.decks) {
            for (const card of deck.risk) {
                rows.push([
                    deck.name,
                    card.cardID ?? '-',
                    card.blockID ?? '-',
                    card.state,
                    card.lapses ?? '-',
                    card.reps ?? '-',
                    card.lastReview ?? '-',
                ])
            }
        }
        out.push(rows.length
            ? renderTable(['牌组', 'cardID', 'blockID', 'state', 'lapses', 'reps', 'lastReview'], rows)
            : '  （--top 0，未列出）')
        out.push('')
    }

    if (report.notes.length) {
        out.push('说明')
        for (const note of report.notes) out.push(`  - ${note}`)
        out.push('')
    }
    return out.join('\n')
}

// ===========================================================================
// CLI
// ===========================================================================

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ now?: number }} [hooks] 测试可固定时间
 */
export async function main(argv = [], env = process.env, hooks = {}) {
    const opts = parseArgs(argv)
    if (opts.help) return { code: 0, out: USAGE, err: '' }

    const { base, token, timeoutMs } = resolveTarget(env, { apiUrl: opts.api, timeoutMs: opts.timeoutMs })
    const client = createClient({ base, token, timeoutMs })
    const report = await analyze(client, {
        scope: opts.scope,
        id: opts.id,
        deckId: opts.deckId,
        top: opts.top,
        now: hooks.now ?? Date.now(),
    })
    if (opts.json) return { code: 0, out: `${JSON.stringify(report, null, 2)}\n`, err: '' }
    return { code: 0, out: `${formatReport(report)}\n`, err: '' }
}

async function runCli() {
    try {
        const { code, out, err } = await main(process.argv.slice(2))
        if (out) process.stdout.write(out)
        if (err) process.stderr.write(err)
        process.exitCode = code
    } catch (error) {
        if (error instanceof UsageError) {
            process.stderr.write(`${error.message}\n\n${USAGE}\n`)
            process.exitCode = 2
            return
        }
        if (error instanceof KernelError) {
            process.stderr.write(`错误（${error.code}）：${error.message}\n`)
            process.exitCode = 1
            return
        }
        process.stderr.write(`错误：${error?.stack ?? error}\n`)
        process.exitCode = 1
    }
}

// 只有被直接执行时才跑 CLI：被 import 时（测试）不产生副作用
const invoked = (() => {
    if (!process.argv[1]) return false
    try {
        return import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href
            || import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))
    } catch {
        return false
    }
})()

if (invoked) await runCli()
