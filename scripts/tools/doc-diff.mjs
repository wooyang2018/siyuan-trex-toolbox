#!/usr/bin/env node
/**
 * 文档历史 diff —— 只读地对比同一个文档在 repo 快照里的两个版本。
 *
 * 三个「为什么」，都是踩过之后才定下来的：
 *
 * 1) **为什么走 repo 快照，不走 history 端点。**
 *    `/api/history/getDocHistorySnapshots` 与 `/api/history/getHistoryItems` 都要一个
 *    `created` 参数（数组或字符串，取决于端点，且未文档化），构造不对就是
 *    `code !== 0` 或者空结果 —— 从外部无法稳定拿到「这个文档有哪些历史版本」。
 *    repo 这条链路上的 `getRepoDocHistory {id, page}` 只要文档 ID，返回
 *    fileID 列表；再 `openRepoSnapshotFile {id: fileID}` 读出正文。两跳都实测可用，
 *    所以本期只用这一条路。
 *
 * 2) **为什么只读，且只读得很硬。**
 *    这是个分析工具：结论要能被复述、被复核，就不能顺手改变被分析的对象。
 *    「回滚到某个历史版本」只是一个 HTTP 请求的距离，手滑的代价是用户的数据。
 *    防线放在 `lib/siyuan-http.mjs` 的端点白名单里，不靠运行者自觉；本脚本连
 *    `allowWrite` 都不传，任何写端点都会直接抛 `code='read-only'`。
 *
 * 3) **为什么必须先把 HTML 转成文本再 diff。**
 *    快照里的 `content` 是一整段没有换行的 HTML DOM 字符串。直接对它做行级 diff，
 *    改一个字就会得到「1 行全删 + 1 行全加」—— 整个文档拍成一行，人读不出改了哪里。
 *    而且同一段文字在两次编辑之后，标签上的 `data-node-id` / `data-node-index` /
 *    `updated` 属性几乎必然不同，属性噪音会淹没真正的文本改动。所以先剥标签、
 *    解实体、按块级元素断行、压掉连续空行，再在纯文本行上做 LCS。
 *
 * 已知的取舍（不是 bug）：
 *   - 行内连续空白压成一个空格、行首行尾 trim。HTML 源里的缩进排版不是内容，
 *     留着会让 diff 全是假改动；代价是 `<pre>` 里的缩进也被压平。
 *   - 零宽字符（U+200B 等）被删掉：思源每个块都会带一个
 *     `<div class="protyle-attr">` 包着零宽空格，不删的话它会被当成一行「有内容」，
 *     让空文档看起来有 1 行，diff 里冒出一堆看不见的改动。
 *
 * 用法：
 *   node scripts/tools/doc-diff.mjs --doc <docID> [--page 1] [--limit 2]
 *   node scripts/tools/doc-diff.mjs --left <fileID> --right <fileID> [--doc <docID>]
 *   通用：--context 2  --max-lines 400  --json  --api <url>  --timeout <ms>
 *
 * 退出码：0 正常（含「版本不足两个」这种可读提示）；1 运行失败（内核报错等）；2 参数错误。
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve as resolvePath } from 'node:path'
import { createClient, resolveTarget, KernelError } from './lib/siyuan-http.mjs'

export const HISTORY_API = '/api/repo/getRepoDocHistory'
export const SNAPSHOT_API = '/api/repo/openRepoSnapshotFile'

const DEFAULT_PAGE = 1
const DEFAULT_LIMIT = 2
const MAX_LIMIT = 5
const DEFAULT_CONTEXT = 2
const DEFAULT_MAX_LINES = 400
const DEFAULT_TIMEOUT = 15_000

/** 块级元素：换成换行，让每个块成为 diff 的一行 */
const BLOCK_TAG_RE = /<\/?(?:div|p|br|hr|li|ul|ol|dl|dt|dd|tr|td|th|table|thead|tbody|tfoot|caption|h[1-6]|blockquote|pre|figure|figcaption|section|article|aside|header|footer|nav|main|details|summary|address|center|fieldset|form|iframe|img|svg|math|video|audio|canvas|object)\b[^>]*>/gi

