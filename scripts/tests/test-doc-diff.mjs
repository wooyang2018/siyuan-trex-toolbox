/**
 * doc-diff 的验收
 *
 * 三层各测一类会「静默骗人」的点：
 *   1. `htmlToText` —— 转错了就把属性噪音当正文，diff 全是假改动；
 *   2. `diffLines` —— LCS 写错了会漏行、把改动塞进错的行号，或者上下文边界差一行；
 *   3. `runDocDiff` —— 端到端要证明「取哪两个版本」「只发了只读请求」「版本不足不是错误」。
 *
 * 集成用 `fake-kernel.mjs`：真 HTTP、真 JSON 信封，只是把内核换成本地服务，
 * 这样断言可以精确到「发了哪个端点、body 对不对」，而不是只看输出像不像。
 */
const { check, assert, summary } = await import('./fake-dom.ts')
const { startFakeKernel } = await import('./fake-kernel.mjs')
const { htmlToText, decodeEntities, diffLines, truncateHunks, parseArgs, runDocDiff, main } =
    await import('../tools/doc-diff.mjs')
const { KernelError } = await import('../tools/lib/siyuan-http.mjs')

// =====================================================================
// htmlToText
// =====================================================================
console.log('\n\x1b[1m▸ htmlToText：块级断行\x1b[0m')
{
    check('嵌套 div 各自成行', htmlToText('<div class="p"><div>a</div><div>b</div></div>'), 'a\nb')
    check('块级标签换成空行不是粘行', htmlToText('<p>一</p><p>二</p>'), '一\n二')
    check('<br> 断行', htmlToText('<div>甲<br>乙</div>'), '甲\n乙')
    check('列表项各自成行', htmlToText('<ul><li>甲</li><li>乙</li></ul>'), '甲\n乙')
    check('纯文本原样', htmlToText('没有标签'), '没有标签')
    check('空串', htmlToText(''), '')
    check('非字符串', htmlToText(null), '')
    check('行内标签不留空格', htmlToText('<div>甲<b>乙</b>丙</div>'), '甲乙丙')
}

console.log('\n\x1b[1m▸ htmlToText：实体\x1b[0m')
{
    check('六个基础实体',
        htmlToText('&amp; &lt; &gt; &quot; &#39; &nbsp;X'),
        '& < > " \' X')
    check('十进制实体', htmlToText('A&#65;B'), 'AAB')
    check('十六进制实体', htmlToText('A&#x41;B'), 'AAB')
    check('常见印刷符号', decodeEntities('&hellip;&mdash;&ldquo;引&rdquo;'), '…—“引”')
    check('未知实体原样保留', decodeEntities('&foo; &bar'), '&foo; &bar')
    check('单趟解码不再往下解一层', decodeEntities('&amp;lt;'), '&lt;')
    check('非法码点不炸', decodeEntities('&#x110000;'), '&#x110000;')
    check('实体先解码再断行，&lt;div&gt; 不会被当标签删掉',
        htmlToText('<div>看这里 &lt;div&gt; 不是标签</div>'), '看这里 <div> 不是标签')
}

console.log('\n\x1b[1m▸ htmlToText：script/style 与空白\x1b[0m')
{
    check('script 内容不算正文',
        htmlToText('<div>甲</div><script>var evil = 1</script><div>乙</div>'), '甲\n乙')
    check('style 内容不算正文',
        htmlToText('<style>.p { color: red }</style><div>甲</div>'), '甲')
    check('未闭合 script 也吃掉',
        htmlToText('<div>甲</div><script>var tail = 1'), '甲')
    check('HTML 注释不算正文',
        htmlToText('<div>甲<!-- 备注 -->乙</div>'), '甲乙')
    check('连续空块压缩掉',
        htmlToText('<div>甲</div><div><br></div><div></div><div>乙</div>'), '甲\n乙')
    check('源码缩进与空行不当内容',
        htmlToText('<div>\n   甲  乙 \n</div>\n\n<div>丙</div>'), '甲 乙\n丙')
    check('首尾空行不留', htmlToText('<div></div><div>甲</div><div><br></div>'), '甲')
    check('全空结果为空串', htmlToText('<div class="protyle-attr">\u200b</div>'), '')
}

