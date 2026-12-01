/**
 * 拖拽负载判定的验收测试
 *
 * 从思源往 DSH 输入框拖东西有两种意图：拖选中的文字（只发选区）和拖整块
 * （发整块 Markdown）。判定必须保守 —— 拿别处残留的选区去污染用户内容，
 * 比多取一次块内容糟糕得多。
 */
import { check, summary } from './fake-dom.ts';

const { captureSelectedText } = await import('../../src/func/dsh-bridge/drag-payload.ts');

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

summary('拖拽负载判定');