const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    // 思源正文里常见的一小撮印刷符号；其余未知实体原样保留，宁可留字面量也不瞎猜
    hellip: '…',
    mdash: '—',
    ndash: '–',
    ldquo: '“',
    rdquo: '”',
    lsquo: '‘',
    rsquo: '’',
    middot: '·',
    bull: '•',
    times: '×',
    divide: '÷',
    copy: '©',
    reg: '®',
    trade: '™',
    deg: '°',
    plusmn: '±',
    laquo: '«',
    raquo: '»',
    yen: '¥',
    euro: '€',
    pound: '£',
    sect: '§',
    para: '¶',
    larr: '←',
    rarr: '→',
    uarr: '↑',
    darr: '↓',
}

function numericEntity(codePoint, fallback) {
    if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return fallback
    if (codePoint === 0xa0) return ' '
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return fallback // 半个代理对，原样留下
    return String.fromCodePoint(codePoint)
}

/** 解 HTML 实体。单趟扫描：`&amp;lt;` → `&lt;`，不会往下再解一层。 */
export function decodeEntities(text) {
    return String(text ?? '').replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
        if (body[0] === '#') {
            const hex = body[1] === 'x' || body[1] === 'X'
            const codePoint = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
            return numericEntity(codePoint, match)
        }
        return NAMED_ENTITIES[body.toLowerCase()] ?? match
    })
}

/**
 * 思源快照 HTML → 纯文本行。
 *
 * 顺序有讲究：先删注释和 script/style 的内容（否则 CSS/JS 会被当成正文），
 * 再切块级标签为换行（否则 `</div><div>` 会把两段粘成一行），再剥剩下的行内标签，
 * 最后才解实体 —— 反过来的话 `&lt;div&gt;` 会被当成真标签删掉。
 *
 * 空行全部丢掉：快照里没有一个空行是内容。`</div><div>` 这样的一对边界会产出两个
 * 换行，每个块之间因此都有一行空白；`<div><br></div>` 和 protyle-attr 占位块又会
 * 各自多出几行。留着它们，一段话的改动在 diff 里会被空行挤成两三行，「改了哪一段」
 * 反而要看半天。所以一行就是一个文本块。
 */
export function htmlToText(html) {
    if (typeof html !== 'string' || html === '') return ''
    let text = html
    text = text.replace(/<!--[\s\S]*?-->/g, '')
    text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    // 未闭合的 script/style（截断的 HTML）：开标签后面没有配对的闭标签，
    // 从它开始到结尾都不该算正文，否则一段 JS 会被当成文档内容进 diff
    text = text.replace(/<(?:script|style)\b[\s\S]*$/i, '')
    text = text.replace(BLOCK_TAG_RE, '\n')
    text = text.replace(/<[^>]*>/g, '')
    text = decodeEntities(text)
    // 零宽字符：思源的 protyle-attr 占位块，肉眼不可见但会被当成「有内容的行」
    text = text.replace(/[\u200b\u200c\u200d\u2060\ufeff]/g, '')

    return text
        .split(/\r\n|\r|\n/)
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .filter((line) => line !== '')
        .join('\n')
}

function toLines(value) {
    if (Array.isArray(value)) return value.map((line) => String(line))
    const text = String(value ?? '')
    return text === '' ? [] : text.split(/\r\n|\r|\n/)
}

/**
 * Myers O(ND) 最短编辑序列。返回 `{type,text}` 的正序操作表。
 * 不用 O(n*m) 的 LCS 表：文档上千行时那是几十 MB 的二维数组，而 Myers 只留 trace。
 */
function myersOps(a, b) {
    const n = a.length
    const m = b.length
    const max = n + m
    const offset = max + 1
    const v = new Int32Array(2 * max + 3)
    const trace = []

    for (let d = 0; d <= max; d++) {
        trace.push(v.slice())
        for (let k = -d; k <= d; k += 2) {
            let x
            if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1]
            else x = v[offset + k - 1] + 1
            let y = x - k
            while (x < n && y < m && a[x] === b[y]) {
                x += 1
                y += 1
            }
            v[offset + k] = x
            if (x >= n && y >= m) return backtrack(trace, a, b, offset)
        }
    }
    return backtrack(trace, a, b, offset)
}

