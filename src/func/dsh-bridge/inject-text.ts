/**
 * webview 文本注入
 *
 * 本文件包含两段运行在不同执行上下文的代码，由分隔线明确分开：
 *
 *   ┌─ 主进程上下文（普通模块代码） ──────────┐
 *   │  injectTextToWebview()                  │
 *   │  injectTextToWebviewComposer()          │
 *   └─────────────────────────────────────────┘
 *                      ↓ webview.executeJavaScript(serialized)
 *   ┌─ webview 渲染进程上下文（被序列化注入） ┐
 *   │  injectTextScript()                     │
 *   └─────────────────────────────────────────┘
 */

// =====================================================================
//  ▼▼▼  以下函数运行在 webview 的隔离上下文中（通过 .toString() 序列化注入）
//  ▼▼▼  禁止：① 引用模块顶层任何 import / 变量；② 在主进程直接调用本函数
//  ▼▼▼  必须保持纯函数，所有依赖通过参数传入
// =====================================================================

/**
 * 注入脚本主体。返回 true 表示已把文本交给输入框。
 *
 * 目标定位（两种入口）：
 *   - 传了 x/y（拖拽落点）→ 从落点向上最多 10 层找可编辑元素
 *   - 没传 x/y（菜单/快捷键）→ 语义挑选：textarea 优先，其次最靠底部的可编辑区
 *   两条路都会再兜底一次当前焦点元素。
 *
 * 写入策略（按保真度从高到低）：
 *   1. 派发 paste 事件 —— Lexical / ProseMirror / Slate 这类富文本编辑器
 *      都接管 paste，调用 preventDefault 即表示已按自身模型插入。
 *      直接改 DOM 或 execCommand 会被它们的 reconciler 丢掉。
 *   2. document.execCommand('insertText') —— 触发原生 input 事件，
 *      跨框架兼容，但对富文本模型可能无效。
 *   3. 直接拼接 value + 派发 input/change（仅 textarea / input）。
 *
 * 导出是为了让 `scripts/tests/test-dsh-bridge-inject.ts` 能在仿 DOM 里直接执行
 * 同一份实现；生产路径仍然通过 `.toString()` 序列化进 webview。
 */
