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
 *
 * 拖选区时还要告诉 DSH「这些字在块里的第几个到第几个字符」（`selectionOffsets`），
 * 否则模型拿到一段裸文本，只能反问它出自哪里。
 */

/** 按码点数字符数（`str.length` 量的是 UTF-16 单元，emoji 会算成 2） */
const countCodePoints = (text: string): number => Array.from(text).length;

/**
 * 取选中文字在块内的字符偏移区间（`起-止`，码点计，以块文本为基准）。
 *
 * 只在**选区两端都落在同一个块内**时给结果：跨块时偏移没有意义（偏移以单块
 * 文本为基准），硬给一个数只会让模型切出一段对不上的正文。
 *
 * 实现是两次 `cloneRange()`：把起点对齐块首、终点分别停在选区起点/终点，
 * 量 `toString()` 的长度 —— 这样偏移和块文本是同一套字符串，模型照着切就能对上。
 * 注意量的是块的**原始文本**（`textContent` 那份），不是引用行里的 `anchor`：
 * 后者被归一化空白并截断过，拿它切字符会错位。
 *
 * @param selection `window.getSelection()` 的返回值
 * @param blockEl   选区所在的块元素（`[data-node-id]`）
 * @returns `12-48`；跨块、无选区、量不出来时返回空字符串
 */
export function selectionOffsets(selection: any, blockEl: any): string {
    if (!selection || selection.isCollapsed !== false) return '';
    if (typeof selection.rangeCount !== 'number' || selection.rangeCount === 0) return '';
    if (!blockEl || typeof selection.getRangeAt !== 'function') return '';
    // 没有 contains 就没法确认选区真的在这个块里：宁可当作「拿不到」
    if (typeof blockEl.contains !== 'function') return '';

    try {
        const range = selection.getRangeAt(0);
        if (!range || typeof range.cloneRange !== 'function') return '';

        const startContainer = range.startContainer;
        const endContainer = range.endContainer;
        if (!startContainer || !endContainer) return '';
        if (!blockEl.contains(startContainer) || !blockEl.contains(endContainer)) return '';

        // 起点：先折叠到选区起点，再把起点挪到块首
        const upToStart = range.cloneRange();
        upToStart.setEnd(startContainer, range.startOffset);
        upToStart.setStart(blockEl, 0);
        const start = countCodePoints(String(upToStart.toString?.() ?? ''));

        // 终点：起点挪到块首，终点仍是选区终点
        const upToEnd = range.cloneRange();
        upToEnd.setStart(blockEl, 0);
        const end = countCodePoints(String(upToEnd.toString?.() ?? ''));

        // 起点 >= 终点说明量不出来（块被换掉、range 被别处改过），不给定位
        return start < end ? `${start}-${end}` : '';
    } catch {
        return '';
    }
}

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
