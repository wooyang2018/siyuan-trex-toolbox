/**
 * DSH 接入流程的验收测试
 *
 * 用临时目录造一个假 profile，注入真实的 fs/os/path 和一个假的 child，
 * 因此跑的是 `dsh-bootstrap.ts` 的真实逻辑，只有「调用 DSH 安装」这一步被替身接住。
 *
 * 覆盖的风险点：
 *   1. bundles 注册是幂等的，不会重复插入
 *   2. 安装顺序：先暂存 → 再调安装 → 最后校验（安装失败不应注册）
 *   3. helper 的结论只走 resultFile —— runCli 以 process.exit 收尾，stdout 只有 pnpm 噪音
 *   4. 「DSH 是否在运行」看地址还在不在响应，而不是记录文件是否存在
 *   5. 已接入时 install 是零写入的 no-op（不覆盖用户的 link: 依赖）
 *   6. 撤销后 package.json 回到原状、暂存副本被删除
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync, symlinkSync, lstatSync, unlinkSync, cpSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const realRequire = createRequire(import.meta.url);
const { check, assert, summary } = await import('./fake-dom.ts');

const bootstrap = await import('../../src/func/dsh-bridge/dsh-bootstrap.ts');
const {
    planBundlesEdit,
    planBundlesRemoval,
    isBundleRegistered,
    validateProfilePackage,
    detectState,
    detectRunning,
    detectBundleDrift,
    inspectPackage,
    probeExecutable,
    executableFromSelection,
    installToDsh,
    uninstallFromDsh,
    updateInstalledBundle,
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

const RECORD = { url: 'http://127.0.0.1:2449/?token=abc', base: 'http://127.0.0.1:2449', updatedAt: new Date().toISOString(), pid: 1234 };

function makeWorld(options = {}) {
    const {
        withLock = false,
        withRecord = true,
        validProfile = true,
        helper = 'ok',
        dshRegisters = false,
        // 默认「端口已经没人听」：多数用例只关心接入逻辑本身
        probe = async () => 'dead',
    } = options;

    const home = mkdtempSync(join(tmpdir(), 'dsh-boot-'));
    const profileDir = join(home, 'profiles', 'desktop');
    mkdirSync(profileDir, { recursive: true });

    const pkg = validProfile
        ? { name: 'p', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }
        : { name: 'p' };
    const pkgFile = join(profileDir, 'package.json');
    writeFileSync(pkgFile, JSON.stringify(pkg, null, 2), 'utf8');
    if (withLock) writeFileSync(join(profileDir, 'package.json.lock'), '{}', 'utf8');
    // 记录文件：DSH 启动时写、崩溃才残留；是否在运行只看地址还响不响应
    if (withRecord) writeFileSync(join(home, 'siyuan-web-url.json'), JSON.stringify(RECORD), 'utf8');

    // 插件自带的 bundle 源
    const bundleSource = join(home, 'plugin', 'dsh-bundle');
    mkdirSync(bundleSource, { recursive: true });
    writeFileSync(join(bundleSource, 'package.json'), JSON.stringify({ name: BUNDLE_PACKAGE }), 'utf8');
    const helperPath = join(home, 'plugin', 'helper.mjs');
    writeFileSync(helperPath, '// helper', 'utf8');

    // 假可执行文件
    const exe = join(home, 'DeepSeek Harness.exe');
    writeFileSync(exe, 'stub', 'utf8');

    const calls = [];

    /** 模拟 DSH：写依赖 + node_modules 链接 +（可选）自己注册 bundle，并把结论写进 resultFile */
    const applyInstall = (spec) => {
        const manifest = JSON.parse(readFileSync(pkgFile, 'utf8'));
        manifest.dependencies = { ...(manifest.dependencies ?? {}), [BUNDLE_PACKAGE]: `link:${spec.target}` };
        if (dshRegisters) {
            manifest.dsh.profile.bundles = [...new Set([...manifest.dsh.profile.bundles, BUNDLE_PACKAGE])];
        }
        writeFileSync(pkgFile, JSON.stringify(manifest, null, 2), 'utf8');
        // pnpm 对目录依赖建的是链接，而不是复制 —— 用 junction 还原这个语义
        const installed = join(profileDir, 'node_modules', BUNDLE_PACKAGE);
        mkdirSync(dirname(installed), { recursive: true });
        rmSync(installed, { recursive: true, force: true });
        try {
            symlinkSync(spec.target, installed, 'junction');
        } catch {
            cpSync(spec.target, installed, { recursive: true });
        }
    };

    const applyRemove = () => {
        const manifest = JSON.parse(readFileSync(pkgFile, 'utf8'));
        if (manifest.dependencies) delete manifest.dependencies[BUNDLE_PACKAGE];
        manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((name) => name !== BUNDLE_PACKAGE);
        writeFileSync(pkgFile, JSON.stringify(manifest, null, 2), 'utf8');
        const installed = join(profileDir, 'node_modules', BUNDLE_PACKAGE);
        try {
            if (lstatSync(installed).isSymbolicLink()) unlinkSync(installed);
            else rmSync(installed, { recursive: true, force: true });
        } catch {
            // 本来就没有
        }
    };

    const child = {
        spawnSync(command, args) {
            const spec = JSON.parse(args[1]);
            calls.push({ command, args, spec });

            if (helper === 'silent') {
                // helper 被 process.exit 掐断，什么结论都没留下，stdout 只有 pnpm 的噪音
                return { status: 0, stdout: 'Lockfile is up to date\nDone in 12ms using pnpm\n', stderr: '' };
            }
            if (helper === 'fail') {
                if (spec.resultFile) writeFileSync(spec.resultFile, JSON.stringify({ ok: false, exitCode: 1 }), 'utf8');
                return { status: 1, stdout: '', stderr: 'ERR_PNPM something broke' };
            }
            // ok
            if (spec.op === 'add') applyInstall(spec);
            else applyRemove();
            if (spec.resultFile) writeFileSync(spec.resultFile, JSON.stringify({ ok: true, exitCode: 0 }), 'utf8');
            return { status: 0, stdout: 'Done in 12ms using pnpm\n', stderr: '' };
        },
    };

    const bridge = {
        fs: realRequire('node:fs'),
        os: realRequire('node:os'),
        path: realRequire('node:path'),
        child,
    };

    const bootstrapOptions = {
        bundleSource,
        helperPath,
        appExecutable: exe,
        bridge,
        env: { DSH_HOME: home },
        probe,
    };

    return { home, profileDir, pkgFile, bundleSource, helperPath, exe, calls, options: bootstrapOptions };
}

