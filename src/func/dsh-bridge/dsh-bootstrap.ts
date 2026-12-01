/**
 * 让思源插件把 `siyuan-trex-dsh-bundle` 接进一个 DSH profile。
 *
 * 三条设计与 DSH 的既有实现对齐，而不是另造一套：
 *
 * 1. **安装走 DSH 自己的 CLI 代码。** 桌面 profile 被 `rejectElectronProfile`
 *    拦住，但那个守卫只由 `runCli` 的 `manageDesktopProfile` 参数控制。helper
 *    在 DSH 的 Electron 运行时里 import `lib/bin.js` 并调用 `runCli`，因此拿到
 *    文件锁、兼容性预检、`pnpm add` 和链接创建 —— 与本机 Host 安装走的同一段代码。
 * 2. **bundle 注册要单独做。** `dsh plugin` 只是把参数转发给 pnpm
 *    （`args.ts` 的原话），不动 `dsh.profile.bundles`；而组合顺序完全由那个数组
 *    决定（`profile-boot.ts`）。所以装完依赖必须自己把名字写进数组。
 * 3. **安装源放在持久位置。** profile 会记住安装源，pnpm 之后可能重新 materialize；
 *    指向插件目录或 checkout 的路径一旦消失，后续安装就会失败。所以先复制到
 *    `~/.dsh/local-bundles/<包名>`，再让 profile 记录那个路径。
 *
 * 所有写入都要求 DSH 已退出：运行中的 Host 持有已加载的插件文件，pnpm 靠改名
 * 替换目录，冲突会表现为 `EPERM`；桌面 profile 也由应用独占管理。
 */
export const BUNDLE_PACKAGE = 'siyuan-trex-dsh-bundle';

const STAGE_ROOT = 'local-bundles';
const LOCK_FILE = 'package.json.lock';

/** 依赖注入点：测试用真实 fs/os/path，生产从 window.require 取 */
export interface NodeBridge {
    fs: any;
    os: any;
    path: any;
    child: any;
}

export interface BootstrapOptions {
    /** 插件自带的 dsh-bundle 目录（dist/dsh-bundle） */
    bundleSource: string;
    /** 插件自带的 helper 脚本（dist/dsh-install-helper.mjs） */
    helperPath: string;
    /** DSH 可执行文件；未给则自动探测 */
    appExecutable?: string;
    /** 目标 profile；未给则优先 desktop */
    profile?: string;
    /** 覆盖 Node 能力（测试） */
    bridge?: NodeBridge;
    /** 覆盖环境变量（测试） */
    env?: Record<string, string | undefined>;
    /** 测试用：跳过「DSH 是否在运行」的探测 */
    assumeClosed?: boolean;
}

export interface DshTarget {
    profile: string;
    profileDir: string;
    staged: string;
}

export type DshState =
    | { kind: 'installed'; target: DshTarget }
    | { kind: 'not-installed'; target: DshTarget }
    | { kind: 'unknown'; reason: string };

export interface StepResult {
    ok: boolean;
    message: string;
    steps: string[];
}

// =====================================================================
// 纯函数（可单测，不碰 IO）
// =====================================================================

/** profile 的结构是否是认识的形状 */
export function validateProfilePackage(pkg: any): { ok: boolean; reason?: string } {
    if (!pkg || typeof pkg !== 'object') return { ok: false, reason: 'package.json 不是对象' };
    const profile = pkg.dsh?.profile;
    if (!profile || typeof profile !== 'object') return { ok: false, reason: '缺少 dsh.profile' };
    if (!Array.isArray(profile.bundles)) return { ok: false, reason: 'dsh.profile.bundles 不是数组' };
    return { ok: true };
}

export function isBundleRegistered(pkg: any, name = BUNDLE_PACKAGE): boolean {
    return Array.isArray(pkg?.dsh?.profile?.bundles) && pkg.dsh.profile.bundles.includes(name);
}

/** 把包名追加进 bundles；已存在则原样返回（幂等） */
export function planBundlesEdit(pkg: any, name = BUNDLE_PACKAGE): { next: any; changed: boolean } {
    const check = validateProfilePackage(pkg);
    if (!check.ok) return { next: pkg, changed: false };
    if (isBundleRegistered(pkg, name)) return { next: pkg, changed: false };
    const next = JSON.parse(JSON.stringify(pkg));
    next.dsh.profile.bundles.push(name);
    return { next, changed: true };
}