function backtrack(trace, a, b, offset) {
    const reversed = []
    let x = a.length
    let y = b.length
    for (let d = trace.length - 1; d >= 0; d--) {
        const snapshot = trace[d]
        const k = x - y
        let prevK
        if (d === 0) prevK = 0
        else if (k === -d || (k !== d && snapshot[offset + k - 1] < snapshot[offset + k + 1])) prevK = k + 1
        else prevK = k - 1
        const prevX = d === 0 ? 0 : snapshot[offset + prevK]
        const prevY = d === 0 ? 0 : prevX - prevK
        while (x > prevX && y > prevY) {
            reversed.push({ type: 'context', text: a[x - 1] })
            x -= 1
            y -= 1
        }
        if (d === 0) break
        if (x === prevX) {
            reversed.push({ type: 'add', text: b[y - 1] })
            y -= 1
        } else {
            reversed.push({ type: 'remove', text: a[x - 1] })
            x -= 1
        }
    }
    return reversed.reverse()
}

/** `@@ -a,b +c,d @@` 里的区间：空区间按惯例退一格（`0,0`），表示「插在它前面」 */
function formatRange(start, count) {
    if (count === 0) return `${start - 1},0`
    return `${start},${count}`
}

/**
 * 行级统一 diff。
 * @param {string|string[]} left
 * @param {string|string[]} right
 * @param {number} context 上下各留几行
 * @returns {{hunks: Array<{header: string, lines: Array<{type: string, text: string}>}>, added: number, removed: number}}
 */
export function diffLines(left, right, context = DEFAULT_CONTEXT) {
    const a = toLines(left)
    const b = toLines(right)
    const ctx = Math.max(0, Math.trunc(Number(context) || 0))
    const ops = myersOps(a, b)

    // 每个操作位置之前，旧/新文件各自「下一条待输出行」的行号（1 起）
    const oldBefore = new Array(ops.length + 1)
    const newBefore = new Array(ops.length + 1)
    oldBefore[0] = 1
    newBefore[0] = 1
    for (let i = 0; i < ops.length; i++) {
        oldBefore[i + 1] = oldBefore[i] + (ops[i].type === 'add' ? 0 : 1)
        newBefore[i + 1] = newBefore[i] + (ops[i].type === 'remove' ? 0 : 1)
    }

    const changeIndexes = []
    let added = 0
    let removed = 0
    ops.forEach((op, index) => {
        if (op.type === 'add') added += 1
        if (op.type === 'remove') removed += 1
        if (op.type !== 'context') changeIndexes.push(index)
    })
    if (changeIndexes.length === 0) return { hunks: [], added: 0, removed: 0 }

    // 两处改动之间的上下文行数 < 2*ctx 时并进同一个 hunk，否则各自成段
    // （git/git diff 的 xdiff 用的是同一条判据：gap >= 2*ctx 就切新 hunk）
    const groups = []
    let start = changeIndexes[0]
    let end = changeIndexes[0]
    for (let i = 1; i < changeIndexes.length; i++) {
        const index = changeIndexes[i]
        if (index - end - 1 < ctx * 2) end = index
        else {
            groups.push([start, end])
            start = index
            end = index
        }
    }
    groups.push([start, end])

    const hunks = groups.map(([first, last]) => {
        const from = Math.max(0, first - ctx)
        const to = Math.min(ops.length - 1, last + ctx)
        let oldCount = 0
        let newCount = 0
        const lines = []
        for (let i = from; i <= to; i++) {
            const op = ops[i]
            if (op.type !== 'add') oldCount += 1
            if (op.type !== 'remove') newCount += 1
            lines.push({ type: op.type, text: op.text })
        }
        const header = `@@ -${formatRange(oldBefore[from], oldCount)} +${formatRange(newBefore[from], newCount)} @@`
        return { header, lines }
    })

    return { hunks, added, removed }
}

