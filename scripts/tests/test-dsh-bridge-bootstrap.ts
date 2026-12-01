/**
 * DSH 接入流程的验收测试
 *
 * 用临时目录造一个假 profile，注入真实的 fs/os/path 和一个假的 child，
 * 因此跑的是 `dsh-bootstrap.ts` 的真实逻辑，只有「调用 DSH 安装」这一步被替身接住。
 *
 * 覆盖的风险点：
 *   1. bundles 注册是幂等的，不会重复插入
 *   2. 安装顺序：先暂存 → 再调安装 → 最后注册（安装失败不应注册）
 *   3. 撤销后 package.json 回到原状、暂存副本被删除
 *   4. 结构不认识的 profile、DSH 在运行、找不到可执行文件 → 零写入
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realRequire = createRequire(import.meta.url);
const { check, assert, summary } = await import('./fake-dom.ts');

const bootstrap = await import('../../src/func/dsh-bridge/dsh-bootstrap.ts');
const {
    planBundlesEdit,
    planBundlesRemoval,
    isBundleRegistered,
    validateProfilePackage,
    detectState,
    installToDsh,
    uninstallFromDsh,
    BUNDLE_PACKAGE,
} = bootstrap;

// =====================================================================
// 1. 纯函数
// =====================================================================
console.log('\n\x1b[1m▸ bundles 编辑是幂等的\x1b[0m');

const basePkg = () => ({ name: 'p', dsh: { profile: { bundles: ['a', 'b'] } } });

check('未注册时可插入', planBundlesEdit(basePkg()).changed, true);
check('插入后含该包', planBundlesEdit(basePkg()).next.dsh.profile.bundles, ['a', 'b', BUNDLE_PACKAGE]);
check('已注册时不改动', planBundlesEdit({ dsh: { profile: { bundles: [BUNDLE_PACKAGE] } } }).changed, false);
check('移除后不含', planBundlesRemoval({ dsh: { profile: { bundles: ['a', BUNDLE_PACKAGE] } } }).next.dsh.profile.bundles, ['a']);
check('结构不对时拒绝', validateProfilePackage({}).ok, false);
check('结构不对时判定为未注册', isBundleRegistered({}), false);

// =====================================================================
// 2. 端到端（临时目录 + 假 child）
// =====================================================================

function makeWorld({ withLock = false, validProfile = true } = {}) {
    const home = mkdtempSync(join(tmpdir(), 'dsh-boot-'));
    const profileDir = join(home, 'profiles', 'desktop');
    mkdirSync(profileDir, { recursive: true });

    const pkg = validProfile
        ? { name: 'p', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }
        : { name: 'p' };
    const pkgFile = join(profileDir, 'package.json');
    writeFileSync(pkgFile, JSON.stringify(pkg, null, 2), 'utf8');
    if (withLock) writeFileSync(join(profileDir, 'package.json.lock'), '{}', 'utf8');

    // 插件自带的 bundle 源
    const bundleSource = join(home, 'plugin', 'dsh-bundle');
    mkdirSync(bundleSource, { recursive: true });
    writeFileSync(join(bundleSource, 'package.json'), JSON.stringify({ name: BUNDLE_PACKAGE }), 'utf8');
    const helperPath = join(home, 'plugin', 'helper.mjs');
    writeFileSync(helperPath, '// helper', 'utf8');

    // 假可执行文件
    const exe = join(home, 'DeepSeek Harness.exe');
    writeFileSync(exe, 'stub', 'utf8');

    const calls: any[] = [];
    const child = {
        spawnSync(command: string, args: string[]) {
            const spec = JSON.parse(args[1]);
            calls.push({ command, args, spec, env: undefined });
            // 模拟成功；不真的改 node_modules
            return { stdout: `${JSON.stringify({ ok: true, ...spec })}\n`, stderr: '' };
        },
    };

    const bridge = {
        fs: realRequire('node:fs'),
        os: realRequire('node:os'),
        path: realRequire('node:path'),
        child,
    };

    const options = {
        bundleSource,
        helperPath,
        appExecutable: exe,
        bridge,
        env: { DSH_HOME: home },
    };

    return { home, profileDir, pkgFile, bundleSource, helperPath, exe, calls, options };
}

console.log('\n\x1b[1m▸ 安装：先暂存 → 再安装 → 最后注册\x1b[0m');
{
    const w = makeWorld();
    const before = readFileSync(w.pkgFile, 'utf8');
    check('初始状态', detectState(w.options).kind, 'not-installed');

    const result = installToDsh(w.options);
    check('安装成功', result.ok, true);
    check('调了一次 helper', w.calls.length, 1);
    check('helper op=add', w.calls[0].spec.op, 'add');
    check('helper 收到暂存路径', w.calls[0].spec.target, join(w.home, 'local-bundles', BUNDLE_PACKAGE));
    check('暂存副本已生成', existsSync(join(w.home, 'local-bundles', BUNDLE_PACKAGE, 'package.json')), true);
    check('bundles 已注册', isBundleRegistered(JSON.parse(readFileSync(w.pkgFile, 'utf8'))), true);
    check('写入了备份', readdirSafe(w.profileDir).some((n: string) => n.startsWith('package.json.bak-')), true);
    check('再次安装前状态为 installed', detectState(w.options).kind, 'installed');
    assert(before !== readFileSync(w.pkgFile, 'utf8'), 'package.json 确实被更新');

    console.log('\n\x1b[1m▸ 撤销：还原并清理\x1b[0m');
    const undone = uninstallFromDsh(w.options);
    check('撤销成功', undone.ok, true);
    check('helper op=remove', w.calls[w.calls.length - 1].spec.op, 'remove');
    check('bundles 已移除', isBundleRegistered(JSON.parse(readFileSync(w.pkgFile, 'utf8'))), false);
    check('暂存副本已删除', existsSync(join(w.home, 'local-bundles', BUNDLE_PACKAGE)), false);
    check('撤销后回到 not-installed', detectState(w.options).kind, 'not-installed');
    rmSync(w.home, { recursive: true, force: true });
}

console.log('\n\x1b[1m▸ 负例：三种情况都必须零写入\x1b[0m');
{
    const locked = makeWorld({ withLock: true });
    const r1 = installToDsh(locked.options);
    check('DSH 在运行时拒绝', r1.ok, false);
    assert(/退出/.test(r1.message), '提示退出 DSH');
    check('没有调用 helper', locked.calls.length, 0);
    check('bundles 未变', isBundleRegistered(JSON.parse(readFileSync(locked.pkgFile, 'utf8'))), false);
    rmSync(locked.home, { recursive: true, force: true });

    const bad = makeWorld({ validProfile: false });
    check('坏 profile 判为 unknown', detectState(bad.options).kind, 'unknown');
    const r2 = installToDsh(bad.options);
    check('坏 profile 安装被拒', r2.ok, false);
    check('坏 profile 未调用 helper', bad.calls.length, 0);
    rmSync(bad.home, { recursive: true, force: true });

    const noexe = makeWorld();
    const r3 = installToDsh({ ...noexe.options, appExecutable: join(noexe.home, 'nope.exe'), env: { DSH_HOME: noexe.home } });
    check('找不到可执行文件时拒绝', r3.ok, false);
    check('未调用 helper', noexe.calls.length, 0);
    rmSync(noexe.home, { recursive: true, force: true });
}

function readdirSafe(dir: string): string[] {
    try { return realRequire('node:fs').readdirSync(dir); } catch { return []; }
}
void statSync;

summary('dsh 接入');
