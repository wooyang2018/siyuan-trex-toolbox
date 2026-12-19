#!/usr/bin/env node
/**
 * 不关闭 DeepSeek Harness，也能验证「接入 DSH」这条链路里的 helper 协议。
 *
 * 为什么需要它：接入要求 DSH 已退出，而本脚本往往就是在 DSH 的会话里跑的 ——
 * 关掉 DSH 等于掐断自己。所以这里不碰 `~/.dsh/profiles/desktop`，而是造一个
 * **隔离的 DSH_HOME + 临时 profile**，让真实的 DSH 二进制、真实的 pnpm、
 * 真实的 `dsh plugin add` 走一遍：
 *
 *   临时 DSH_HOME/profiles/<profile>   ← 只在这里写
 *   临时目录/stage/siyuan-trex-dsh-bundle ← 模拟插件里的 dsh-bundle
 *   ELECTRON_RUN_AS_NODE=1 "<DSH 可执行文件>" scripts/dsh/install-helper.mjs
 *
 * 断言这些事（每一条都对应一个曾经真实坏掉的点或 DSH 0.3 的兼容边界）：
 *   1. helper 把结论写进了 resultFile —— `runCli` 以 `process.exit` 收尾，
 *      它后面那行 `report({ok:true})` 永远不会执行，stdout 只有 pnpm 的噪音；
 *   2. add 之后 profile 的 `dependencies` 里出现这个包，`node_modules` 能解析到；
 *   3. `dsh.profile.bundles` 里也出现这个包 —— 是 DSH 自己的 `reconcile()`
 *      写的，所以插件侧那一步只是兜底；
 *   3b. 从同一份隔离安装里启动真实 Web 宿主：bundle 被接受、`siyuan-web-url`
 *       用 DSH 0.3 的官方入口事件写出带 token 的记录（打印地址与记录一致），
 *       无 token 访问根地址得到 401、带记录的地址得到重定向和 cookie，
 *       且思源内核缺席不会让宿主退出或拒绝整个 bundle；
 *   4. **remove 走得通**：pnpm remove 只认包名，传暂存目录路径会直接 exit 1
 *      （「撤销接入」报错就是这么来的），所以这里必须真跑一次撤销。
 *
 * 用法：
 *   pnpm probe:dsh                # 跑完清理临时目录
 *   pnpm probe:dsh -- --keep      # 保留临时目录，便于手工翻看
 *   pnpm probe:dsh -- --profile probe --exe "D:\...\DeepSeek Harness.exe"
 */
import { spawn, spawnSync } from 'node:child_process';
import {
    cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform, tmpdir } from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUNDLE_PACKAGE = 'siyuan-trex-dsh-bundle';

const argv = process.argv.slice(2);
const argValue = (name, fallback) => {
    const index = argv.indexOf(name);
    return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};
const keep = argv.includes('--keep');
const profile = argValue('--profile', 'probe');
const executable = argValue(
    '--exe',
    process.env.DSH_APP_EXECUTABLE
        || (platform() === 'win32' ? 'D:\\deepseek-harness\\DeepSeek Harness.exe' : 'dsh'),
);

const results = [];
const record = (label, ok, detail = '') => {
    results.push({ label, ok, detail });
    const mark = ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m';
    console.log(`  ${mark} ${label}${detail ? `\n      ${detail}` : ''}`);
};

console.log('\n\x1b[1mDSH 接入探针（不关闭 DSH）\x1b[0m');
console.log(`  可执行文件: ${executable}`);
console.log(`  目标 profile: ${profile}（隔离的临时 DSH_HOME）`);

if (!existsSync(executable)) {
    console.error(`\n找不到 DSH 可执行文件：${executable}\n用 --exe <路径> 指定。`);
    process.exit(1);
}

const helperPath = join(ROOT, 'scripts', 'dsh', 'install-helper.mjs');
const bundleSource = join(ROOT, 'dsh-bundle');
record('helper 脚本存在', existsSync(helperPath), helperPath);
record('dsh-bundle 目录存在', existsSync(bundleSource), bundleSource);
if (!existsSync(helperPath) || !existsSync(bundleSource)) process.exit(1);

const workDir = mkdtempSync(join(tmpdir(), 'dsh-probe-'));
const dshHome = join(workDir, '.dsh');
const profileDir = join(dshHome, 'profiles', profile);
const staged = join(workDir, 'stage', BUNDLE_PACKAGE);
const pkgFile = join(profileDir, 'package.json');