/** 从 bundles 移除；不存在则原样返回 */
export function planBundlesRemoval(pkg: any, name = BUNDLE_PACKAGE): { next: any; changed: boolean } {
    if (!isBundleRegistered(pkg, name)) return { next: pkg, changed: false };
    const next = JSON.parse(JSON.stringify(pkg));
    next.dsh.profile.bundles = next.dsh.profile.bundles.filter((entry: string) => entry !== name);
    return { next, changed: true };
}

// =====================================================================
// IO
// =====================================================================

function resolveBridge(options: BootstrapOptions): NodeBridge | null {
    if (options.bridge) return options.bridge;
    const req = (globalThis as any)?.window?.require;
    if (typeof req !== 'function') return null;
    try {
        return {
            fs: req('fs'),
            os: req('os'),
            path: req('path'),
            child: req('child_process'),
        };
    } catch {
        return null;
    }
}

function environment(options: BootstrapOptions): Record<string, string | undefined> {
    return options.env ?? (globalThis as any)?.process?.env ?? {};
}

function resolveHome(bridge: NodeBridge, options: BootstrapOptions): string {
    const env = environment(options);
    const configured = env.DSH_HOME?.trim();
    if (configured) return configured;
    return bridge.path.join(bridge.os.homedir(), '.dsh');
}

/** 候选可执行文件：env → 平台默认。不做注册表猜测。 */
export function candidateExecutables(options: BootstrapOptions): string[] {
    // 显式指定时唯一生效：用户填了路径就按他填的来，不再回落到默认位置
    const explicit = options.appExecutable?.trim();
    if (explicit) return [explicit];

    const env = environment(options);
    const platform = typeof process !== 'undefined' ? process.platform : '';
    const out: string[] = [];
    for (const key of ['DSH_NODE_EXECUTABLE', 'DSH_APP_EXECUTABLE']) {
        const value = env[key]?.trim();
        if (value) out.push(value);
    }
    if (platform === 'win32') {
        const roots = [
            env.DSH_APP_ROOT?.trim(),
            'D:\\deepseek-harness',
            env.ProgramFiles ? `${env.ProgramFiles}\\DeepSeek Harness` : undefined,
            env.LOCALAPPDATA ? `${env.LOCALAPPDATA}\\Programs\\DeepSeek Harness` : undefined,
        ].filter((value): value is string => Boolean(value));
        for (const root of roots) out.push(root.endsWith('.exe') ? root : `${root}\\DeepSeek Harness.exe`);
    }
    return [...new Set(out)];
}

/** 取第一个真实存在的可执行文件 */
export function resolveExecutable(bridge: NodeBridge, options: BootstrapOptions): string | null {
    for (const candidate of candidateExecutables(options)) {
        try {
            if (bridge.fs.existsSync(candidate)) return candidate;
        } catch { /* 忽略不可读候选 */ }
    }
    return null;
}

/** 扫描 profile 目录，只保留结构认识的 */
export function listProfiles(bridge: NodeBridge, home: string): Array<{ name: string; dir: string; pkg: any }> {
    const root = bridge.path.join(home, 'profiles');
    let entries: string[] = [];
    try {
        entries = bridge.fs.readdirSync(root);
    } catch {
        return [];
    }
    const found: Array<{ name: string; dir: string; pkg: any }> = [];
    for (const name of entries) {
        const dir = bridge.path.join(root, name);
        const file = bridge.path.join(dir, 'package.json');
        try {
            const pkg = JSON.parse(bridge.fs.readFileSync(file, 'utf8'));
            if (!validateProfilePackage(pkg).ok) continue;
            found.push({ name, dir, pkg });
        } catch {
            // 目录不是 profile，或 package.json 读不了
        }
    }
    return found;
}

function pickProfile(
    bridge: NodeBridge,
    home: string,
    wanted?: string,
): { name: string; dir: string; pkg: any } | null {
    const profiles = listProfiles(bridge, home);
    if (!profiles.length) return null;
    if (wanted) return profiles.find((entry) => entry.name === wanted) ?? null;
    return profiles.find((entry) => entry.name === 'desktop') ?? profiles[0];
}