export function injectTextScript(text: string, x: number | null, y: number | null): boolean {
    function isVisible(el: any): boolean {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 12) return false;
        const s = getComputedStyle(el);
        if (s.visibility === 'hidden' || s.display === 'none') return false;
        return Number(s.opacity) >= 0.05;
    }

    /** 归一化到 contenteditable 根节点：Lexical 的正文是子节点，事件须落在根上 */
    function editableRoot(el: any): any {
        if (!el || el === document.body) return null;
        const root = el.closest && el.closest('[contenteditable="true"], [contenteditable=""]');
        if (root) return root;
        return el.isContentEditable ? el : null;
    }

    function isTextField(el: any): boolean {
        if (!el) return false;
        if (el.tagName === 'TEXTAREA') return true;
        if (el.tagName !== 'INPUT') return false;
        return !/checkbox|radio|button|submit|reset|file|image|search|color|range/i.test(el.type || '');
    }

    /** React/Vue 受控输入框直接赋值不触发监听，必须走原型 setter */
    function setNativeValue(el: any, value: string): void {
        const proto = el.tagName === 'TEXTAREA'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, value);
        else el.value = value;
    }

    function placeCaretAtEnd(el: any): void {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const sel = window.getSelection();
        if (!sel) return;
        sel.removeAllRanges();
        sel.addRange(range);
    }

    /**
     * 策略一：派发 paste 事件。
     * 编辑器若接管则会把默认行为拦下来，据此判断是否成功。
     */
    function viaPaste(el: any): boolean {
        try {
            const dt = new DataTransfer();
            dt.setData('text/plain', text);
            const evt = new ClipboardEvent('paste', {
                clipboardData: dt,
                bubbles: true,
                cancelable: true,
            });
            el.dispatchEvent(evt);
            return evt.defaultPrevented;
        } catch {
            return false;
        }
    }

    function viaExecCommand(): boolean {
        try {
            return document.execCommand('insertText', false, text);
        } catch {
            return false;
        }
    }

    function insertInto(el: any): boolean {
        if (!el) return false;
        if (!el.isContentEditable && !isTextField(el)) return false;
        if (!isVisible(el)) return false;

        el.focus();

        if (el.isContentEditable) {
            const root = editableRoot(el) || el;
            // 光标放到末尾，保证是追加而不是替换
            placeCaretAtEnd(root);

            if (viaPaste(root)) return true;
            if (viaExecCommand()) return true;

            // 最后兜底：直接改 DOM 并派发 input
            root.appendChild(document.createTextNode(text));
            root.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                data: text,
                inputType: 'insertText',
            }));
            return true;
        }

        // textarea / input：手工拼接并派发原生事件
        const current = el.value || '';
        const start = el.selectionStart ?? current.length;
        const endIdx = el.selectionEnd ?? start;
        setNativeValue(el, current.slice(0, start) + text + current.slice(endIdx));
        el.selectionStart = el.selectionEnd = start + text.length;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    }

    // ── 定位一：给定落点（拖拽场景）──
    if (typeof x === 'number' && typeof y === 'number') {
        let node: any = document.elementFromPoint(x, y);
        for (let i = 0; i < 10 && node; i++, node = node.parentElement) {
            const target = editableRoot(node) || (isTextField(node) ? node : null);
            if (target && insertInto(target)) return true;
        }
    }

    // ── 定位二：语义挑选（菜单 / 快捷键场景）──
    const candidates: Array<{ el: any; score: number }> = [];
    document.querySelectorAll(
        'textarea, input[type="text"], [contenteditable="true"], [role="textbox"]'
    ).forEach((el: any) => {
        if (el.closest('pre, code, [readonly], [data-readonly]')) return;
        if (!isVisible(el)) return;
        const r = el.getBoundingClientRect();
        // textarea 优先级最高；同类型里越靠底部、越宽越可能是主输入框
        const score = (el.tagName === 'TEXTAREA' ? 1e9 : 0) + r.bottom * 1000 + r.width;
        candidates.push({ el, score });
    });
    candidates.sort((a, b) => b.score - a.score);
    for (const candidate of candidates) {
        if (insertInto(candidate.el)) return true;
    }

    // ── 定位三：当前焦点 ──
    return insertInto(document.activeElement);
}

// =====================================================================
//  ▲▲▲  webview 隔离上下文代码到此结束
//  ▼▼▼  以下为主进程代码，可正常 import / 调用
// =====================================================================

/** 注入并把结果归一成 'ok' / 'clipboard' */
const runInWebview = async (
    webview: any,
    text: string,
    x: number | null,
    y: number | null,
): Promise<'ok' | 'clipboard'> => {
    if (!webview || typeof webview.executeJavaScript !== 'function') return 'clipboard';

    // 通过 IIFE 把参数烘焙进函数源码，注入后立即执行
    const script =
        `(${injectTextScript.toString()})(${JSON.stringify(text)}, ` +
        `${x === null ? 'null' : x}, ${y === null ? 'null' : y})`;

    try {
        const result = await webview.executeJavaScript(script);
        return result ? 'ok' : 'clipboard';
    } catch (e) {
        console.warn('[AI Bridge] executeJavaScript failed:', e);
        return 'clipboard';
    }
};

/**
 * 向 webview 注入脚本，在落点处插入文本（拖拽场景）。
 *
 * @param webview  Electron <webview> 元素（需有 executeJavaScript 方法）
 * @param text     要插入的文本
 * @param clientX  视口坐标 X（自动转换为 webview 内部坐标）
 * @param clientY  视口坐标 Y
 */
export const injectTextToWebview = async (
    webview: any,
    text: string,
    clientX: number,
    clientY: number,
): Promise<'ok' | 'clipboard'> => {
    if (!webview || typeof webview.executeJavaScript !== 'function') return 'clipboard';

    const rect = (webview as HTMLElement).getBoundingClientRect();
    return runInWebview(webview, text, clientX - rect.left, clientY - rect.top);
};

/**
 * 向 webview 的 AI 输入框追加文本，不需要鼠标落点（菜单 / 快捷键场景）。
 */
export const injectTextToWebviewComposer = async (
    webview: any,
    text: string,
): Promise<'ok' | 'clipboard'> => runInWebview(webview, text, null, null);
