/**
 * 拖拽负载判定的验收测试
 *
 * 从思源往 DSH 输入框拖东西有两种意图：拖选中的文字（只发选区）和拖整块
 * （发整块 Markdown）。判定必须保守 —— 拿别处残留的选区去污染用户内容，
 * 比多取一次块内容糟糕得多。
 */
import { assert, check, summary } from './fake-dom.ts';

const { captureSelectedText, selectionOffsets } = await import('../../src/func/dsh-bridge/drag-payload.ts');

const target = { name: 'paragraph' };

function selection(options: { collapsed?: boolean; ranges?: number; text?: string; intersects?: boolean } = {}) {
    const { collapsed = false, ranges = 1, text = '选中的文字', intersects = true } = options;
    return {
        isCollapsed: collapsed,
        rangeCount: ranges,
        toString: () => text,
        getRangeAt: () => ({ intersectsNode: () => intersects }),
    };
}

console.log('\n\x1b[1m▸ 选区与拖动目标相交 → 取选区\x1b[0m');
check('返回选中文本', captureSelectedText(selection(), target), '选中的文字');

console.log('\n\x1b[1m▸ 选区与目标不相交 → 空（宁可当拖块）\x1b[0m');
check('返回空串', captureSelectedText(selection({ intersects: false }), target), '');

console.log('\n\x1b[1m▸ 折叠选区（只是光标）→ 空\x1b[0m');
check('返回空串', captureSelectedText(selection({ collapsed: true }), target), '');

console.log('\n\x1b[1m▸ 没有 range → 空\x1b[0m');
check('返回空串', captureSelectedText(selection({ ranges: 0 }), target), '');

console.log('\n\x1b[1m▸ 没有 selection / 没有 target → 空\x1b[0m');
check('selection 为 null', captureSelectedText(null, target), '');
check('target 为 null', captureSelectedText(selection(), null), '');

console.log('\n\x1b[1m▸ 选区只有空白 → 空\x1b[0m');
check('返回空串', captureSelectedText(selection({ text: '   \n  ' }), target), '');

console.log('\n\x1b[1m▸ 取不到 intersectsNode 时退化为「只用非空选区」\x1b[0m');
{
    const noIntersect = {
        isCollapsed: false,
        rangeCount: 1,
        toString: () => '退化路径',
        getRangeAt: () => ({}),
    };
    check('仍返回文本', captureSelectedText(noIntersect, target), '退化路径');
}

console.log('\n\x1b[1m▸ 抛异常时安全返回空\x1b[0m');
{
    const throwing = {
        isCollapsed: false,
        rangeCount: 1,
        toString: () => '不该出现',
        getRangeAt: () => { throw new Error('boom'); },
    };
    check('返回空串', captureSelectedText(throwing, target), '');
}

// =====================================================================
// 拖块时走 meta 引用：drop 时的两种意图必须能被区分
// =====================================================================
console.log('\n\x1b[1m▸ 选区为空 → 当作拖块，交给 meta 引用\x1b[0m');
{
    const { readBlockMeta, formatBlockReference } = await import('../../src/func/dsh-bridge/block-payload.ts');
    const blockEl = {
        getAttribute: (name: string) => ({
            'data-node-id': '20231201120000-abcdefg',
            'data-type': 'NodeParagraph',
        }[name] ?? null),
        textContent: '一段正文',
    };
    const collapsed = { isCollapsed: true, rangeCount: 1, toString: () => '', getRangeAt: () => ({}) };
    check('没有选中文字', captureSelectedText(collapsed, blockEl), '');
    check('于是插入的是引用而不是正文',
        formatBlockReference(readBlockMeta(blockEl, '')),
        '<siyuan-block id="20231201120000-abcdefg" type="paragraph" anchor="一段正文" />');
}

// =====================================================================
// 选区偏移：告诉 DSH「这段字在块里的第几个到第几个字符」
//
// 替身只建模真代码用到的两种边界组合（同一文本节点内、块首→文本节点某处），
// 其余组合直接抛错，避免替身「看起来通过了」而真浏览器行为不同。
// =====================================================================

interface FakeTextNode {
    nodeType: number;
    data: string;
    parentElement: any;
}