/** 目标 profile 与暂存路径 */
export function resolveTarget(options: BootstrapOptions): { target: DshTarget } | { reason: string } {
    const bridge = resolveBridge(options);
    if (!bridge) return { reason: '当前环境没有 window.require（非 Electron 桌面端）' };
    const home = resolveHome(bridge, options);
    const picked = pickProfile(bridge, home, options.profile);
    if (!picked) return { reason: `没有在 ${home}\\profiles 下找到可用的 profile` };
    return {
        target: {
            profile: picked.name,
            profileDir: picked.dir,
            staged: bridge.path.join(home, STAGE_ROOT, BUNDLE_PACKAGE),
        },
    };
}

/** DSH 是否在运行：优先探自己的 web-url 记录，否则看 package.json.lock */
function isDshRunning(bridge: NodeBridge, target: DshTarget, home: string): boolean {
    try {
        if (bridge.fs.existsSync(bridge.path.join(target.profileDir, LOCK_FILE))) return true;
    } catch { /* 忽略 */ }
    try {
        const record = bridge.path.join(home, 'siyuan-web-url.json');
        if (bridge.fs.existsSync(record)) return true;
    } catch { /* 忽略 */ }
    return false;
}

function writeJsonAtomic(bridge: NodeBridge, file: string, value: any): void {
    const tmp = `${file}.tmp-${Date.now()}`;
    bridge.fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    bridge.fs.renameSync(tmp, file);
}

function copyDirectory(bridge: NodeBridge, source: string, destination: string): void {
    if (bridge.fs.existsSync(destination)) bridge.fs.rmSync(destination, { recursive: true, force: true });
    bridge.fs.mkdirSync(destination, { recursive: true });
    bridge.fs.cpSync(source, destination, { recursive: true });
}

/** 调 helper：在 DSH 的 Electron 运行时里执行 add/remove */
function runHelper(
    bridge: NodeBridge,
    executable: string,
    options: BootstrapOptions,
    op: 'add' | 'remove',
    profile: string,
    target: string,
): { ok: boolean; message: string } {
    const spec = JSON.stringify({ op, profile, target });
    let stdout = '';
    let stderr = '';
    try {
        const result = bridge.child.spawnSync(executable, [options.helperPath, spec], {
            env: { ...(globalThis as any)?.process?.env, ...environment(options), ELECTRON_RUN_AS_NODE: '1' },
            encoding: 'utf8',
            timeout: 180_000,
        });
        stdout = result.stdout ?? '';
        stderr = result.stderr ?? '';
        if (result.error) return { ok: false, message: String(result.error) };
    } catch (error) {
        return { ok: false, message: String(error) };
    }

    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
    if (!line) return { ok: false, message: (stderr || 'helper 没有输出').trim().slice(0, 400) };
    try {
        const parsed = JSON.parse(line);
        return parsed.ok
            ? { ok: true, message: `${op} ok` }
            : { ok: false, message: String(parsed.message ?? parsed.error ?? 'unknown') };
    } catch {
        return { ok: false, message: line.slice(0, 400) };
    }
}

// =====================================================================
// 对外
// =====================================================================

export function detectState(options: BootstrapOptions): DshState {
    const resolved = resolveTarget(options);
    if ('reason' in resolved) return { kind: 'unknown', reason: resolved.reason };

    const bridge = resolveBridge(options)!;
    const file = bridge.path.join(resolved.target.profileDir, 'package.json');
    try {
        const pkg = JSON.parse(bridge.fs.readFileSync(file, 'utf8'));
        return {
            kind: isBundleRegistered(pkg) ? 'installed' : 'not-installed',
            target: resolved.target,
        };
    } catch (error) {
        return { kind: 'unknown', reason: `读不了 ${file}: ${String(error)}` };
    }
}

