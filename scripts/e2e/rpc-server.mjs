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
import {
    cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync,
    renameSync, rmSync, writeFileSync, copyFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const OK = (value) => ({ ok: true, value });

/** 记录子进程调用，供测试断言 */
export const spawnLog = [];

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
        // helper 的真实协议：结论写 resultFile。这里照做，runHelper 才会认为成功。
        if (spec && typeof spec.resultFile === 'string' && spec.resultFile) {
            writeFileSync(spec.resultFile, `${JSON.stringify({ ok: true, exitCode: 0, op: spec.op, profile: spec.profile })}\n`, 'utf8');
        }
        return { ...spawnResult, error: spawnResult.error ?? undefined };
    },
};

const safeParse = (text) => {
    try { return JSON.parse(text); } catch { return text; }
};

/**
 * @param {object} options
 * @param {string} options.hostDir 页面里 os.homedir() 应该返回的目录（临时 home）
 * @param {number} [options.port] 0 = 随机
 */
export async function startRpcServer({ hostDir, pageBuilder, port = 0 }) {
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
            req.on('end', () => {
                let payload;
                try { payload = JSON.parse(body || '{}'); } catch { payload = {}; }
                const handler = HANDLERS[payload.op];
                res.setHeader('content-type', 'application/json');
                if (!handler) {
                    res.end(JSON.stringify({ ok: false, error: `unknown op: ${payload.op}` }));
                    return;
                }
                try {
                    res.end(JSON.stringify(OK(handler(payload.args ?? []))));
                } catch (error) {
                    res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error), code: error?.code }));
                }
            });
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

    window.__e2eRequire = (id) => {
        if (id === 'fs') return fs;
        if (id === 'path') return path;
        if (id === 'os') return os;
        if (id === 'child_process') return child;
        if (id === 'http') return undefined;
        return undefined;
    };
    window.__e2eHostDir = ${JSON.stringify(hostDir)};
    return true;
})();`;
}