const cleanup = (world) => rmSync(world.home, { recursive: true, force: true });
const readPkg = (world) => JSON.parse(readFileSync(world.pkgFile, 'utf8'));

// ── detectState 的三种落地状态 ──
console.log('\n\x1b[1m▸ detectState 区分「注册 / 已解析 / 没装」\x1b[0m');
{
    const world = makeWorld();
    check('初始状态', detectState(world.options).kind, 'not-installed');

    const registeredOnly = makeWorld();
    const manifest = readPkg(registeredOnly);
    manifest.dsh.profile.bundles.push(BUNDLE_PACKAGE);
    writeFileSync(registeredOnly.pkgFile, JSON.stringify(manifest, null, 2), 'utf8');
    check('只有注册、没有依赖', detectState(registeredOnly.options).kind, 'registered-only');

    const installed = makeWorld();
    const manifest2 = readPkg(installed);
    manifest2.dsh.profile.bundles.push(BUNDLE_PACKAGE);
    manifest2.dependencies = { [BUNDLE_PACKAGE]: 'link:E:/x/dsh-bundle' };
    writeFileSync(installed.pkgFile, JSON.stringify(manifest2, null, 2), 'utf8');
    mkdirSync(join(installed.profileDir, 'node_modules', BUNDLE_PACKAGE), { recursive: true });
    writeFileSync(join(installed.profileDir, 'node_modules', BUNDLE_PACKAGE, 'package.json'),
        JSON.stringify({ name: BUNDLE_PACKAGE }), 'utf8');
    const state = detectState(installed.options);
    check('注册 + 依赖可解析', state.kind, 'installed');
    check('报告依赖写法', state.status.specifier, 'link:E:/x/dsh-bundle');

    check('结构不认识的 profile 判为 unknown',
        detectState(makeWorld({ validProfile: false }).options).kind, 'unknown');

    check('inspectPackage 是纯读',
        inspectPackage(world.options.bridge, {
            profile: 'desktop', profileDir: world.profileDir, staged: '',
        }, readPkg(world)).registered,
        false);

    for (const w of [world, registeredOnly, installed]) cleanup(w);
}