console.log('\n\x1b[1m▸ htmlToText：思源快照的真实噪音\x1b[0m')
{
    const paragraph = (nodeId, text) => `<div data-node-id="${nodeId}" data-node-index="1" `
        + `data-type="NodeParagraph" class="p" updated="${nodeId}">`
        + `<div contenteditable="false" spellcheck="false">${text}</div>`
        + '<div class="protyle-attr" contenteditable="false">\u200b</div></div>'
    const left = paragraph('20261201225816-aaa', '同一段文字')
    const right = paragraph('20261201225816-zzz', '同一段文字')
    check('node-id / updated 属性不同，文本相同 → 文本也相同', htmlToText(right), htmlToText(left))
    check('文本内容正确', htmlToText(left), '同一段文字')
}

// =====================================================================
// diffLines
// =====================================================================
const render = (hunks) => hunks.map((hunk) => [
    hunk.header,
    ...hunk.lines.map((line) => ({ context: ' ', add: '+', remove: '-' })[line.type] + line.text),
]).flat()

console.log('\n\x1b[1m▸ diffLines：四种基本形态\x1b[0m')
{
    const add = diffLines('a\nb', 'a\nx\nb')
    check('纯增：段头', render(add.hunks), ['@@ -1,2 +1,3 @@', ' a', '+x', ' b'])
    check('纯增：计数', [add.added, add.removed], [1, 0])

    const del = diffLines('a\nx\nb', 'a\nb')
    check('纯删：段头', render(del.hunks), ['@@ -1,3 +1,2 @@', ' a', '-x', ' b'])
    check('纯删：计数', [del.added, del.removed], [0, 1])

    const mod = diffLines('a\nb\nc', 'a\nB\nc')
    check('修改：删在前加在后', render(mod.hunks), ['@@ -1,3 +1,3 @@', ' a', '-b', '+B', ' c'])
    check('修改：计数', [mod.added, mod.removed], [1, 1])

    const same = diffLines('a\nb\nc', 'a\nb\nc')
    check('无变化：没有段', same.hunks, [])
    check('无变化：计数为零', [same.added, same.removed], [0, 0])

    const fromEmpty = diffLines('', 'x\ny')
    check('空文件插入：行号从 0,0 起', render(fromEmpty.hunks), ['@@ -0,0 +1,2 @@', '+x', '+y'])
    const toEmpty = diffLines('x', '')
    check('清空文件：新侧是 0,0', render(toEmpty.hunks), ['@@ -1,1 +0,0 @@', '-x'])
}

console.log('\n\x1b[1m▸ diffLines：context 边界\x1b[0m')
{
    // 改动在旧文件第 2 行与第 5 行，中间隔着 2 行上下文（3、4）
    const left = '1\n2\n3\n4\n5\n6\n7'
    const right = '1\nX\n3\n4\nY\n6\n7'

    const ctx0 = diffLines(left, right, 0)
    check('context=0 各段只含改动行',
        ctx0.hunks.map((hunk) => hunk.lines.length), [1, 1, 1, 1])

    const ctx1 = diffLines(left, right, 1)
    check('context=1：间隙 2 行 = 2*ctx，仍分成两段',
        ctx1.hunks.map((hunk) => hunk.header), ['@@ -1,3 +1,3 @@', '@@ -4,3 +4,3 @@'])

    const ctx2 = diffLines(left, right, 2)
    check('context=2：间隙并进同一段',
        ctx2.hunks.map((hunk) => hunk.header), ['@@ -1,7 +1,7 @@'])
    check('context=2：上下文各留 2 行', ctx2.hunks[0].lines.length, 9)

    // 头部截断：第一段拿不到那么多上下文时不能出现负行号
    const head = diffLines('a\nb\nc\nd', 'A\nb\nc\nd', 3)
    check('头部上下文不越界', head.hunks[0].header, '@@ -1,4 +1,4 @@')
}

