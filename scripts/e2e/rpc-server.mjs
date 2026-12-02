/**
 * 给页面里的 `window.require` 当后端：把 Node 的同步 fs/path/os 变成 HTTP RPC。
 *
 * 为什么需要它：设置面板用 `window.require('fs'|'path'|'os'|'child_process')` 干活，
 * 而用 CDP 驱动的浏览器页面没有 Node。同步 XHR 可以在点击处理器里同步拿到结果，
 * 于是面板的**真实代码路径**（探测、比对、写文件）能在临时 DSH 环境上真跑一遍，
 * 而不是被假的 fs 替身糊过去。
 *
 * `child_process.spawnSync` 不会真的去跑 pnpm（那需要 DSH 的 Electron 运行时）：
 * 它只记录调用参数并回一个可编排的结果，测试因此能断言「交给 helper 的 spec 对不对」。
 */
import { createServer } from 'node:http';
import { get as httpGet } from 'node:http';
import {
    cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync,
    renameSync, rmSync, symlinkSync, writeFileSync, copyFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const OK = (value) => ({ ok: true, value });

/** 记录子进程调用，供测试断言 */
export const spawnLog = [];

/** 进行中的异步探测任务（页面侧轮询 /probe 取结果） */
const probeJobs = new Map();
let probeJobSeq = 0;

/** 下一次 spawnSync 的结果，测试可以覆盖 */
let spawnResult = { status: 0, stdout: '{}', stderr: '' };
export function setSpawnResult(next) {
    spawnResult = next ?? { status: 0, stdout: '{}', stderr: '' };
}
export function resetSpawnLog() {
    spawnLog.length = 0;
}

const HANDLERS = {
    'fs.existsSync': ([file]) => existsSync(file),
    'fs.readFileSync': ([file]) => readFileSync(file, 'utf8'),
    'fs.writeFileSync': ([file, data]) => { writeFileSync(file, data, 'utf8'); return null; },
    'fs.readdirSync': ([dir, options]) => {
        const entries = readdirSync(dir, options?.withFileTypes ? { withFileTypes: true } : undefined);
        return entries.map((entry) => (typeof entry === 'string'
            ? entry
            : { name: entry.name, isDirectory: entry.isDirectory(), isFile: entry.isFile() }));
    },
    'fs.mkdirSync': ([dir, options]) => { mkdirSync(dir, options ?? undefined); return null; },
    'fs.rmSync': ([target, options]) => { rmSync(target, options ?? undefined); return null; },
    'fs.cpSync': ([from, to, options]) => { cpSync(from, to, options ?? undefined); return null; },
    'fs.renameSync': ([from, to]) => { renameSync(from, to); return null; },
    'fs.copyFileSync': ([from, to]) => { copyFileSync(from, to); return null; },
    'fs.realpathSync': ([file]) => realpathSync(file),
    'path.join': (parts) => join(...parts),
    'path.dirname': ([file]) => dirname(file),
    'path.resolve': (parts) => resolve(...parts),
    'os.homedir': () => homedir(),
    'os.tmpdir': () => tmpdir(),
    'child.spawnSync': ([executable, argv, options]) => {
        const spec = safeParse(argv?.[1]);
        spawnLog.push({ executable, argv, spec, env: options?.env ?? null });

        // 不能只回报成功：pnpm 的真实副作用是「把包链进 node_modules」，
        // 少了这一步，面板会在装完之后再探测一次、然后报「仍解析不到」——
        // 那是夹具造成的假失败，不是产品问题。
        if (spec && typeof spec === 'object') {
            try {
                applyPackageSideEffect(spec);
            } catch (error) {
                writeResultFile(spec, { ok: false, exitCode: 1, op: spec.op, error: String(error) });
                return { status: 1, stdout: '', stderr: String(error) };
            }
        }
        // helper 的真实协议：结论写 resultFile。这里照做，runHelper 才会认为成功。
        writeResultFile(spec, { ok: true, exitCode: 0, op: spec?.op, profile: spec?.profile });
        return { ...spawnResult, error: spawnResult.error ?? undefined };
    },
    /**
     * 存活探测：真的发一次 HTTP GET。
     *
     * 这一项必须是真网络行为 —— 「DSH 在跑」这个场景的全部意义就是让探测面对一个
     * 真的在监听的端口，用假结论就白测了。同步 XHR 拿不到异步回调，所以这里在
     * Node 侧同步等结果（probeHttpAsync 会被 RPC 层 await），页面侧再异步回调。
     */
    'http.probe': ([url]) => {
        // 起一个后台探测，立刻把 jobId 返回；页面侧轮询 /probe 取结论
        const id = String(++probeJobSeq);
        const job = { done: false, result: null };
        probeJobs.set(id, job);
        probeOnce(url).then((result) => { job.result = result; job.done = true; });
        return { jobId: id };
    },
};

/** 真发一次 GET；只要拿到响应就算 alive */
function probeOnce(url) {
    return new Promise((done) => {
        let settled = false;
        const finish = (verdict, extra = {}) => {
            if (settled) return;
            settled = true;
            done({ verdict, ...extra });
        };
        try {
            const req = httpGet(url, { timeout: 1500 }, (res) => {
                try { res?.resume?.(); } catch { /* 不读正文 */ }
                finish('alive', { status: res?.statusCode ?? 0 });
            });
            req?.on?.('timeout', () => { try { req.destroy?.(); } catch { /* ignore */ } finish('unknown'); });
            req?.on?.('error', (error) => finish(error?.code === 'ECONNREFUSED' ? 'dead' : 'unknown', { code: error?.code }));
        } catch (error) {
            finish('unknown', { code: error?.code });
        }
    });
}

const safeParse = (text) => {
    try { return JSON.parse(text); } catch { return text; }
};

/** 把结论写进 helper 的结果文件（`process.on('exit')` 的同步落盘语义） */
function writeResultFile(spec, payload) {
    if (!spec || typeof spec.resultFile !== 'string' || !spec.resultFile) return;
    try {
        writeFileSync(spec.resultFile, `${JSON.stringify(payload)}\n`, 'utf8');
    } catch { /* 写不了就让调用方退回 stdout 约定 */ }
}

/** 当前夹具的 DSH home（startRpcServer 时定，页面切环境时同步更新） */
let currentHome = null;
export function setCurrentHome(home) {
    currentHome = home;
}

/**
 * 复现 `dsh plugin add|remove` 对 profile 的实际影响。
 *
 * 真机上是 pnpm 把包链进 `<profile>/node_modules/<包>` 并改 `package.json`；
 * 夹具只做「链文件」这一件事 —— 面板装完会再探测一次，只要链接在，
 * `inspectPackage` 就能解析到，不会报「仍解析不到」。
 */
function applyPackageSideEffect(spec) {
    const { op, profile, target, packageName } = spec;
    const home = currentHome;
    if (!home) return;
    const profileDir = join(home, 'profiles', profile);
    const modulesDir = join(profileDir, 'node_modules');
    const name = packageName || (typeof target === 'string' ? basename(target) : null);
    if (!name) return;

    const linkPath = join(modulesDir, name);
    if (op === 'add') {
        mkdirSync(modulesDir, { recursive: true });
        rmSync(linkPath, { recursive: true, force: true });
        symlinkSync(target, linkPath, 'junction');
    } else if (op === 'remove') {
        rmSync(linkPath, { recursive: true, force: true });
    }
}

/**
 * @param {object} options
 * @param {string} options.hostDir 页面里 os.homedir() 应该返回的目录（临时 home）
 * @param {number} [options.port] 0 = 随机
 */
export async function startRpcServer({ hostDir, pageBuilder, port = 0 }) {
    currentHome = hostDir;
    const server = createServer((req, res) => {
        // 页面在思源的 origin（如 :6806）上，RPC 在另一个端口 → 跨源。
        // 同步 XHR 不能做预检，所以请求体走 text/plain（简单请求），只靠 CORS 头放行。
        res.setHeader('access-control-allow-origin', '*');
        res.setHeader('access-control-allow-headers', '*');
        res.setHeader('access-control-allow-methods', 'POST, OPTIONS');

        if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
        }
        if (req.method === 'POST' && req.url === '/rpc') {
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', async () => {
                let payload;
                try { payload = JSON.parse(body || '{}'); } catch { payload = {}; }
                const handler = HANDLERS[payload.op];
                res.setHeader('content-type', 'application/json');
                if (!handler) {
                    res.end(JSON.stringify({ ok: false, error: `unknown op: ${payload.op}` }));
                    return;
                }
                try {
                    // handler 可能是异步的（存活探测要真发网络请求）
                    res.end(JSON.stringify(OK(await handler(payload.args ?? []))));
                } catch (error) {
                    res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error), code: error?.code }));
                }
            });
            return;
        }
        // 异步探测的轮询通道：页面侧用 setTimeout 反复来取结果
        if (req.method === 'GET' && req.url?.startsWith('/probe')) {
            const jobId = new URL(req.url, 'http://127.0.0.1').searchParams.get('job');
            res.setHeader('content-type', 'application/json');
            const job = probeJobs.get(jobId);
            if (!job) {
                res.end(JSON.stringify({ ok: false, error: 'unknown job' }));
                return;
            }
            if (!job.done) {
                res.end(JSON.stringify({ ok: true, value: { pending: true } }));
                return;
            }
            probeJobs.delete(jobId);
            res.end(JSON.stringify({ ok: true, value: job.result }));
            return;
        }
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(pageBuilder());
    });

    await new Promise((done) => server.listen(port, '127.0.0.1', done));
    const actualPort = server.address().port;
    return {
        port: actualPort,
        /** 注入到页面里的工厂源码：产出一个 block 于同步 XHR 的 require 替身 */
        requireFactorySource: buildRequireSource(actualPort, hostDir),
        close: () => new Promise((done) => server.close(done)),
    };
}

/**
 * 页面侧要装三样东西，缺一不可：
 *   - `window.require`：面板所有 fs/path/child 调用的入口；
 *   - `window.process.{platform,env}`：候选可执行文件与 DSH_HOME 的判定依据；
 *   - `window.os`：给 `os.homedir()` 兜底（面板只走 require，这里保留对称）。
 */
function buildRequireSource(port, hostDir) {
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

    /**
     * 回调式 http.get 的替身。
     *
     * 面板的 probeHttp 用 http.get(url, opts, cb) + req.on('error'|'timeout')，
     * 这里照那个形状实现：起一个后台 job，再用 setTimeout 轮询 Node 侧的真实探测结果。
     * 于是「DSH 在跑」测的是真端口，而不是喂给面板一个假 verdict。
     */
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

    window.__e2eProbe = (url) => {
        const payload = call('http.probe', [url]);
        return { jobId: payload.jobId, cancelled: false };
    };

    window.__e2eRequire = (id) => {
        if (id === 'fs') return fs;
        if (id === 'path') return path;
        if (id === 'os') return os;
        if (id === 'child_process') return child;
        if (id === 'http') return http;
        return undefined;
    };
    window.__e2eHostDir = ${JSON.stringify(hostDir)};
    return true;
})();`;
}