export function installToDsh(options: BootstrapOptions): StepResult {
    const steps: string[] = [];
    const resolved = resolveTarget(options);
    if ('reason' in resolved) return { ok: false, message: resolved.reason, steps };
    const { target } = resolved;

    const bridge = resolveBridge(options)!;
    const home = resolveHome(bridge, options);

    if (!options.assumeClosed && isDshRunning(bridge, target, home)) {
        return { ok: false, message: '请先退出 DeepSeek Harness 再接入（运行中的 Host 会锁住插件文件）', steps };
    }

    const executable = resolveExecutable(bridge, options);
    if (!executable) {
        return {
            ok: false,
            message: `找不到 DeepSeek Harness 可执行文件，请在设置里指定。候选：${candidateExecutables(options).join(' | ')}`,
            steps,
        };
    }

    if (!bridge.fs.existsSync(options.bundleSource)) {
        return { ok: false, message: `插件自带的 bundle 不存在：${options.bundleSource}`, steps };
    }

    // 1) 暂存到持久位置
    try {
        copyDirectory(bridge, options.bundleSource, target.staged);
        steps.push(`staged → ${target.staged}`);
    } catch (error) {
        return { ok: false, message: `复制 bundle 失败：${String(error)}`, steps };
    }

    // 2) 走 DSH 自己的安装路径
    let installed = runHelper(bridge, executable, options, 'add', target.profile, target.staged);
    if (!installed.ok && /already/i.test(installed.message)) {
        steps.push('检测到已安装记录，先移除再重试');
        const removed = runHelper(bridge, executable, options, 'remove', target.profile, target.staged);
        if (removed.ok) {
            installed = runHelper(bridge, executable, options, 'add', target.profile, target.staged);
        }
    }
    if (!installed.ok) {
        return { ok: false, message: `DSH 安装失败：${installed.message}`, steps };
    }
    steps.push(`installed → profile ${target.profile}`);

    // 3) 注册到 dsh.profile.bundles
    const pkgFile = bridge.path.join(target.profileDir, 'package.json');
    try {
        const pkg = JSON.parse(bridge.fs.readFileSync(pkgFile, 'utf8'));
        const { next, changed } = planBundlesEdit(pkg);
        if (changed) {
            bridge.fs.copyFileSync(pkgFile, `${pkgFile}.bak-${Date.now()}`);
            writeJsonAtomic(bridge, pkgFile, next);
            steps.push('registered → dsh.profile.bundles');
        } else {
            steps.push('dsh.profile.bundles 已含该包，跳过');
        }
    } catch (error) {
        return { ok: false, message: `写入 dsh.profile.bundles 失败：${String(error)}`, steps };
    }

    return { ok: true, message: `已接入 profile ${target.profile}，重启 DSH 生效`, steps };
}

export function uninstallFromDsh(options: BootstrapOptions): StepResult {
    const steps: string[] = [];
    const resolved = resolveTarget(options);
    if ('reason' in resolved) return { ok: false, message: resolved.reason, steps };
    const { target } = resolved;

    const bridge = resolveBridge(options)!;
    const home = resolveHome(bridge, options);

    if (!options.assumeClosed && isDshRunning(bridge, target, home)) {
        return { ok: false, message: '请先退出 DeepSeek Harness 再撤销接入', steps };
    }

    const executable = resolveExecutable(bridge, options);
    if (!executable) return { ok: false, message: '找不到 DeepSeek Harness 可执行文件', steps };

    const removed = runHelper(bridge, executable, options, 'remove', target.profile, target.staged);
    if (!removed.ok) return { ok: false, message: `DSH 卸载失败：${removed.message}`, steps };
    steps.push(`removed → profile ${target.profile}`);

    const pkgFile = bridge.path.join(target.profileDir, 'package.json');
    try {
        const pkg = JSON.parse(bridge.fs.readFileSync(pkgFile, 'utf8'));
        const { next, changed } = planBundlesRemoval(pkg);
        if (changed) {
            writeJsonAtomic(bridge, pkgFile, next);
            steps.push('unregistered → dsh.profile.bundles');
        }
    } catch (error) {
        return { ok: false, message: `写入 dsh.profile.bundles 失败：${String(error)}`, steps };
    }

    try {
        if (bridge.fs.existsSync(target.staged)) bridge.fs.rmSync(target.staged, { recursive: true, force: true });
        steps.push('staged copy removed');
    } catch { /* 副本删不掉不影响主流程 */ }

    return { ok: true, message: `已从 profile ${target.profile} 撤销接入`, steps };
}