mkdirSync(profileDir, { recursive: true });
writeFileSync(pkgFile, `${JSON.stringify({
    name: `dsh-profile-${profile}`,
    private: true,
    // 与真实 Desktop/Web 宿主同形的基线：有 webServer 才承载 siyuan-web-url。
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
}, null, 2)}\n`, 'utf8');
cpSync(bundleSource, staged, { recursive: true });

/** 调一次 helper：真实 DSH 二进制 + 真实 pnpm，跑在隔离的 DSH_HOME 里 */
function callHelper(op) {
    const resultFile = join(workDir, `helper-result-${op}.json`);
    const spec = JSON.stringify({ op, profile, target: staged, packageName: BUNDLE_PACKAGE, resultFile });
    const started = Date.now();
    const run = spawnSync(executable, [helperPath, spec], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: dshHome },
        encoding: 'utf8',
        timeout: 300_000,
    });
    const elapsed = Date.now() - started;
    let reported = null;
    try {
        reported = JSON.parse(readFileSync(resultFile, 'utf8'));
    } catch {
        reported = null;
    }
    return { run, reported, elapsed };
}

const readManifest = () => {
    try {
        return JSON.parse(readFileSync(pkgFile, 'utf8'));
    } catch {
        return null;
    }
};

const printTail = (run) => {
    const stdoutTail = (run.stdout ?? '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
    const stderrTail = (run.stderr ?? '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
    console.log(`\n  stdout 末尾: ${maskCredentials(stdoutTail) || '（空）'}`);
    console.log(`  stderr 末尾: ${maskCredentials(stderrTail) || '（空）'}`);
};

/** 地址里可能带 launch token，任何输出都不能把它打到终端或日志。 */
const maskCredentials = (text) => String(text ?? '')
    .replace(/([?&]token=)[^\s&"']+/g, '$1[REDACTED]')
    .replace(/(token%3D)[^&\s"']+/gi, '$1[REDACTED]');

/** 找到打包在桌面应用 app.asar 里的 DSH CLI 入口；找不到则按 PATH 上的 `dsh` 直接启动。 */
function cliEntryFor(executable) {
    // app.asar 是文件，asar 内部路径只有 Electron 的 asar-aware fs 能看见；
    // 这里在普通 Node 里只用原生可查看的 app.asar 文件本身判断安装形态。
    const archives = [
        join(dirname(executable), 'resources', 'app.asar'),
        join(dirname(executable), '..', 'Resources', 'app.asar'),
    ];
    for (const archive of archives) {
        if (!existsSync(archive)) continue;
        return join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    }
    return null;
}

/** 只发请求读状态码与响应头，不读取/打印正文或 cookie 值；不跟随重定向。 */
function httpProbe(target, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
        let url;
        try {
            url = new URL(target);
        } catch (error) {
            reject(error);
            return;
        }
        const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
        const req = request(url, { method: 'GET', headers: { accept: 'text/html' }, timeout: timeoutMs }, (res) => {
            const headerNames = [];
            const setCookie = [];
            for (let index = 0; index < res.rawHeaders.length; index += 2) {
                const name = res.rawHeaders[index];
                if (res.rawHeaders[index + 1] !== undefined && /^(location|set-cookie)$/i.test(name)) {
                    headerNames.push(name.toLowerCase());
                    if (name.toLowerCase() === 'set-cookie') setCookie.push(res.rawHeaders[index + 1]);
                }
            }
            res.resume();
            res.on('end', () => resolve({
                status: res.statusCode ?? 0,
                hasLocation: headerNames.includes('location'),
                hasCookie: setCookie.length > 0,
            }));
        });
        req.on('timeout', () => req.destroy(new Error('http probe timed out')));
        req.on('error', reject);
        req.end();
    });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 在 add 后的临时 profile 上启动真实 DSH Web 宿主（`--no-open --port 0`，只监听本机），
 * 验证 bundle 被接受并写出地址记录。返回后宿主会被结束，临时目录由外层清理。
 */
async function probeIsolatedHost() {
    const recordFile = join(dshHome, 'siyuan-web-url.json');
    const entry = cliEntryFor(executable);
    const args = entry ? [entry, '--profile', profile, '--no-open', '--port', '0'] : ['--profile', profile, '--no-open', '--port', '0'];
    const env = { ...process.env, DSH_HOME: dshHome };
    if (entry || platform() === 'win32') env.ELECTRON_RUN_AS_NODE = '1';

    const child = spawn(executable, args, { cwd: workDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let exited = false;
    let exitCode = null;
    let exitSignal = null;
    let printedUrl = null;
    const waitForExit = new Promise((resolve) => {
        child.once('exit', (code, signal) => {
            exited = true;
            exitCode = code;
            exitSignal = signal;
            resolve();
        });
    });
    child.stdout.on('data', (chunk) => {
        stdout = (stdout + chunk).slice(-64_000);
        const matches = stdout.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_\-%.~]+/g);
        if (matches?.length) printedUrl = matches[matches.length - 1];
    });
    child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-64_000);
    });

    let saved = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !exited) {
        if (existsSync(recordFile)) {
            try {
                const parsed = JSON.parse(readFileSync(recordFile, 'utf8'));
                if (parsed && typeof parsed.url === 'string' && typeof parsed.base === 'string') {
                    saved = parsed;
                    break;
                }
            } catch {
                // 宿主正在原子替换临时文件：下一轮再读
            }
        }
        await delay(200);
    }
    // 给 stdout 消费最后一行打印的时间（记录写出与入口打印在相邻的启动步骤）。
    const printDeadline = Date.now() + 2000;
    while (Date.now() < printDeadline && !printedUrl && !exited) await delay(50);

    record(
        '隔离 Web 宿主保持运行并写出地址记录',
        saved !== null && !exited,
        saved !== null ? `记录已生成（base=${maskCredentials(saved.base)}）宿主仍在运行` : maskCredentials(`宿主${exited ? `已退出（code=${exitCode}, signal=${exitSignal}）` : '超时未写出记录'}`) + ` · stdout 末尾: ${maskCredentials(stdout.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' | ')) || '（空）'}` + ` · stderr 末尾: ${maskCredentials(stderr.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' | ')) || '（空）'}`,
    );
    record(
        '记录的 url 来自宿主打印的同一入口 URL',
        saved !== null && printedUrl !== null && saved.url === printedUrl,
        saved && printedUrl ? (saved.url === printedUrl ? '打印与记录一致（值已脱敏）' : '打印与记录不一致（值已脱敏）') : '缺少记录或入口打印（值已脱敏）',
    );
    record(
        '记录保留旧字段并带本实例标记',
        saved !== null
            && typeof saved.base === 'string' && saved.base !== ''
            && typeof saved.updatedAt === 'string' && !Number.isNaN(Date.parse(saved.updatedAt))
            && typeof saved.pid === 'number' && typeof saved.instanceId === 'string' && saved.instanceId.length > 0,
        saved ? `字段: ${Object.keys(saved).join(', ')}` : '无记录',
    );
    record(
        '发布端没有出现可读性告警',
        saved !== null && !/siyuan-trex[:\]]\s*could not publish web url/i.test(`${stdout}\n${stderr}`),
        '日志只检查警告行；不含 token/地址',
    );
    record(
        '宿主日志没有拒绝 bundle 或兼容性错误',
        !/skipping profile bundle|is incompatible with dsh|Failed plugins|initial connection or tool synchronization failed/i.test(`${stdout}\n${stderr}\n${exitSignal ?? ''}`),
        '未出现 bundle 拒绝、插件激活失败或 MCP 启动失败',
    );

    if (saved) {
        let anonymous = null;
        let authenticated = null;
        try {
            anonymous = await httpProbe(new URL(saved.base).href);
        } catch {
            anonymous = null;
        }
        try {
            authenticated = await httpProbe(saved.url);
        } catch {
            authenticated = null;
        }
        record('无 token 访问根地址被拒绝（401）', anonymous?.status === 401, `status=${anonymous?.status ?? '请求失败'}`);
        record(
            '带 token 的入口地址可换到登录重定向与 cookie',
            authenticated !== null
                && authenticated.status >= 300 && authenticated.status < 400
                && authenticated.hasLocation && authenticated.hasCookie,
            authenticated
                ? `status=${authenticated.status} location=${authenticated.hasLocation ? '有' : '无'} set-cookie=${authenticated.hasCookie ? '有' : '无'}`
                : '请求失败',
        );
        record('发布期间及请求后宿主仍存活（思源内核缺席不致命）', !exited, exited ? `已退出 code=${exitCode} signal=${exitSignal}` : '仍运行');
    }

    if (!exited) {
        try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
        await Promise.race([waitForExit, delay(5000)]);
        if (!exited) {
            try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
            await Promise.race([waitForExit, delay(2000)]);
        }
    }
    if (exited) {
        // 强制结束不会触发正常卸载清理；删除临时文件后由外层整体清理临时目录。
    }
}