console.log('\n\x1b[1m▸ diffLines：长文档与截断\x1b[0m')
{
    const lines = Array.from({ length: 120 }, (_, i) => `line-${i}`)
    const changed = lines.slice()
    for (const i of [3, 40, 41, 77, 119]) changed[i] = `changed-${i}`
    const big = diffLines(lines.join('\n'), changed.join('\n'))
    check('120 行里改 5 行：计数正确', [big.added, big.removed], [5, 5])
    const covered = new Set()
    for (const hunk of big.hunks) for (const line of hunk.lines) if (line.type !== 'context') covered.add(line.text)
    check('每处改动都出现在某段里', covered.size, 10)

    const clipped = truncateHunks(big.hunks, 6)
    check('预算够开头 6 行', clipped.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0), 6)
    check('截断被标注', clipped.truncated, true)
    check('丢掉多少行可说明', clipped.dropped, big.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0) - 6)

    const roomy = truncateHunks(big.hunks, 10_000)
    check('预算够时不截断', roomy.truncated, false)
    check('预算够时一行不少', roomy.dropped, 0)
}

// =====================================================================
// parseArgs
// =====================================================================
console.log('\n\x1b[1m▸ parseArgs\x1b[0m')
{
    const parsed = parseArgs(['--doc', 'd1', '--limit', '3', '--context', '0', '--json'])
    check('默认 page', parsed.page, 1)
    check('默认 maxLines', parsed.maxLines, 400)
    check('取值生效', [parsed.doc, parsed.limit, parsed.context, parsed.json], ['d1', 3, 0, true])
    check('--max-lines=10 内联形式', parseArgs(['--max-lines=10']).maxLines, 10)
    check('--api 覆盖', parseArgs(['--api', 'http://x:1']).api, 'http://x:1')

    const fails = (argv) => {
        try { parseArgs(argv); return null } catch (error) { return error.message }
    }
    assert(Boolean(fails(['--nope'])), '未知参数报错')
    assert(/缺少取值/.test(fails(['--doc'])) ?? false, '--doc 缺值报错')
    assert(Boolean(fails(['--limit', '9'])), '--limit 超上限报错')
    assert(Boolean(fails(['--limit', '1'])), '--limit 不足两个版本报错')
    assert(Boolean(fails(['--context', 'x'])), '--context 非整数报错')
    assert(Boolean(fails(['doc-only'])), '裸参数报错')
}

// =====================================================================
// 集成：假内核跑完整 --doc 流程
// =====================================================================
/** 造一份「像思源快照」的 content：块里带 node-id、updated 与 protyle-attr 零宽占位 */
const block = (nodeId, text) => `<div data-node-id="${nodeId}" data-node-index="1" `
    + `data-type="NodeParagraph" class="p" updated="${nodeId}">`
    + `<div contenteditable="false" spellcheck="false">${text}</div>`
    + '<div class="protyle-attr" contenteditable="false">\u200b</div></div>'

const SNAPSHOTS = {
    'file-v1': { title: '草稿', updated: 1_700_000_000_000, content: block('n1', '第一段') },
    'file-v2': {
        title: '草稿',
        updated: 1_700_000_100_000,
        content: block('n1', '第一段') + block('n2', '第二段：初稿'),
    },
    'file-v3': {
        title: '发布稿',
        updated: 1_700_000_200_000,
        content: block('n1', '第一段') + block('n3', '第二段：定稿') + block('n4', '新增的第三段'),
    },
}

/** 版本表故意按「新 → 旧」给，另外再给一份乱序的，验证脚本自己排序 */
const historyFiles = (order) => order.map(([fileID]) => ({
    fileID,
    indexID: `index-${fileID}`,
    title: SNAPSHOTS[fileID].title,
    hSize: '1 kB',
    updated: SNAPSHOTS[fileID].updated,
    snapshots: [],
}))

async function withKernel({ order, ids = null, totalCount }, fn) {
    const kernel = await startFakeKernel()
    try {
        const files = ids ?? historyFiles(order)
        kernel.answer('/api/repo/getRepoDocHistory', () => ({
            code: 0,
            data: { files, pageCount: 1, totalCount: totalCount ?? files.length },
        }))
        kernel.answer('/api/repo/openRepoSnapshotFile', (body) => {
            const snapshot = SNAPSHOTS[body?.id]
            if (!snapshot) return { code: -1, msg: `no such file ${body?.id}` }
            return { code: 0, data: snapshot }
        })
        return await fn({ kernel, api: kernel.url })
    } finally {
        await kernel.close()
    }
}

const READ_ONLY_CALLS = ['/api/repo/getRepoDocHistory', '/api/repo/openRepoSnapshotFile']

