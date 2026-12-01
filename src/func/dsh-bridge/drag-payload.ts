/**
 * 拖拽负载判定
 *
 * 从思源往 DSH 输入框拖东西有两种意图：
 *   1. 拖**选中的文字** → 只发这段文字
 *   2. 拖整块（块标、图片、表格等）→ 发整块的 Markdown
 *
 * 浏览器在 dragstart 时会保留选区，所以在那时取一份最准。判定必须保守：
 * 只有选区非空、且确实与拖动目标相交，才认为是「拖选区」；否则宁可当作拖块，
 * 也不要拿别处残留的选区去污染用户的内容。
 */

/**
 * 取本次拖动携带的选中文本。
 *
 * @param selection `window.getSelection()` 的返回值
 * @param target    拖动事件的 target
 * @returns 选中文本；不满足条件时返回空字符串
 */
export function captureSelectedText(selection: any, target: any): string {
    if (!selection || selection.isCollapsed !== false) return '';
    if (typeof selection.rangeCount !== 'number' || selection.rangeCount === 0) return '';
    if (!target) return '';

    try {
        const range = typeof selection.getRangeAt === 'function' ? selection.getRangeAt(0) : null;
        // 有 intersectsNode 就要求确实相交；没有则退化为「只用非空选区」
        if (range && typeof range.intersectsNode === 'function' && !range.intersectsNode(target)) {
            return '';
        }
        const text = typeof selection.toString === 'function' ? selection.toString() : '';
        return (text ?? '').trim();
    } catch {
        return '';
    }
}