// ── 可执行文件探测 ──
console.log('\n\x1b[1m▸ 可执行文件：先探测，优先确认「旁边有 resources/app.asar」的那个\x1b[0m');
{
    const world = makeWorld();
    const probe = probeExecutable(world.options);
    check('显式路径直接生效', probe.path, world.exe);
    check('没有 app.asar 不算确认', probe.verified, false);
    check('候选里含显式路径', probe.candidates.includes(world.exe), true);

    const realRoot = join(world.home, 'real-dsh');
    mkdirSync(join(realRoot, 'resources', 'app.asar'), { recursive: true });
    const realExe = join(realRoot, 'DeepSeek Harness.exe');
    writeFileSync(realExe, 'stub', 'utf8');
    const confirmed = probeExecutable({ ...world.options, appExecutable: realExe });
    check('app.asar 存在时确认安装', confirmed.verified, true);
    check('返回确认过的路径', confirmed.path, realExe);
    cleanup(world);
}

// ── 选中项归一化：macOS 的 .app ──
console.log('\n\x1b[1m▸ 选中项归一化：macOS 的 .app 落到包内可执行文件\x1b[0m');
{
    const world = makeWorld();
    const app = join(world.home, 'Applications', 'DeepSeek Harness.app');
    const macos = join(app, 'Contents', 'MacOS');
    mkdirSync(macos, { recursive: true });
    writeFileSync(join(macos, 'DeepSeek Harness'), 'stub', 'utf8');
    mkdirSync(join(app, 'Contents', 'Resources', 'app.asar'), { recursive: true });

    const mac = { ...world.options, platform: 'darwin' };
    const fromBundle = probeExecutable({ ...mac, appExecutable: app });
    check('选 .app 也能落到可执行文件', fromBundle.path, join(macos, 'DeepSeek Harness'));
    check('.app 的 app.asar 位置被认出来', fromBundle.verified, true);
    check('候选报的是实际探测的路径', fromBundle.candidates, [join(macos, 'DeepSeek Harness')]);

    const fromBinary = probeExecutable({ ...mac, appExecutable: join(macos, 'DeepSeek Harness') });
    check('直接选包内二进制同样确认', fromBinary.verified, true);

    // 包内没有 app.asar：能跑，但不该说「确认」
    const bare = join(world.home, 'Bare.app');
    mkdirSync(join(bare, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(join(bare, 'Contents', 'MacOS', 'Bare'), 'stub', 'utf8');
    const unverified = probeExecutable({ ...mac, appExecutable: bare });
    check('没有 app.asar 不算确认', unverified.verified, false);
    check('但仍报告找到可执行文件', unverified.path, join(bare, 'Contents', 'MacOS', 'Bare'));

    // 包里没有可执行文件：不能把目录当程序去 spawn
    const hollow = join(world.home, 'Hollow.app');
    mkdirSync(hollow, { recursive: true });
    check('.app 里没有可执行文件 → 找不到', probeExecutable({ ...mac, appExecutable: hollow }).path, null);

    // Windows「复制为路径」会带引号；.app 形状只在 darwin 下展开
    check('剥掉首尾引号',
        executableFromSelection('"D:/x/DeepSeek Harness.exe"', 'win32'), 'D:/x/DeepSeek Harness.exe');
    check('win32 不动 .app 形状的字符串',
        executableFromSelection('C:/x/A.app', 'win32'), 'C:/x/A.app');
    cleanup(world);
}

// ── 安装成功路径 ──
console.log('\n\x1b[1m▸ 安装：先暂存 → 再安装 → 最后校验注册\x1b[0m');
{
    const world = makeWorld();
    const result = await installToDsh(world.options);

    check('安装成功', result.ok, true);
    check('调了一次 helper', world.calls.length, 1);
    check('helper op=add', world.calls[0].spec.op, 'add');
    check('helper 收到暂存路径', world.calls[0].spec.target, join(world.home, 'local-bundles', BUNDLE_PACKAGE));
    assert(typeof world.calls[0].spec.resultFile === 'string' && world.calls[0].spec.resultFile.length > 0,
        'helper 拿到了 resultFile');
    check('暂存副本已生成', existsSync(join(world.home, 'local-bundles', BUNDLE_PACKAGE, 'package.json')), true);
    check('bundles 已补写注册', isBundleRegistered(readPkg(world)), true);
    check('写入了备份', readdirSafe(world.profileDir).some((n) => n.startsWith('package.json.bak-')), true);
    check('装完状态为 installed', detectState(world.options).kind, 'installed');
    assert(result.steps.some((step) => step.startsWith('verified')), 'steps 里记录了校验结果');
    cleanup(world);
}

// ── 已接入是 no-op ──
console.log('\n\x1b[1m▸ 已接入时再点「接入」：零写入\x1b[0m');
{
    const world = makeWorld({ dshRegisters: true });
    const first = await installToDsh(world.options);
    check('第一次安装成功', first.ok, true);
    const callsAfterFirst = world.calls.length;
    const bytesAfterFirst = readFileSync(world.pkgFile, 'utf8');

    const second = await installToDsh(world.options);
    check('第二次仍返回 ok', second.ok, true);
    check('提示无需重复', second.message, '已接入，无需重复操作');
    check('没有再次 spawn helper', world.calls.length, callsAfterFirst);
    assert(bytesAfterFirst === readFileSync(world.pkgFile, 'utf8'), 'package.json 未被改写');
    // DSH 自己注册过 bundles，兜底步骤应识别出来
    assert(first.steps.some((step) => step.includes('已含该包')), '步骤里说明 DSH 已注册');
    cleanup(world);
}

// ── 存活判定矩阵 ──
console.log('\n\x1b[1m▸ 「DSH 是否在运行」：看地址响应，不看文件存在\x1b[0m');
{
    const locked = makeWorld({ withLock: true });
    check('lock 存在 → 运行中', (await detectRunning(locked.options)).running, true);
    const r1 = await installToDsh(locked.options);
    check('运行中的 DSH 也允许安装（由 HMR 热启用）', r1.ok, true);
    check('运行中安装会调用 helper', locked.calls.length > 0, true);
    check('安装后 bundles 已登记', isBundleRegistered(readPkg(locked)), true);
    cleanup(locked);

    const staleRecord = makeWorld({ probe: async () => 'dead' });
    check('记录在但端口已死 → 已退出', (await detectRunning(staleRecord.options)).running, false);
    const r2 = await installToDsh(staleRecord.options);
    check('探到已退出就放行', r2.ok, true);
    cleanup(staleRecord);

    const alive = makeWorld({ probe: async () => 'alive' });
    const r3 = await installToDsh(alive.options);
    check('探到还在响应也允许安装', r3.ok, true);
    check('运行中安装只给简短结果', r3.message, '已接入 profile「desktop」');
    check('已调用 helper', alive.calls.length > 0, true);
    cleanup(alive);

    const unknown = makeWorld({ probe: async () => 'unknown' });
    check('判断不了 → 保守算在运行', (await detectRunning(unknown.options)).running, true);
    const r4 = await installToDsh(unknown.options);
    check('判断不了时也允许安装', r4.ok, true);
    cleanup(unknown);

    const noRecord = makeWorld({ withRecord: false });
    check('没有记录 → 视为已退出', (await detectRunning(noRecord.options)).running, false);
    cleanup(noRecord);

    const urlOnly = makeWorld();
    writeFileSync(join(urlOnly.home, 'siyuan-web-url.json'), JSON.stringify({ url: RECORD.url }), 'utf8');
    check('记录缺 base 时不拿 url 顶替 → 视为已退出', (await detectRunning(urlOnly.options)).running, false);
    cleanup(urlOnly);

    const forced = makeWorld({ withLock: true });
    const r5 = await installToDsh({ ...forced.options, assumeClosed: true });
    check('强制接入越过存活判定', r5.ok, true);
    cleanup(forced);
}

// ── 坏 profile / 找不到可执行文件 ──
console.log('\n\x1b[1m▸ 负例：坏 profile、缺可执行文件都必须零写入\x1b[0m');
{
    const bad = makeWorld({ validProfile: false });
    const r1 = await installToDsh(bad.options);
    check('坏 profile 安装被拒', r1.ok, false);
    check('坏 profile 未调用 helper', bad.calls.length, 0);
    cleanup(bad);

    const noexe = makeWorld();
    const r2 = await installToDsh({
        ...noexe.options,
        appExecutable: join(noexe.home, 'nope.exe'),
        env: { DSH_HOME: noexe.home },
    });
    check('找不到可执行文件时拒绝', r2.ok, false);
    check('未调用 helper', noexe.calls.length, 0);
    cleanup(noexe);
}

// ── helper 结果协议 ──
console.log('\n\x1b[1m▸ helper 结论：只认结果文件\x1b[0m');
{
    const failed = makeWorld({ helper: 'fail' });
    const r1 = await installToDsh(failed.options);
    check('helper 报失败 → 安装失败', r1.ok, false);
    assert(/ERR_PNPM/.test(r1.message), '把 pnpm 的 stderr 片段带进消息');
    check('失败时不注册 bundle', isBundleRegistered(readPkg(failed)), false);
    check('失败前已暂存（留给下次复用）', existsSync(join(failed.home, 'local-bundles', BUNDLE_PACKAGE)), true);
    cleanup(failed);

    const silent = makeWorld({ helper: 'silent' });
    const r2 = await installToDsh(silent.options);
    check('helper 没有结论 → 安装失败', r2.ok, false);
    assert(/没有返回结果/.test(r2.message), '提示缺失结论而不是把 pnpm 输出当错误');
    check('未注册 bundle', isBundleRegistered(readPkg(silent)), false);
    cleanup(silent);
}

// ── bundle 漂移与一键更新 ──
console.log('\n\x1b[1m▸ bundle 漂移：比内容指纹，不比 mtime\x1b[0m');
{
    const world = makeWorld({ dshRegisters: true });
    writeFileSync(join(world.bundleSource, 'index.js'), '// v1\n', 'utf8');
    await installToDsh(world.options);

    const same = detectBundleDrift(world.options);
    check('刚装完是一致的', same.available, true);
    check('没有更新', same.changed, false);
    check('读到了源版本', typeof same.sourceVersion, 'string');

    // 插件升级：源 bundle 内容变了，暂存副本没变
    writeFileSync(join(world.bundleSource, 'index.js'), '// v2\n', 'utf8');
    check('源变了就算有更新', detectBundleDrift(world.options).changed, true);

    // update 需要读写文件与探测，因此是 async
    const updated = await updateInstalledBundle(world.options);
    check('一键更新成功', updated.ok, true);
    check('更新后重新一致', detectBundleDrift(world.options).changed, false);
    check('暂存副本内容已刷新',
        readFileSync(join(world.home, 'local-bundles', BUNDLE_PACKAGE, 'index.js'), 'utf8'), '// v2\n');
    cleanup(world);
}

// ── 运行中更新：原子提交，不触碰不完整状态 ──
console.log('\n\x1b[1m▸ 更新：DSH 在跑时直接原子更新，不要求退出\x1b[0m');
{
    const world = makeWorld({ dshRegisters: true, probe: async () => 'alive' });
    writeFileSync(join(world.bundleSource, 'index.js'), '// v1\n', 'utf8');
    await installToDsh({ ...world.options, assumeClosed: true });

    writeFileSync(join(world.bundleSource, 'index.js'), '// v2\n', 'utf8');
    check('确实有更新', detectBundleDrift(world.options).changed, true);

    const updated = await updateInstalledBundle(world.options);
    check('DSH 在跑时更新成功', updated.ok, true);
    check('更新成功只给一句结果', updated.message, 'bundle 已更新');
    check('暂存副本已刷新为 v2',
        readFileSync(join(world.home, 'local-bundles', BUNDLE_PACKAGE, 'index.js'), 'utf8'), '// v2\n');
    check('没有遗留临时副本',
        readdirSync(join(world.home, 'local-bundles')).filter((n) => n.startsWith(`${BUNDLE_PACKAGE}.next-`)), []);
    check('更新后内容指纹一致', detectBundleDrift(world.options).changed, false);

    const forced = await updateInstalledBundle({ ...world.options, assumeClosed: true });
    check('用户确认已退出后可以更新', forced.ok, true);
    check('内容真的刷新了',
        readFileSync(join(world.home, 'local-bundles', BUNDLE_PACKAGE, 'index.js'), 'utf8'), '// v2\n');
    cleanup(world);
}

// ── 撤销 ──
console.log('\n\x1b[1m▸ 撤销：还原并清理\x1b[0m');
{
    const world = makeWorld({ dshRegisters: true });
    await installToDsh(world.options);
    const undone = await uninstallFromDsh(world.options);
    check('撤销成功', undone.ok, true);
    check('helper op=remove', world.calls[world.calls.length - 1].spec.op, 'remove');
    check('remove 交给 pnpm 的是包名而不是路径',
        world.calls[world.calls.length - 1].spec.packageName, BUNDLE_PACKAGE);
    check('bundles 已移除', isBundleRegistered(readPkg(world)), false);
    check('依赖已移除', readPkg(world).dependencies?.[BUNDLE_PACKAGE] ?? null, null);
    check('暂存副本已删除', existsSync(join(world.home, 'local-bundles', BUNDLE_PACKAGE)), false);
    check('撤销后回到 not-installed', detectState(world.options).kind, 'not-installed');

    const again = await uninstallFromDsh(world.options);
    check('重复撤销是 no-op', again.ok, true);
    assert(/无需撤销/.test(again.message), '说明没有可撤销的东西');
    cleanup(world);
}

console.log('\n\x1b[1m▸ 只登记过、没有依赖时：跳过 pnpm remove，只清理登记\x1b[0m');
{
    const world = makeWorld();
    const manifest = readPkg(world);
    manifest.dsh.profile.bundles.push(BUNDLE_PACKAGE);
    writeFileSync(world.pkgFile, JSON.stringify(manifest, null, 2), 'utf8');
    check('这种状态是 registered-only', detectState(world.options).kind, 'registered-only');

    const undone = await uninstallFromDsh(world.options);
    check('撤销成功', undone.ok, true);
    check('没有调用 pnpm（helper）', world.calls.length, 0);
    check('bundles 已清理', isBundleRegistered(readPkg(world)), false);
    cleanup(world);
}

function readdirSafe(dir) {
    try { return realRequire('node:fs').readdirSync(dir); } catch { return []; }
}
void statSync;

summary('dsh 接入');
