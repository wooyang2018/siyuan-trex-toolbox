/**
 * dsh-bridge 注入逻辑的最小 DOM 替身
 *
 * 目的：`inject-text.ts` 里被 `.toString()` 序列化进 webview 的脚本，依赖的
 * 浏览器 API 很少但语义关键 —— 尤其是「编辑器调用 preventDefault 表示已接管
 * paste」。这套替身把这些语义如实实现，让注入脚本能在 Node 里被真实执行，
 * 而不是靠人眼看窗口。
 *
 * 只实现被脚本用到的部分，宁可缺也不要实现成和浏览器不一致的假成功。
 */

export interface FakeRect {
    width: number;
    height: number;
    top: number;
    bottom: number;
    left: number;
    right: number;
}

type Listener = (ev: any) => void;

const rect = (over: Partial<FakeRect> = {}): FakeRect => ({
    width: 400, height: 40, top: 0, bottom: 600, left: 0, right: 400, ...over,
});

export class FakeEvent {
    type: string;
    bubbles: boolean;
    cancelable: boolean;
    defaultPrevented = false;
    target: any = null;
    currentTarget: any = null;
    clipboardData: any = undefined;
    data: any = undefined;
    inputType: any = undefined;

    constructor(type: string, init: any = {}) {
        this.type = type;
        this.bubbles = !!init.bubbles;
        this.cancelable = !!init.cancelable;
        if ('clipboardData' in init) this.clipboardData = init.clipboardData;
        if ('data' in init) this.data = init.data;
        if ('inputType' in init) this.inputType = init.inputType;
    }

    preventDefault(): void {
        if (this.cancelable) this.defaultPrevented = true;
    }

    stopPropagation(): void { /* 脚本不使用 */ }
}

