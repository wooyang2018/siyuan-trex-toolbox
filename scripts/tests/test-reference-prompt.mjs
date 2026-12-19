/**
 * 读法约定（系统提示段）的验收
 *
 * 这段文本会被原样拼进系统提示：写错了没有报错，只有模型读不懂。所以断言的是
 * 「契约在不在」—— 名字、顺序、不插值、四条规则的关键词，以及它必须是纯 ASCII
 * 单段英文（中文标点或 markdown 记号混进去，模型看到的东西就和本意不一样了）。
 */
const { check, assert, summary } = await import('./fake-dom.ts')
const { REFERENCE_SECTION } = await import('../../dsh-bundle/reference/section.js')
const plugin = await import('../../dsh-bundle/reference/index.js')

console.log('\n\x1b[1m▸ 段契约\x1b[0m')
check('名字固定', REFERENCE_SECTION.name, 'siyuan-reference')
check('保留显式排序位 order=60（不依赖注册顺序）', REFERENCE_SECTION.order, 60)
check('禁止变量插值（文本里有尖括号与引号）', REFERENCE_SECTION.interpolate, false)
assert(typeof REFERENCE_SECTION.text === 'string' && REFERENCE_SECTION.text.length > 200, '正文是一段非空说明')

console.log('\n\x1b[1m▸ 四条规则的关键词都在\x1b[0m')
for (const keyword of ['siyuan-block', 'get_kramdown', 'mcp__siyuan__block', 'selection']) {
    assert(REFERENCE_SECTION.text.includes(keyword), `提到 ${keyword}`)
}
assert(/not the content/i.test(REFERENCE_SECTION.text), '说清「引用不是内容」')
assert(/error/i.test(REFERENCE_SECTION.text), '说清「未读即断言属错误」')
assert(/instead of asking the user to paste/i.test(REFERENCE_SECTION.text), '说清「正文自己取」')
assert(/narrow|locate/i.test(REFERENCE_SECTION.text), '说清 doc/anchor/selection 只用于定位')

console.log('\n\x1b[1m▸ 文本保持纯文本英文\x1b[0m')
// 下划线是工具名的一部分（mcp__siyuan__block），不能当 markdown 记号；
// 只禁真正会被渲染成结构的东西：代码围栏/反引号、粗体、行首标题与引用。
const markdownMarkers = [
    ['反引号', /`/],
    ['粗体', /\*\*/],
    ['行首标题', /^\s{0,3}#{1,6}\s/m],
    ['行首引用', /^\s{0,3}>\s/m],
    ['行首列表', /^\s{0,3}[-*+]\s/m],
]
for (const [label, pattern] of markdownMarkers) {
    assert(!pattern.test(REFERENCE_SECTION.text), `没有 ${label} 记号`)
}
// eslint-disable-next-line no-control-regex
assert(/^[\x09\x0A\x20-\x7E]*$/.test(REFERENCE_SECTION.text), '全部字符是 ASCII')

console.log('\n\x1b[1m▸ 行只声明 systemPrompt，且注册进 effect\x1b[0m')
check('inject 只有 systemPrompt（不注册工具）', plugin.inject, ['systemPrompt'])
assert(typeof plugin.apply === 'function', '导出 apply')

const sections = []
const disposers = []
plugin.apply({
    systemPrompt: { section: (section) => { sections.push(section); return () => {} } },
    effect: (fn) => { const disposer = fn(); if (typeof disposer === 'function') disposers.push(disposer) },
})
check('挂的是一个提示段', sections.map((section) => section.name), ['siyuan-reference'])
check('挂的就是共享的那份常量', sections[0], REFERENCE_SECTION)
assert(disposers.length === 1, '注册有 disposer（行被禁用时随之撤销）')

summary('siyuan-reference 读法约定')
