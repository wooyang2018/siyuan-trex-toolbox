/**
 * RPC 的 op 表：把页面里的同步调用映射到 Node 侧的真实操作。
 *
 * 页面（headless Chrome 里的思源）没有 Node，而面板靠 `window.require('fs'…)` 判断
 * 接入状态。每个 op 都在 Node 侧真执行，所以面板走的是真实代码路径 ——
 * 不是给它喂假结论。
 */
import {
    copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync,
    realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { get as httpGet } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/** 记录子进程调用，供测试断言「交给 helper 的 spec 对不对」 */
export const spawnLog = [];

export function resetSpawnLog() {
    spawnLog.length = 0;
}

/** 当前夹具的 DSH home；页面切场景时同步更新 */
let currentHome = null;
export function setCurrentHome(home) {
    currentHome = home;
}

/** 进行中的异步探测任务（页面侧轮询 /probe 取结论） */
export const probeJobs = new Map();
let probeJobSeq = 0;

const safeParse = (text) => {
    try { return JSON.parse(text); } catch { return text; }
};

/** 把结论写进 helper 的结果文件（模拟 `process.on('exit')` 的同步落盘） */
function writeResultFile(spec, payload) {
    if (!spec || typeof spec.resultFile !== 'string' || !spec.resultFile) return;
    try {
        writeFileSync(spec.resultFile, `${JSON.stringify(payload)}\n`, 'utf8');
    } catch { /* 写不了就让调用方退回 stdout 约定 */ }
}

/**
 * 复现 `dsh plugin add|remove` 对 profile 的实际影响。
 *
 * 真机上是 pnpm 把包链进 `<profile>/node_modules/<包>` 并改 `package.json`；
 * 夹具只做「链文件」这一件事。少了它会怎样：面板装完再探测一次、得到
 * 「仍解析不到」，界面上冒出红字 —— 那是夹具造成的假失败，不是产品问题
 * （真发生过，排查了半天）。
 */
function applyPackageSideEffect(spec) {
    const { op, profile, target, packageName } = spec;
    if (!currentHome) return;
    const modulesDir = join(currentHome, 'profiles', profile, 'node_modules');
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
            req?.on?.('error', (error) => finish(
                error?.code === 'ECONNREFUSED' ? 'dead' : 'unknown', { code: error?.code }));
        } catch (error) {
            finish('unknown', { code: error?.code });
        }
    });
}

export const HANDLERS = {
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
        // 少了这一步，面板装完会报「仍解析不到」。
        if (spec && typeof spec === 'object') {
            try {
                applyPackageSideEffect(spec);
            } catch (error) {
                writeResultFile(spec, { ok: false, exitCode: 1, op: spec.op, error: String(error) });
                return { status: 1, stdout: '', stderr: String(error) };
            }
        }
        // helper 的真实协议：结论写 resultFile，否则 runHelper 认为失败
        writeResultFile(spec, { ok: true, exitCode: 0, op: spec?.op, profile: spec?.profile });
        return { status: 0, stdout: '', stderr: '' };
    },

    /**
     * 存活探测：真的发一次 HTTP GET。
     *
     * 「DSH 在跑」这个场景的全部意义就是让探测面对一个真的在监听的端口，
     * 用假结论就白测了。同步 XHR 拿不到异步回调，所以先返回 jobId，
     * 页面侧轮询 `/probe` 取结论。
     */
    'http.probe': ([url]) => {
        const id = String(++probeJobSeq);
        const job = { done: false, result: null };
        probeJobs.set(id, job);
        probeOnce(url).then((result) => { job.result = result; job.done = true; });
        return { jobId: id };
    },
};
