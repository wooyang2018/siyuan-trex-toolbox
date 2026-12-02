/**
 * 极简 CDP 客户端（只用 Node 24 自带的全局 WebSocket）。
 *
 * 只实现 e2e 用得到的部分：找页面 target、连上、发命令、等结果、收控制台报错。
 * 不引第三方库：夹具要能在没有新依赖的情况下跑起来。
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 从 /json/list 里挑一个可调试的页面 target */
export async function pickPageTarget(port, { timeoutMs = 20000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/json/list`);
            const list = await res.json();
            const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
            if (page) return page;
        } catch (error) {
            lastError = error;
        }
        await sleep(200);
    }
    throw new Error(`没有拿到可调试的页面（端口 ${port}）：${lastError ?? '超时'}`);
}

export class Cdp {
    constructor(socket, { onConsole } = {}) {
        this.socket = socket;
        this.nextId = 0;
        this.pending = new Map();
        this.errors = [];
        this.console = [];
        this.onConsole = onConsole;

        socket.addEventListener('message', (event) => {
            const message = JSON.parse(event.data);
            if (message.id !== undefined) {
                const waiter = this.pending.get(message.id);
                if (!waiter) return;
                this.pending.delete(message.id);
                if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
                else waiter.resolve(message.result);
                return;
            }
            if (message.method === 'Runtime.exceptionThrown') {
                const detail = message.params.exceptionDetails;
                this.errors.push(detail.exception?.description ?? detail.text);
            } else if (message.method === 'Runtime.consoleAPICalled') {
                const text = message.params.args
                    .map((arg) => (arg.value !== undefined ? String(arg.value) : arg.description ?? arg.type))
                    .join(' ');
                this.console.push({ type: message.params.type, text });
                this.onConsole?.(message.params.type, text);
            }
        });
    }

    static async connect(url, options) {
        const socket = new WebSocket(url);
        await new Promise((resolve, reject) => {
            socket.addEventListener('open', resolve, { once: true });
            socket.addEventListener('error', () => reject(new Error(`WebSocket 连接失败：${url}`)), { once: true });
        });
        const cdp = new Cdp(socket, options);
        await cdp.send('Runtime.enable');
        await cdp.send('Page.enable');
        return cdp;
    }

    send(method, params = {}) {
        const id = ++this.nextId;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject, method });
            this.socket.send(JSON.stringify({ id, method, params }));
        });
    }

    /** 在页面里求值并取回 JSON 可序列化结果 */
    async eval(expression) {
        const result = await this.send('Runtime.evaluate', {
            expression: `(() => { ${expression} })()`,
            awaitPromise: true,
            returnByValue: true,
        });
        if (result.exceptionDetails) {
            const detail = result.exceptionDetails;
            throw new Error(`页面求值失败：${detail.exception?.description ?? detail.text}`);
        }
        return result.result.value;
    }

    /** 真实鼠标点击（走浏览器输入管线，trusted 事件） */
    async clickAt(x, y) {
        const base = { x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 };
        await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...base, button: 'none' });
        await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
        await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
    }

    /** 元素中心点坐标；元素不存在或尺寸为 0 时返回 null */
    async centerOf(selector) {
        return this.eval(`
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return null;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return null;
            return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
        `);
    }

    async screenshot(path) {
        const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
        const { writeFileSync } = await import('node:fs');
        writeFileSync(path, Buffer.from(data, 'base64'));
        return path;
    }

    close() {
        try { this.socket.close(); } catch { /* 已关闭 */ }
    }
}