console.log('\n\x1b[1m▸ 集成：--doc 取最近两个版本\x1b[0m')
await withKernel({ order: [['file-v3'], ['file-v2'], ['file-v1']] }, async ({ kernel, api }) => {
    const result = await runDocDiff({ doc: 'doc-1', api, env: {} })
    check('成功返回', result.ok, true)
    const report = result.report

    check('doc 带 id', report.doc, { id: 'doc-1' })
    check('base 是内核地址', report.base, api)
    check('left 取第二新的版本', report.left.fileID, 'file-v2')
    check('right 取最新版本', report.right.fileID, 'file-v3')
    check('left 用快照标题', report.left.title, '草稿')
    check('right 用快照标题', report.right.title, '发布稿')
    check('updated 是毫秒时间戳', report.right.updated, 1_700_000_200_000)
    check('summary 计数', report.summary, { added: 2, removed: 1, hunks: 1, truncated: false })

    check('hunk 段头', report.hunks[0].header, '@@ -1,2 +1,3 @@')
    check('hunk 行类型', report.hunks[0].lines.map((line) => line.type),
        ['context', 'remove', 'add', 'add'])
    check('hunk 行文本', report.hunks[0].lines.map((line) => line.text),
        ['第一段', '第二段：初稿', '第二段：定稿', '新增的第三段'])
    check('顶层字段齐全',
        Object.keys(report),
        ['generatedAt', 'base', 'doc', 'left', 'right', 'summary', 'hunks'])
    assert(!Number.isNaN(Date.parse(report.generatedAt)), 'generatedAt 是能被解析的时间戳')

    // 只读：两个端点是白名单里的，一个写端点都没碰
    check('共发了 3 个请求（1 列表 + 2 快照）', kernel.calls.length, 3)
    assert(kernel.calls.every((call) => READ_ONLY_CALLS.includes(call.api)),
        '只调了 getRepoDocHistory 与 openRepoSnapshotFile')
    check('列表请求带文档 ID', kernel.calls[0].body, { id: 'doc-1', page: 1 })
    check('快照请求按 fileID 取', kernel.calls.slice(1).map((call) => call.body.id), ['file-v2', 'file-v3'])

    // 人读输出：有段头、有 +/- 前缀、有合计
    const text = result.text.split('\n')
    check('人读输出首行', text[0], '文档历史 diff')
    check('人读输出含段头', text.includes('@@ -1,2 +1,3 @@'), true)
    check('人读输出含加行', text.includes('+第二段：定稿'), true)
    check('人读输出含删行', text.includes('-第二段：初稿'), true)
    check('人读输出含合计', text.includes('  合计 : +2 -1，1 段'), true)
})

console.log('\n\x1b[1m▸ 集成：版本表顺序不被信任\x1b[0m')
await withKernel({ order: [['file-v2'], ['file-v3'], ['file-v1']] }, async ({ api }) => {
    const report = (await runDocDiff({ doc: 'doc-1', api, env: {} })).report
    check('乱序输入仍取最新为 right', report.right.fileID, 'file-v3')
    check('乱序输入仍取第二新为 left', report.left.fileID, 'file-v2')
})

console.log('\n\x1b[1m▸ 集成：--limit 是累积窗口\x1b[0m')
await withKernel({ order: [['file-v3'], ['file-v2'], ['file-v1']] }, async ({ api }) => {
    const report = (await runDocDiff({ doc: 'doc-1', api, env: {}, limit: 3 })).report
    check('limit=3 时 left 取窗口内最旧', report.left.fileID, 'file-v1')
    check('limit=3 时 right 仍是最新', report.right.fileID, 'file-v3')
})

console.log('\n\x1b[1m▸ 集成：--left/--right 跳过版本列表\x1b[0m')
await withKernel({ order: [['file-v3'], ['file-v2'], ['file-v1']] }, async ({ kernel, api }) => {
    const result = await runDocDiff({ left: 'file-v1', right: 'file-v3', api, env: {} })
    check('成功返回', result.ok, true)
    check('没有调 getRepoDocHistory',
        kernel.calls.some((call) => call.api === '/api/repo/getRepoDocHistory'), false)
    check('只调了两次快照', kernel.calls.length, 2)
    check('doc.id 缺省为 null', result.report.doc.id, null)
    check('空版本 → 有内容：只有新增没有删除', result.report.summary.removed, 0)
})