/** 假块：文本放在唯一一个文本节点里，contains 忠实反映「选区是否落在这块内」 */
function fakeBlock(text: string) {
    const blockEl: any = {
        tagName: 'DIV',
        textContent: text,
        getAttribute: (name: string) => ({ 'data-node-id': '20231201120000-abcdefg', 'data-type': 'NodeParagraph' }[name] ?? null),
        contains: (node: any) => node === blockEl || node === textNode,
    };
    const textNode: FakeTextNode = { nodeType: 3, data: text, parentElement: blockEl };
    blockEl.textNode = textNode;
    return blockEl;
}

/** 假 range：偏移按 UTF-16 单元记（浏览器语义），码点换算交给被测函数 */
function fakeRange(block: any, startNode: any, startOffset: number, endNode: any, endOffset: number): any {
    const textOf = (node: any) => (node === block ? String(block.textContent) : String(node?.data ?? ''));
    const range: any = {
        startContainer: startNode, startOffset, endContainer: endNode, endOffset,
        cloneRange: () => fakeRange(block, range.startContainer, range.startOffset, range.endContainer, range.endOffset),
        setStart: (node: any, offset: number) => { range.startContainer = node; range.startOffset = offset; },
        setEnd: (node: any, offset: number) => { range.endContainer = node; range.endOffset = offset; },
        toString: () => {
            if (range.startContainer === range.endContainer) {
                return textOf(range.startContainer).slice(range.startOffset, range.endOffset);
            }
            if (range.startContainer === block) {
                return textOf(range.endContainer).slice(0, range.endOffset);
            }
            throw new Error('fake range: 未建模的边界组合');
        },
    };
    return range;
}

function selectionOf(range: any, text: string) {
    return { isCollapsed: false, rangeCount: 1, toString: () => text, getRangeAt: () => range };
}

console.log('\n\x1b[1m▸ 选区完整落在一个块内 → 返回「起-止」\x1b[0m');
{
    const block = fakeBlock('hello world foo');
    // [6, 11) = "world"
    const range = fakeRange(block, block.textNode, 6, block.textNode, 11);
    check('单块内 ASCII', selectionOffsets(selectionOf(range, 'world'), block), '6-11');
}

console.log('\n\x1b[1m▸ 偏移按码点计（emoji 不能算成 2）\x1b[0m');
{
    const block = fakeBlock('😀 abc');
    // "abc" 在 UTF-16 里是 [3, 6)，但前面只有 2 个码点
    const range = fakeRange(block, block.textNode, 3, block.textNode, 6);
    check('前面的 emoji 只算 1 个字符', selectionOffsets(selectionOf(range, 'abc'), block), '2-5');
}

console.log('\n\x1b[1m▸ 跨块 → 空（偏移以单块文本为基准，跨块没有意义）\x1b[0m');
{
    const blockA = fakeBlock('第一块');
    const blockB = fakeBlock('第二块');
    const range = fakeRange(blockA, blockA.textNode, 1, blockB.textNode, 2);
    check('选区终点在另一块', selectionOffsets(selectionOf(range, '一块第二'), blockA), '');
}

console.log('\n\x1b[1m▸ 无选区 / 拿不到 → 空\x1b[0m');
{
    const block = fakeBlock('hello');
    const range = fakeRange(block, block.textNode, 1, block.textNode, 3);
    check('折叠选区',
        selectionOffsets({ isCollapsed: true, rangeCount: 1, toString: () => '', getRangeAt: () => range }, block), '');
    check('rangeCount 为 0',
        selectionOffsets({ isCollapsed: false, rangeCount: 0, toString: () => '', getRangeAt: () => range }, block), '');
    check('selection 为 null', selectionOffsets(null, block), '');
    check('blockEl 为 null', selectionOffsets(selectionOf(range, 'el'), null), '');
    check('块元素没有 contains（无法确认归属）',
        selectionOffsets(selectionOf(range, 'el'), { textContent: 'hello' }), '');
    check('量出来的区间是空的',
        selectionOffsets(selectionOf(fakeRange(block, block.textNode, 2, block.textNode, 2), 'x'), block), '');
}

