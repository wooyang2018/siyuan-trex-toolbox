/**
 * 生成注入到页面里的 `window.require` 替身。
 *
 * 为什么是「生成源码字符串」而不是直接 import：这段代码要在**页面**里跑，
 * 而页面是思源的前端（没有 Node、没有我们这边的模块系统）。它只能通过同步 XHR
 * 回到 Node 侧的 RPC 服务。同步是关键 —— 面板在点击处理器里同步读文件。
 *
 * 两个必须注意的点：
 *   1. 请求体走 `text/plain`：同步 XHR 不能做 CORS 预检，只有「简单请求」能发；
 *   2. `http.get` 要照回调形状实现（`req.on('error'|'timeout')`），因为面板的
 *      `probeHttp` 就是这么用的；内部靠轮询 `/probe` 拿真实结论。
 */
export function buildRequireSource(port, hostDir) {
    return `(function () {
    const call = (op, args) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', 'http://127.0.0.1:${port}/rpc', false);
        // text/plain 让这个请求保持「简单请求」：同步 XHR 无法完成 CORS 预检
        xhr.setRequestHeader('content-type', 'text/plain;charset=UTF-8');
        xhr.send(JSON.stringify({ op, args }));
        const payload = JSON.parse(xhr.responseText);
        if (!payload.ok) {
            const error = new Error(payload.error);
            if (payload.code) error.code = payload.code;
            throw error;
        }
        return payload.value;
    };

    const wrap = (prefix, names) => {
        const mod = {};
        for (const name of names) mod[name] = (...args) => call(prefix + '.' + name, args);
        return mod;
    };

    const fs = wrap('fs', [
        'existsSync', 'readFileSync', 'writeFileSync', 'readdirSync', 'mkdirSync',
        'rmSync', 'cpSync', 'renameSync', 'copyFileSync', 'realpathSync',
    ]);
    const path = wrap('path', ['join', 'dirname', 'resolve']);
    const os = wrap('os', ['homedir', 'tmpdir']);
    const child = wrap('child', ['spawnSync']);

    // readdirSync 带 withFileTypes 时后端回的是普通对象，补上 Dirent 需要的方法
    const rawReaddir = fs.readdirSync;
    fs.readdirSync = (dir, options) => {
        const entries = rawReaddir(dir, options);
        if (!options || !options.withFileTypes) return entries;
        return entries.map((entry) => ({
            name: entry.name,
            isDirectory: () => entry.isDirectory,
            isFile: () => entry.isFile,
        }));
    };

    window.__e2eProbe = (url) => ({ jobId: call('http.probe', [url]).jobId, cancelled: false });

    /**
     * 系统文件选择器替身。
     *
     * 面板的「选择程序…」走宿主的 siyuan-get IPC（Electron 渲染进程专有），
     * 而这里跑的是浏览器里的思源前端，所以只能替身。答案由用例写进
     * window.__e2eDialogAnswer（对象或函数），调用记录留在 __e2eDialogCalls 里，
     * 用来断言载荷是否带对了 filters / properties。
     *
     * 注意：这一段是**字符串里的代码**，注释里不要出现反引号或美元花括号，
     * 否则会把外层模板串截断。
     */
    const electron = {
        ipcRenderer: {
            invoke: (channel, payload) => {
                window.__e2eDialogCalls = window.__e2eDialogCalls || [];
                window.__e2eDialogCalls.push({ channel, payload });
                const answer = window.__e2eDialogAnswer;
                return Promise.resolve(
                    typeof answer === 'function'
                        ? answer(payload)
                        : (answer || { canceled: true, filePaths: [] }),
                );
            },
        },
    };

    /** 回调式 http.get：起后台 job，用 setTimeout 轮询真实探测结论 */
    const http = {
        get(url, options, callback) {
            const started = window.__e2eProbe(url);
            const handlers = {};
            const req = {
                on(event, fn) { handlers[event] = fn; return req; },
                destroy() { started.cancelled = true; },
            };
            const tick = () => {
                if (started.cancelled) return;
                const poll = new XMLHttpRequest();
                poll.open('GET', 'http://127.0.0.1:${port}/probe?job=' + encodeURIComponent(started.jobId), false);
                poll.send();
                let payload;
                try { payload = JSON.parse(poll.responseText); } catch { payload = { ok: false }; }
                if (payload.ok && payload.value && payload.value.pending) {
                    setTimeout(tick, 40);
                    return;
                }
                const result = payload.ok ? payload.value : { verdict: 'unknown' };
                if (result.verdict === 'alive') {
                    callback && callback({ resume() {}, statusCode: result.status || 200 });
                } else if (result.verdict === 'dead') {
                    handlers.error && handlers.error({ code: 'ECONNREFUSED' });
                } else {
                    handlers.timeout ? handlers.timeout() : handlers.error && handlers.error({ code: 'ETIMEDOUT' });
                }
            };
            setTimeout(tick, 40);
            return req;
        },
    };

    window.__e2eRequire = (id) => {
        if (id === 'fs') return fs;
        if (id === 'path') return path;
        if (id === 'os') return os;
        if (id === 'child_process') return child;
        if (id === 'http') return http;
        if (id === 'electron') return electron;
        return undefined;
    };
    window.__e2eHostDir = ${JSON.stringify(hostDir)};
    return true;
})();`;
}