console.log(`\n  临时目录: ${workDir}`);
console.log('  正在调用 helper（真实 DSH + pnpm，通常 1–5 秒）…\n');

// ── 第一步：add ──
const added = callHelper('add');
record('helper 能启动', !added.run.error, added.run.error ? String(added.run.error) : `退出码 ${added.run.status}，耗时 ${added.elapsed}ms`);
record(
    'add 写回了结果文件',
    Boolean(added.reported),
    added.reported ? JSON.stringify(added.reported) : '（没有结果文件：runCli 的 process.exit 掐断了后续代码？）',
);
record('add 报告成功', added.reported?.ok === true, added.reported ? `ok=${added.reported.ok} exitCode=${added.reported.exitCode}` : '无结果');
if (!added.reported) printTail(added.run);

let manifest = readManifest();
const specifier = manifest?.dependencies?.[BUNDLE_PACKAGE];
record('profile dependency 已写入', Boolean(specifier), specifier ?? '（没有这条依赖）');
record('dsh.profile.bundles 已注册', (manifest?.dsh?.profile?.bundles ?? []).includes(BUNDLE_PACKAGE),
    (manifest?.dsh?.profile?.bundles ?? []).join(', '));
const installedDir = join(profileDir, 'node_modules', BUNDLE_PACKAGE);
record('node_modules 能解析到包', existsSync(join(installedDir, 'package.json')), installedDir);
record('暂存副本已复制', existsSync(join(staged, 'package.json')), staged);