/** 按总行数预算截断 `lines`（header 不占预算），返回被丢了多少行 */
export function truncateHunks(hunks, maxLines) {
    const budget = Math.max(0, Math.trunc(Number(maxLines) || 0))
    const kept = []
    let remaining = budget
    let dropped = 0
    for (const hunk of hunks) {
        if (remaining <= 0) {
            dropped += hunk.lines.length
            continue
        }
        const take = Math.min(remaining, hunk.lines.length)
        kept.push({ header: hunk.header, lines: hunk.lines.slice(0, take) })
        remaining -= take
        dropped += hunk.lines.length - take
    }
    return { hunks: kept, dropped, truncated: dropped > 0 }
}

const SIGN = { context: ' ', add: '+', remove: '-' }

function pad2(value) {
    return String(value).padStart(2, '0')
}

function formatTime(value) {
    const ms = Number(value)
    if (!Number.isFinite(ms) || ms <= 0) return '时间未知'
    const date = new Date(ms)
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} `
        + `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

function shortID(fileID) {
    const value = String(fileID ?? '')
    return value.length > 8 ? value.slice(0, 8) : value
}

function renderHunks(hunks) {
    const out = []
    for (const hunk of hunks) {
        out.push(hunk.header)
        for (const line of hunk.lines) out.push(`${SIGN[line.type] ?? ' '}${line.text}`)
    }
    return out
}

/**
 * 从版本表里取对比窗口。
 *
 * 先按 `updated` 倒序再切片：端点当前是按新→旧返回的，但那是实现细节，
 * 一旦排序变了，`slice` 会静默取到错的版本 —— 而错的版本比报错更难发现。
 * 窗口内 left 取最旧、right 取最新，所以 `--limit 3` 是「最近第 3 新 → 最新」的累积 diff。
 */
function versionWindow(versions, limit) {
    const sorted = versions
        .slice()
        .sort((x, y) => Number(y.updated ?? 0) - Number(x.updated ?? 0))
    const window = sorted.slice(0, Math.min(MAX_LIMIT, Math.max(2, limit)))
    return { left: window[window.length - 1], right: window[0] }
}

/**
 * 取两个版本 → 转文本 → diff。返回纯数据，不打印，方便测试直接断言。
 *
 * @returns {Promise<{ok: true, report: object, text: string}
 *   | {ok: false, reason: string, message: string}>}
 */
