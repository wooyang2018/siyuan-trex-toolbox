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
 *   ELECTRON_RUN_AS_NODE=1 "<DSH 可执行文件>" scripts/dsh-install-helper.mjs
 *
 * 断言四件事（每一条都对应一个曾经真实坏掉的点）：
 *   1. helper 把结论写进了 resultFile —— `runCli` 以 `process.exit` 收尾，
 *      它后面那行 `report({ok:true})` 永远不会执行，stdout 只有 pnpm 的噪音；
 *   2. profile 的 `dependencies` 里出现了这个包；
 *   3. `dsh.profile.bundles` 里也出现了这个包 —— 是 DSH 自己的 `reconcile()`
 *      写的，所以插件侧那一步只是兜底；
 *   4. `node_modules/<包>` 能解析到真实目录（link: 指向暂存副本）。
 *
 * 用法：
 *   pnpm probe:dsh                # 跑完清理临时目录
 *   pnpm probe:dsh -- --keep      # 保留临时目录，便于手工翻看
 *   pnpm probe:dsh -- --profile probe --exe "D:\...\DeepSeek Harness.exe"
 */
import { spawnSync } from 'node:child_process';
import {
    cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform, tmpdir } from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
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

const helperPath = join(ROOT, 'scripts', 'dsh-install-helper.mjs');
const bundleSource = join(ROOT, 'dsh-bundle');
record('helper 脚本存在', existsSync(helperPath), helperPath);
record('dsh-bundle 目录存在', existsSync(bundleSource), bundleSource);
if (!existsSync(helperPath) || !existsSync(bundleSource)) process.exit(1);

const workDir = mkdtempSync(join(tmpdir(), 'dsh-probe-'));
const dshHome = join(workDir, '.dsh');
const profileDir = join(dshHome, 'profiles', profile);
const staged = join(workDir, 'stage', BUNDLE_PACKAGE);
const resultFile = join(workDir, 'helper-result.json');
const pkgFile = join(profileDir, 'package.json');

mkdirSync(profileDir, { recursive: true });
writeFileSync(pkgFile, `${JSON.stringify({
    name: `dsh-profile-${profile}`,
    private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
}, null, 2)}\n`, 'utf8');
cpSync(bundleSource, staged, { recursive: true });

const spec = JSON.stringify({ op: 'add', profile, target: staged, resultFile });
console.log(`\n  临时目录: ${workDir}`);
console.log('  正在调用 helper（真实 DSH + pnpm，通常 1–5 秒）…\n');

const started = Date.now();
const run = spawnSync(executable, [helperPath, spec], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: dshHome },
    encoding: 'utf8',
    timeout: 300_000,
});
const elapsed = Date.now() - started;

if (run.error) {
    record('helper 能启动', false, String(run.error));
} else {
    record('helper 能启动', true, `退出码 ${run.status}，耗时 ${elapsed}ms`);
}

// 1) 结果文件：协议的成败就看这一条
let reported = null;
try {
    reported = JSON.parse(readFileSync(resultFile, 'utf8'));
} catch {
    reported = null;
}
record(
    'helper 写回了结果文件',
    Boolean(reported),
    reported ? JSON.stringify(reported) : '（没有结果文件：runCli 的 process.exit 掐断了后续代码？）',
);
record('结果文件报告成功', reported?.ok === true, reported ? `ok=${reported.ok} exitCode=${reported.exitCode}` : '无结果');

if (!reported) {
    const stdoutTail = (run.stdout ?? '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
    const stderrTail = (run.stderr ?? '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
    console.log(`\n  stdout 末尾: ${stdoutTail || '（空）'}`);
    console.log(`  stderr 末尾: ${stderrTail || '（空）'}`);
}

// 2) profile 依赖
let manifest = null;
try {
    manifest = JSON.parse(readFileSync(pkgFile, 'utf8'));
} catch {
    manifest = null;
}
const specifier = manifest?.dependencies?.[BUNDLE_PACKAGE];
record('profile dependency 已写入', Boolean(specifier), specifier ?? '（没有这条依赖）');

// 3) bundle 注册（DSH 的 reconcile 写的，不是本脚本写的）
const bundles = manifest?.dsh?.profile?.bundles ?? [];
record('dsh.profile.bundles 已注册', bundles.includes(BUNDLE_PACKAGE), bundles.join(', '));

// 4) node_modules 解析
const resolved = join(profileDir, 'node_modules', BUNDLE_PACKAGE);
let resolvedReal = '';
try {
    resolvedReal = realpathSync(resolved);
} catch {
    resolvedReal = '';
}
let linkKind = '';
try {
    linkKind = lstatSync(resolved).isSymbolicLink() ? 'symlink' : 'directory';
} catch {
    linkKind = '（缺失）';
}
record('node_modules 能解析到包', existsSync(join(resolved, 'package.json')), `${linkKind} → ${resolvedReal || resolved}`);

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