console.log('\n\x1b[1m▸ 抛异常时安全返回空\x1b[0m');
{
    const block = fakeBlock('hello');
    const throwing = { isCollapsed: false, rangeCount: 1, toString: () => 'x', getRangeAt: () => { throw new Error('boom'); } };
    check('getRangeAt 抛错', selectionOffsets(throwing, block), '');
}

// =====================================================================
// 引用行模板：selection 有值时带上，没值时不能留下多余空格
// =====================================================================
console.log('\n\x1b[1m▸ 引用行：{selection} 渲染\x1b[0m');
{
    const { formatBlockReference, readBlockMeta } = await import('../../src/func/dsh-bridge/block-payload.ts');
    const meta = {
        id: '20231201120000-abcdefg',
        type: 'paragraph',
        doc: '20231201120000-gfedcba',
        anchor: '一段正文',
    };

    const withSelection = formatBlockReference({ ...meta, selection: '12-48' });
    check('有 selection → 带上属性',
        withSelection,
        '<siyuan-block id="20231201120000-abcdefg" type="paragraph" doc="20231201120000-gfedcba" anchor="一段正文" selection="12-48" />');
    assert(!withSelection.includes('  '), `有 selection 时不出现双空格：${withSelection}`);

    const withoutSelection = formatBlockReference(meta);
    check('无 selection → 与旧输出一致',
        withoutSelection,
        '<siyuan-block id="20231201120000-abcdefg" type="paragraph" doc="20231201120000-gfedcba" anchor="一段正文" />');
    assert(!withoutSelection.includes('  ') && !withoutSelection.includes('=""'),
        `无 selection 时不残留双空格/空属性：${withoutSelection}`);
    check('undefined 与空串等价', formatBlockReference({ ...meta, selection: '' }), withoutSelection);

    // 缺 doc / anchor 时属性整段删掉，selection 仍在且不粘连
    check('缺 doc/anchor + 有 selection',
        formatBlockReference({ id: meta.id, type: 'image', doc: '', anchor: '', selection: '0-3' }),
        '<siyuan-block id="20231201120000-abcdefg" type="image" selection="0-3" />');

    // 脏值宁可丢掉，也不要写出模型照着切会切空的属性
    check('非法 selection（非数字区间）被丢弃',
        formatBlockReference({ ...meta, selection: 'abc' }),
        withoutSelection);
    check('起 >= 止 的区间被丢弃',
        formatBlockReference({ ...meta, selection: '20-10' }),
        withoutSelection);
}

console.log('\n\x1b[1m▸ 引用行：自定义模板继续可用（没有 {selection} 时行为不变）\x1b[0m');
{
    const { formatBlockReference } = await import('../../src/func/dsh-bridge/block-payload.ts');
    const meta = { id: '20231201120000-abcdefg', type: 'paragraph', doc: '', anchor: '', selection: '5-9' };
    check('自定义模板不含占位符 → 不受 selection 影响',
        formatBlockReference(meta, '[block {id}]'),
        '[block 20231201120000-abcdefg]');
    check('自定义模板含 {selection} → 有值时展开',
        formatBlockReference({ ...meta, selection: '5-9' }, '<ref id="{id}"{selection}>'),
        '<ref id="20231201120000-abcdefg" selection="5-9">');
    check('自定义模板含 {selection} → 无值时不留空格',
        formatBlockReference({ ...meta, selection: '' }, '<ref id="{id}"{selection}>'),
        '<ref id="20231201120000-abcdefg">');
}

console.log('\n\x1b[1m▸ 整块引用也能带 selection（拖块时若有选区）\x1b[0m');
{
    const { formatBlockReference, readBlockMeta } = await import('../../src/func/dsh-bridge/block-payload.ts');
    const blockEl = {
        getAttribute: (name: string) => ({ 'data-node-id': '20231201120000-abcdefg', 'data-type': 'NodeParagraph' }[name] ?? null),
        textContent: '拖块时附带的选区',
    };
    const meta = readBlockMeta(blockEl, '');
    check('readBlockMeta 不自己编造 selection', meta?.selection, undefined);
    check('拖块 + 选区偏移 → 引用带 selection',
        formatBlockReference({ ...meta, selection: '0-3' }),
        '<siyuan-block id="20231201120000-abcdefg" type="paragraph" anchor="拖块时附带的选区" selection="0-3" />');
}

summary('拖拽负载判定');