console.log('\n\x1b[1m▸ 集成：版本不足不是错误\x1b[0m')
await withKernel({ order: [['file-v3']], totalCount: 4 }, async ({ kernel, api }) => {
    const result = await runDocDiff({ doc: 'doc-1', api, env: {} })
    check('ok 为 false', result.ok, false)
    check('原因是版本不足', result.reason, 'not-enough-versions')
    assert(/版本不足两个/.test(result.message), '提示说明版本不足两个')
    assert(/--page/.test(result.message), '还有别的页时提示 --page')
    check('不足两个版本就不去取快照', kernel.calls.length, 1)
})

await withKernel({ order: [], ids: [] }, async ({ api }) => {
    const result = await runDocDiff({ doc: 'doc-1', api, env: {} })
    check('空历史有独立原因', result.reason, 'no-history')
    assert(/还没有任何版本/.test(result.message), '提示文档还没有快照')
})

console.log('\n\x1b[1m▸ 集成：内核报错原样冒出来\x1b[0m')
await withKernel({ order: [['file-v3']] }, async ({ kernel, api }) => {
    kernel.fail('/api/repo/getRepoDocHistory', { code: 3, msg: 'index not found' })
    let failed = null
    try { await runDocDiff({ doc: 'missing', api, env: {} }) } catch (error) { failed = error }
    assert(failed instanceof KernelError, '抛的是 KernelError 而不是「没有历史」')
    check('内核错误码带出来', failed?.code, 3)
})

console.log('\n\x1b[1m▸ 集成：截断与「没有差异」\x1b[0m')
{
    const same = { 'file-a': { title: '甲', updated: 1, content: block('n1', '同一段') },
        'file-b': { title: '甲', updated: 2, content: block('n9', '同一段') } }
    Object.assign(SNAPSHOTS, same)
    await withKernel({ order: [['file-b'], ['file-a']] }, async ({ api }) => {
        const result = await runDocDiff({ doc: 'doc-1', api, env: {} })
        check('文本相同：没有 hunk', result.report.summary.hunks, 0)
        check('文本相同：计数为零', [result.report.summary.added, result.report.summary.removed], [0, 0])
        assert(/没有差异/.test(result.text), '人读输出说明没有差异')
    })

    await withKernel({ order: [['file-v3'], ['file-v2'], ['file-v1']] }, async ({ api }) => {
        const report = (await runDocDiff({ doc: 'doc-1', api, env: {}, maxLines: 1 })).report
        check('maxLines 生效：只留 1 行', report.summary.truncated, true)
        check('截断后 lines 总数为 1',
            report.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0), 1)
        check('截断不改完整计数', report.summary.added, 2)
    })
}

console.log('\n\x1b[1m▸ 集成：CLI 的退出码与提示\x1b[0m')
{
    /** 把 console 的输出接住，免得 CLI 提示混进测试日志 */
    const capture = async (fn) => {
        const logs = []
        const log = console.log
        const error = console.error
        console.log = (...args) => logs.push(args.join(' '))
        console.error = (...args) => logs.push(args.join(' '))
        const before = process.exitCode
        try {
            await fn()
            return { logs, exitCode: process.exitCode, before }
        } finally {
            console.log = log
            console.error = error
        }
    }

    const bad = await capture(() => main(['--limit', '9']))
    check('参数错误退出码 2', bad.exitCode, 2)
    assert(/doc-diff: --limit/.test(bad.logs.join('\n')), '参数错误打到 stderr 且带前缀')

    process.exitCode = undefined
    await withKernel({ order: [['file-v3']], totalCount: 1 }, async ({ api }) => {
        const single = await capture(() => main(['--doc', 'doc-1', '--api', api]))
        assert(/版本不足两个/.test(single.logs.join('\n')), '单版本文档打印可读提示')
        check('单版本文档退出码不是错误', [single.exitCode, process.exitCode], [undefined, undefined])
    })

    process.exitCode = undefined
    await withKernel({ order: [['file-v3'], ['file-v2']] }, async ({ api }) => {
        const json = await capture(() => main(['--doc', 'doc-1', '--api', api, '--json']))
        const parsed = JSON.parse(json.logs.join('\n'))
        check('--json 输出可被 JSON.parse', parsed.summary.hunks, 1)
        assert(Array.isArray(parsed.hunks), '--json 带 hunks 数组')
    })
}

summary('文档历史 diff')