export async function runDocDiff(options = {}) {
    const env = options.env ?? process.env
    const page = options.page ?? DEFAULT_PAGE
    const limit = options.limit ?? DEFAULT_LIMIT
    const context = options.context ?? DEFAULT_CONTEXT
    const maxLines = options.maxLines ?? DEFAULT_MAX_LINES
    const docID = options.doc ? String(options.doc) : null
    const leftArg = options.left ? String(options.left) : null
    const rightArg = options.right ? String(options.right) : null

    if (!docID && !(leftArg && rightArg)) {
        throw new Error('需要 --doc <docID>，或者同时给 --left <fileID> 和 --right <fileID>')
    }
    if ((leftArg && !rightArg) || (!leftArg && rightArg)) {
        throw new Error('--left 与 --right 必须成对给出')
    }

    const target = resolveTarget(env, {
        apiUrl: options.api,
        token: options.token,
        timeoutMs: options.timeout ?? DEFAULT_TIMEOUT,
    })
    const client = createClient({ base: target.base, token: target.token, timeoutMs: target.timeoutMs })

    let docMeta = { id: docID }
    let leftFile = null
    let rightFile = null

    if (docID && !leftArg) {
        const history = await client.post(HISTORY_API, { id: docID, page })
        const files = Array.isArray(history?.files) ? history.files : []
        const total = Number(history?.totalCount ?? files.length)
        const pageCount = Number(history?.pageCount ?? 1)
        if (files.length === 0) {
            return {
                ok: false,
                reason: 'no-history',
                message: `文档 ${docID} 在 repo 快照里还没有任何版本（第 ${page} 页为空）。`
                    + '\n没有历史快照就没有可对比的内容；等一次编辑/同步之后再试。',
            }
        }
        if (files.length < 2) {
            const hints = [`该文档在第 ${page} 页只有 ${files.length} 个版本，版本不足两个，无法对比。`]
            if (total > files.length) hints.push(`这一页之外还有 ${total - files.length} 个版本，可以试 --page ${page + 1}（共 ${pageCount} 页）。`)
            if (total === 1) hints.push('也可以等文档再次编辑后再来。')
            hints.push('已知两个 fileID 时可以用 --left/--right 直接指定。')
            return { ok: false, reason: 'not-enough-versions', message: hints.join('\n') }
        }
        const window = versionWindow(files, limit)
        leftFile = window.left
        rightFile = window.right
    } else {
        // --left/--right 直接指版本：--doc 只用来填元数据（可以不给）
        leftFile = { fileID: leftArg, updated: null, title: null }
        rightFile = { fileID: rightArg, updated: null, title: null }
    }

    const [leftSnap, rightSnap] = await Promise.all([
        client.post(SNAPSHOT_API, { id: leftFile.fileID }),
        client.post(SNAPSHOT_API, { id: rightFile.fileID }),
    ])

    const leftText = htmlToText(leftSnap?.content)
    const rightText = htmlToText(rightSnap?.content)
    const diff = diffLines(leftText, rightText, context)
    const clipped = truncateHunks(diff.hunks, maxLines)

    const leftSide = {
        fileID: leftFile.fileID,
        title: leftSnap?.title ?? leftFile.title ?? null,
        updated: Number(leftSnap?.updated ?? leftFile.updated ?? 0) || null,
    }
    const rightSide = {
        fileID: rightFile.fileID,
        title: rightSnap?.title ?? rightFile.title ?? null,
        updated: Number(rightSnap?.updated ?? rightFile.updated ?? 0) || null,
    }

    const report = {
        generatedAt: new Date().toISOString(),
        base: target.base,
        doc: docMeta,
        left: leftSide,
        right: rightSide,
        summary: {
            added: diff.added,
            removed: diff.removed,
            hunks: diff.hunks.length,
            truncated: clipped.truncated,
        },
        hunks: clipped.hunks,
    }

    const text = renderReport(report, { clipped, maxLines, leftText, rightText })
    return { ok: true, report, text }
}

function renderReport(report, { clipped, maxLines, leftText, rightText }) {
    const lines = ['文档历史 diff']
    lines.push(`  doc  : ${report.doc.id ?? '（未给出）'}`)
    lines.push(`  left : ${shortID(report.left.fileID)} · ${report.left.title ?? '无标题'} · ${formatTime(report.left.updated)}`)
    lines.push(`  right: ${shortID(report.right.fileID)} · ${report.right.title ?? '无标题'} · ${formatTime(report.right.updated)}`)
    lines.push(`  内核 : ${report.base}`)

    if (report.summary.hunks === 0) {
        lines.push('')
        lines.push('两个版本的文本一致，没有差异。')
        if (leftText === '' && rightText === '') lines.push('（两边都是空文档：快照存在，但正文里没有可直接对比的文字。）')
        return lines.join('\n')
    }

    lines.push(`  合计 : +${report.summary.added} -${report.summary.removed}，${report.summary.hunks} 段`)
    lines.push('')
    lines.push(...renderHunks(report.hunks))
    if (clipped.truncated) {
        lines.push('')
        lines.push(`… 已截断：还有 ${clipped.dropped} 行没有显示（--max-lines ${maxLines}）`)
    }
    return lines.join('\n')
}

const USAGE = `文档历史 diff（只读）

  node scripts/tools/doc-diff.mjs --doc <docID> [--page 1] [--limit 2]
  node scripts/tools/doc-diff.mjs --left <fileID> --right <fileID> [--doc <docID>]

  --doc <docID>      取该文档在 repo 快照里的版本（getRepoDocHistory）
  --page <n>         快照版本分页，默认 1
  --limit <n>        对比窗口大小，2–5，默认 2（= 最近两个版本）
  --left/--right     直接比两个 fileID，跳过版本列表
  --context <n>      每段上下各留几行，默认 2
  --max-lines <n>    hunks 行数上限，默认 400，超出截断并标注
  --json             输出机器可读 JSON
  --api <url>        内核地址，默认环境变量 SIYUAN_API_URL 或 http://127.0.0.1:6806
  --timeout <ms>     单次请求超时，默认 15000

只读：只调 getRepoDocHistory 与 openRepoSnapshotFile，不写任何东西。
版本不足两个 / 文档没有历史时给出提示，退出码 0。`

