/**
 * 拖块 meta 引用的验收测试
 *
 * 拖整块进 DSH 输入框时只插一行 `<siyuan-block … />`，正文由 DSH 自己按 ID 取。
 * 这里的每条断言都对应一个会让 DSH「解析不出来 / 拿到空引用」的具体错误：
 * 属性值没转义、缺字段留下空属性、锚文本把整块文字搬过来、模板里没有 {id}。
 */
import { check, assert, summary } from './fake-dom.ts';

const payload = await import('../../src/func/dsh-bridge/block-payload.ts');
const {
    readBlockMeta,
    formatBlockReference,
    normalizeBlockType,
    escapeAttribute,
    DEFAULT_BLOCK_REF_TEMPLATE,
    MAX_ANCHOR_CHARS,
} = payload;

const ID = '20231201120000-abcdefg';
const DOC = '20231201000000-xyz1234';

/** 假元素：只提供 readBlockMeta 需要的两个成员 */
const element = (attrs: Record<string, string>, text = '') => ({
    getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
    textContent: text,
});

console.log('\n\x1b[1m▸ 从 DOM 读 meta\x1b[0m');
{
    const paragraph = readBlockMeta(element({ 'data-node-id': ID, 'data-type': 'NodeParagraph' }, '  第一段\n正文  '), DOC);
    check('块 ID', paragraph.id, ID);
    check('类型归一化', paragraph.type, 'paragraph');
    check('文档 ID', paragraph.doc, DOC);
    check('锚文本折叠空白', paragraph.anchor, '第一段 正文');

    const heading = readBlockMeta(element({ 'data-node-id': ID, 'data-type': 'NodeHeading', 'data-subtype': 'h2' }, '小节标题'));
    check('标题带级别', heading.type, 'heading h2');
    check('没传 doc 时为空', heading.doc, '');

    const image = readBlockMeta(element({ 'data-node-id': ID, 'data-type': 'NodeImage' }, ''));
    check('图片类型', image.type, 'image');
    check('图片没有锚文本', image.anchor, '');

    check('没有块 ID', readBlockMeta(element({ 'data-type': 'NodeParagraph' }, 'x')), null);
    check('块 ID 形状不对', readBlockMeta(element({ 'data-node-id': 'not-an-id' }, 'x')), null);
    check('元素为空', readBlockMeta(null), null);
    check('传入的 doc 不是块 ID 时忽略', readBlockMeta(element({ 'data-node-id': ID }, 'x'), 'garbage').doc, '');
}

console.log('\n\x1b[1m▸ 类型归一化\x1b[0m');
{
    check('段落', normalizeBlockType('NodeParagraph'), 'paragraph');
    check('列表', normalizeBlockType('NodeList'), 'list');
    check('待办列表项', normalizeBlockType('NodeListItem'), 'list-item');
    check('代码块', normalizeBlockType('NodeCodeBlock', 'js'), 'code');
    check('数据库', normalizeBlockType('NodeAttributeView'), 'database');
    check('空类型', normalizeBlockType(''), 'block');
    check('未知类型去前缀小写', normalizeBlockType('NodeKramdownHint'), 'kramdownhint');
    check('标题缺级别', normalizeBlockType('NodeHeading'), 'heading');
}

console.log('\n\x1b[1m▸ 锚文本截断\x1b[0m');
{
    const meta = readBlockMeta(element({ 'data-node-id': ID, 'data-type': 'NodeParagraph' }, 'a'.repeat(60)));
    assert(Array.from(meta.anchor).length === MAX_ANCHOR_CHARS, '截断到上限');
    assert(meta.anchor.endsWith('…'), '用省略号收尾');
    check('不截断时原样保留', readBlockMeta(element({ 'data-node-id': ID }, '短文本')).anchor, '短文本');
}

console.log('\n\x1b[1m▸ 默认模板\x1b[0m');
{
    const meta = { id: ID, type: 'paragraph', doc: DOC, anchor: '小节标题' };
    const line = formatBlockReference(meta);
    check('默认模板', line,
        `<siyuan-block id="${ID}" type="paragraph" doc="${DOC}" anchor="小节标题" />`);
    check('默认模板是导出常量', DEFAULT_BLOCK_REF_TEMPLATE.includes('{id}'), true);

    const bare = formatBlockReference({ id: ID, type: 'image', doc: '', anchor: '' });
    check('缺 doc / anchor 时整段属性省略', bare, `<siyuan-block id="${ID}" type="image" />`);

    check('没有 id 就不生成引用', formatBlockReference(null), '');
    check('空模板回退默认', formatBlockReference(meta, '   '), formatBlockReference(meta));
    check('模板里没有 {id} 也回退默认', formatBlockReference(meta, '{type}'), formatBlockReference(meta));
}

console.log('\n\x1b[1m▸ 自定义模板与转义\x1b[0m');
{
    const meta = { id: ID, type: 'heading h2', doc: DOC, anchor: '标题' };
    check('自定义模板', formatBlockReference(meta, '@block:{id} [{type}] doc:{doc}'),
        `@block:${ID} [heading h2] doc:${DOC}`);

    const risky = { id: ID, type: 'paragraph', doc: DOC, anchor: 'a<b>&"c' };
    const line = formatBlockReference(risky);
    assert(line.includes('a&lt;b&gt;&amp;&quot;c'), '属性值已转义');
    assert(!line.includes('a<b>'), '没有裸的小于号漏出来');

    check('转义函数', escapeAttribute('<x> & "y"'), '&lt;x&gt; &amp; &quot;y&quot;');
}

console.log('\n\x1b[1m▸ 整条链路：拖元素 → 插入文本\x1b[0m');
{
    const el = element({ 'data-node-id': ID, 'data-type': 'NodeHeading', 'data-subtype': 'h3' }, '背景');
    const text = formatBlockReference(readBlockMeta(el, DOC));
    check('端到端', text, `<siyuan-block id="${ID}" type="heading h3" doc="${DOC}" anchor="背景" />`);
}

summary('拖块 meta 引用');