// ── 第二步：在同一份隔离安装上启动真实 Web 宿主，验证 dsh-bundle 被接受并工作 ──
console.log('\n  正在验证真实 DSH 0.3 Web 宿主加载 bundle（隔离 DSH_HOME，不碰当前 profile）…\n');
if (added.reported?.ok === true) {
    await probeIsolatedHost();
} else {
    record('隔离 Web 宿主保持运行并写出地址记录', false, '跳过：add 未成功');
}

// ── 第三步：remove（回归点：pnpm remove 只认包名，传路径会 exit 1）──
console.log('\n  正在验证撤销：pnpm remove 必须用包名，不能用路径\n');
const removed = callHelper('remove');
record('remove 能启动', !removed.run.error, removed.run.error ? String(removed.run.error) : `退出码 ${removed.run.status}，耗时 ${removed.elapsed}ms`);
record('remove 报告成功', removed.reported?.ok === true,
    removed.reported ? `ok=${removed.reported.ok} exitCode=${removed.reported.exitCode}` : '无结果');
if (!removed.reported) printTail(removed.run);

manifest = readManifest();
record('依赖已移除', !manifest?.dependencies?.[BUNDLE_PACKAGE], manifest?.dependencies?.[BUNDLE_PACKAGE] ?? '（已无）');
record('bundle 注册已移除', !(manifest?.dsh?.profile?.bundles ?? []).includes(BUNDLE_PACKAGE),
    (manifest?.dsh?.profile?.bundles ?? []).join(', '));
record('node_modules 里已不存在', !existsSync(installedDir), installedDir);

// ── 汇总 ──
const failed = results.filter((entry) => !entry.ok);
console.log('\n\x1b[1m════════ 汇总 ════════\x1b[0m');
console.log(`  共 ${results.length} 项，\x1b[32m${results.length - failed.length} 通过\x1b[0m，` +
    `${failed.length ? '\x1b[31m' : ''}${failed.length} 失败\x1b[0m`);
console.log('  真实的 desktop profile 与 ~/.dsh/local-bundles 未被触碰。');

if (keep) {
    console.log(`\n  已保留临时目录: ${workDir}`);
} else {
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* Windows 上偶尔占用，忽略 */ }
}

process.exit(failed.length ? 1 : 0);