function positiveInt(raw, name, { min, max }) {
    const value = Number(String(raw).trim())
    if (!Number.isInteger(value)) throw new Error(`--${name} 需要一个整数，收到「${raw}」`)
    if (value < min || value > max) throw new Error(`--${name} 超出范围（${min}–${max}），收到 ${value}`)
    return value
}

/** 解析 CLI 参数；失败时抛 Error（由 main 归到退出码 2） */
export function parseArgs(argv = []) {
    const options = {
        page: DEFAULT_PAGE,
        limit: DEFAULT_LIMIT,
        context: DEFAULT_CONTEXT,
        maxLines: DEFAULT_MAX_LINES,
        json: false,
        help: false,
    }
    for (let i = 0; i < argv.length; i++) {
        const raw = String(argv[i])
        if (!raw.startsWith('--')) throw new Error(`无法识别的参数「${raw}」`)
        const eq = raw.indexOf('=')
        const name = eq === -1 ? raw.slice(2) : raw.slice(2, eq)
        const inline = eq === -1 ? undefined : raw.slice(eq + 1)
        const takeValue = () => {
            if (inline !== undefined) return inline
            const next = argv[i + 1]
            if (next === undefined) throw new Error(`--${name} 缺少取值`)
            i += 1
            return String(next)
        }
        switch (name) {
            case 'doc': options.doc = takeValue(); break
            case 'left': options.left = takeValue(); break
            case 'right': options.right = takeValue(); break
            case 'page': options.page = positiveInt(takeValue(), 'page', { min: 1, max: 10_000 }); break
            case 'limit': options.limit = positiveInt(takeValue(), 'limit', { min: 2, max: MAX_LIMIT }); break
            case 'context': options.context = positiveInt(takeValue(), 'context', { min: 0, max: 1000 }); break
            case 'max-lines': options.maxLines = positiveInt(takeValue(), 'max-lines', { min: 1, max: 100_000 }); break
            case 'timeout': options.timeout = positiveInt(takeValue(), 'timeout', { min: 1, max: 600_000 }); break
            case 'api': options.api = takeValue(); break
            case 'json': options.json = true; break
            case 'help': case 'h': options.help = true; break
            default: throw new Error(`未知参数 --${name}（--help 看用法）`)
        }
    }
    return options
}

/** `import.meta.main` 的等价判断：被 import 时不跑 CLI */
export function isMainModule() {
    const entry = process.argv[1]
    if (!entry) return false
    const self = import.meta.url
    try {
        if (self === pathToFileURL(entry).href) return true
        const selfPath = resolvePath(fileURLToPath(self))
        const entryPath = resolvePath(entry)
        // Windows 上盘符大小写 / 短路径会让字符串比较假失败
        return process.platform === 'win32'
            ? selfPath.toLowerCase() === entryPath.toLowerCase()
            : selfPath === entryPath
    } catch {
        return false
    }
}

export async function main(argv = process.argv.slice(2)) {
    let options
    try {
        options = parseArgs(argv)
    } catch (error) {
        console.error(`doc-diff: ${error.message}`)
        process.exitCode = 2
        return
    }
    if (options.help) {
        console.log(USAGE)
        return
    }
    try {
        const result = await runDocDiff(options)
        if (!result.ok) {
            // 版本不足两个不是错误：用户问的是一个合理问题，只是没有答案
            console.log(result.message)
            return
        }
        console.log(options.json ? JSON.stringify(result.report, null, 2) : result.text)
    } catch (error) {
        const code = error instanceof KernelError && error.code !== undefined ? `（${error.code}）` : ''
        console.error(`doc-diff: ${error?.message ?? error}${code}`)
        process.exitCode = 1
    }
}

if (isMainModule()) await main()
