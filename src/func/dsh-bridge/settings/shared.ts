/**
 * 设置面板共用的小工具：样式常量与转义。
 *
 * 只放「两个 section 都要用」的东西。诊断文本的时间格式化在 `diagnostics.ts`
 * 里自己留了一份 —— 那个文件要保持纯文本、可被单测直接加载，不该拖上 UI 常量。
 */
import type { BadgeTone } from '../bootstrap-summary';

/** 行内按钮的统一尺寸：和思源 config__item 的行高对齐 */
export const CONTROL_STYLE = {
    padding: '0 10px', height: '26px', 'font-size': '12px', 'min-height': '0',
} as const;

/** 状态点的颜色：跟随主题变量，缺了就用一个能看的兜底色 */
export const TONE_COLOR: Record<BadgeTone, string> = {
    ok: 'var(--b3-theme-success, #3a9d5d)',
    warn: 'var(--b3-theme-warning, #d9a007)',
    muted: 'var(--b3-theme-on-surface-light, #888)',
    error: 'var(--b3-theme-error)',
};

/**
 * 说明文字走 `innerHTML`，用户可见的值（路径、依赖串、错误）必须先转义。
 * 不用模板字符串直接拼，是因为这些值里有 `<`、`&` 这类会被当成标签的字符。
 */
export const escapeHtml = (value: string): string =>
    (value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