/** 只覆盖脚本里出现过的选择器形态：tag、[attr]、[attr="v"]、逗号列表 */
function matchOne(el: FakeElement, selector: string): boolean {
    const m = selector.match(/^([a-zA-Z][\w-]*)?(\[([\w:-]+)(?:="([^"]*)")?\])?$/);
    if (!m) return false;
    const [, tag, , attr, value] = m;
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    if (attr !== undefined) {
        if (!(attr in el.attributes)) return false;
        if (value !== undefined && el.attributes[attr] !== value) return false;
    }
    return true;
}

export class FakeElement {
    tagName: string;
    attributes: Record<string, string>;
    children: FakeElement[] = [];
    parentElement: FakeElement | null = null;
    /** 直接挂在元素上的文本节点 */
    textNodes: string[] = [];
    /** 收到过的事件类型，按顺序 */
    events: string[] = [];
    rect: FakeRect;
    editable: boolean;
    value = '';
    type = '';
    focusCount = 0;
    selectionStart: number | undefined = undefined;
    selectionEnd: number | undefined = undefined;

    private listeners = new Map<string, Listener[]>();

    constructor(tagName: string, init: any = {}) {
        this.tagName = tagName.toUpperCase();
        this.attributes = init.attributes ?? {};
        this.rect = init.rect ?? rect();
        this.editable = !!init.editable;
        if (init.type) this.type = init.type;
    }

    /** contenteditable 可继承：子节点也算可编辑 */
    get isContentEditable(): boolean {
        if (this.editable) return true;
        return this.closest('[contenteditable="true"]') !== null;
    }

    getAttribute(name: string): string | null {
        return this.attributes[name] ?? null;
    }

    setAttribute(name: string, value: string): void {
        this.attributes[name] = value;
    }

    getBoundingClientRect(): FakeRect {
        return this.rect;
    }

    focus(): void {
        this.focusCount++;
        (globalThis as any).document.activeElement = this;
    }

    addEventListener(type: string, fn: Listener): void {
        const arr = this.listeners.get(type) ?? [];
        arr.push(fn);
        this.listeners.set(type, arr);
    }

    removeEventListener(type: string, fn: Listener): void {
        const arr = this.listeners.get(type) ?? [];
        this.listeners.set(type, arr.filter(f => f !== fn));
    }

    appendChild(node: any): any {
        if (typeof node === 'string') {
            this.textNodes.push(node);
            return node;
        }
        node.parentElement = this;
        this.children.push(node);
        return node;
    }

    get textContent(): string {
        return this.textNodes.join('') + this.children.map(c => c.textContent).join('');
    }

    set textContent(v: string) {
        this.textNodes = v ? [v] : [];
        this.children = [];
        for (const c of this.children) c.parentElement = null;
    }

    matches(selector: string): boolean {
        return selector.split(',')
            .map(s => s.trim())
            .filter(Boolean)
            .some(sel => matchOne(this, sel));
    }

    closest(selector: string): FakeElement | null {
        let node: FakeElement | null = this;
        while (node) {
            if (node.matches(selector)) return node;
            node = node.parentElement;
        }
        return null;
    }

    /** 按 bubbles 向上派发；返回是否未被 preventDefault */
    dispatchEvent(ev: FakeEvent): boolean {
        this.events.push(ev.type);
        if (ev.target === null) ev.target = this;
        let node: FakeElement | null = this;
        while (node) {
            for (const fn of node.listeners.get(ev.type) ?? []) {
                ev.currentTarget = node;
                fn(ev);
            }
            if (!ev.bubbles) break;
            node = node.parentElement;
        }
        return !ev.defaultPrevented;
    }
}

export class FakeDocument {
    body = new FakeElement('body');
    activeElement: any = null;
    /** elementFromPoint 的返回值，由用例设置 */
    pointTarget: any = null;
    /** 已创建的可编辑候选，供 querySelectorAll 过滤 */
    all: FakeElement[] = [];
    execCalls: Array<{ cmd: string; text: string }> = [];
    /** execCommand 的实现，由用例设置；返回 false 表示走后续兜底 */
    execHandler: ((el: any, text: string) => boolean) | null = null;
    /** 通过原型 setter 写入 value 的记录（验证 React 安全写入路径） */
    valueWrites: Array<{ el: any; value: string }> = [];

    createElement(tagName: string, init: any = {}): FakeElement {
        const el = new FakeElement(tagName, init);
        this.all.push(el);
        return el;
    }

    /** 脚本另有 new FakeElement 的用例需要手动登记 */
    register(el: FakeElement): FakeElement {
        this.all.push(el);
        return el;
    }

    createTextNode(text: string): string {
        return text;
    }

    elementFromPoint(_x: number, _y: number): any {
        return this.pointTarget;
    }

    querySelectorAll(selector: string): FakeElement[] {
        return this.all.filter(el => el.matches(selector));
    }

    querySelector(selector: string): FakeElement | null {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    createRange(): any {
        const range = {
            node: null as any,
            collapsedTo: '' as '' | 'start' | 'end',
            selectNodeContents(node: any) { range.node = node; },
            // DOM 语义：collapse(true) 折叠到起点，collapse(false) 折叠到末尾
            collapse(toStart: boolean) { range.collapsedTo = toStart ? 'start' : 'end'; },
        };
        return range;
    }

    execCommand(cmd: string, _ui: boolean, text: string): boolean {
        this.execCalls.push({ cmd, text });
        if (this.execHandler) return this.execHandler(this.activeElement, text);
        return false;
    }
}

export interface DomHandles {
    document: FakeDocument;
    selection: { ranges: any[]; removeAllRanges(): void; addRange(r: any): void };
    /** 上一次 createRange 的目标，用于验证「光标置尾」 */
    lastRange: () => any;
}

/** 装上全局替身，返回句柄 */
export function installDom(): DomHandles {
    const document = new FakeDocument();
    const ranges: any[] = [];
    let lastRange: any = null;

    const originalCreateRange = document.createRange.bind(document);
    document.createRange = () => {
        const r = originalCreateRange();
        lastRange = r;
        return r;
    };

    const selection = {
        ranges,
        removeAllRanges() { ranges.length = 0; },
        addRange(r: any) { ranges.push(r); },
    };

    const g: any = globalThis;
    g.document = document;
    // webview 里 window === 全局对象；脚本用到 window.getSelection 与
    // window.HTMLTextAreaElement.prototype，因此这里同样让 window 指向全局
    g.window = g;
    g.getComputedStyle = () => ({ visibility: 'visible', display: 'block', opacity: '1' });
    g.getSelection = () => selection;

    g.DataTransfer = class {
        private data = new Map<string, string>();
        setData(type: string, value: string) { this.data.set(type, value); }
        getData(type: string) { return this.data.get(type) ?? ''; }
    };

    g.ClipboardEvent = FakeEvent;
    g.Event = FakeEvent;
    g.InputEvent = FakeEvent;

    // React 受控输入框走原型 setter；这里把它记录成可断言的事实
    class FakeValueProto {
        get value() { return (this as any)._v ?? ''; }
        set value(v: string) {
            (this as any)._v = v;
            document.valueWrites.push({ el: this, value: v });
        }
    }
    g.HTMLTextAreaElement = FakeValueProto;
    g.HTMLInputElement = FakeValueProto;

    return { document, selection, lastRange: () => lastRange };
}

/** 假 webview：把注入脚本当成表达式求值，执行在全局替身之上 */
export function makeWebview() {
    return {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
        executeJavaScript: async (src: string) => {
            // eslint-disable-next-line no-new-func
            const fn = new Function(`return (${src})`);
            return fn();
        },
    };
}

// ===== 断言小工具 =====

let failures = 0;
let checks = 0;

export function check(label: string, actual: any, expected: any): void {
    checks++;
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) {
        failures++;
        console.log(`  \x1b[31m✗\x1b[0m ${label}\n      期望: ${JSON.stringify(expected)}\n      实际: ${JSON.stringify(actual)}`);
    } else {
        console.log(`  \x1b[32m✓\x1b[0m ${label}`);
    }
}

export function assert(condition: boolean, label: string): void {
    checks++;
    if (!condition) {
        failures++;
        console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    } else {
        console.log(`  \x1b[32m✓\x1b[0m ${label}`);
    }
}

export function summary(name: string): void {
    console.log(`\n${name}: ${checks - failures}/${checks} 通过`);
    if (failures > 0) process.exitCode = 1;
}
