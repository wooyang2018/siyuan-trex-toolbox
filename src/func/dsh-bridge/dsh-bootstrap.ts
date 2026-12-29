/**
 * 让思源插件把 `siyuan-trex-dsh-bundle` 接进一个 DSH profile。
 *
 * 四条设计与 DSH 的既有实现对齐，而不是另造一套：
 *
 * 1. **安装走 DSH 自己的 CLI 代码。** 桌面 profile 被 `rejectElectronProfile`
 *    拦住，但那个守卫只由 `runCli` 的 `manageDesktopProfile` 参数控制。helper
 *    在 DSH 的 Electron 运行时里 import `lib/bin.js` 并调用 `runCli`，因此拿到
 *    文件锁、兼容性预检、`pnpm add` 和链接创建 —— 与本机 Host 安装走的同一段代码。
 * 2. **bundle 注册交给 DSH，自己只兜底。** `dsh-plugin-manager` 的 `reconcile()`
 *    在 `pnpm add` 之后会把新依赖写进 `dsh.profile.bundles`（`runProfilePnpm`），
 *    所以装完再看一眼：缺了才补写，不重复插入。
 * 3. **安装源放在持久位置。** profile 会记住安装源，pnpm 之后可能重新 materialize；
 *    指向插件目录或 checkout 的路径一旦消失，后续安装就会失败。所以先复制到
 *    `~/.dsh/local-bundles/<包名>`，再让 profile 记录那个路径。
 * 4. **已接入就是 no-op。** 用户可能用 `link:E:/…` 直接挂着自己 checkout 里的
 *    `dsh-bundle`（开发态），重复「接入」不该把这份活链接换成插件内置快照。
 *
 * DSH 0.4 起运行中的 Host 通过 HMR 热启用/热重载变化的 bundle，安装与更新
 * 不再要求先退出；撤销仍会先拦住运行中的 Host。判断「是否在运行」不看记录文件
 * 是否存在 —— 那是启动时写、退出时不删的存活广告，要看它声明的地址还在不在
 * 响应（见 {@link detectLiveness}）。
 */
export const BUNDLE_PACKAGE = 'siyuan-trex-dsh-bundle';

const STAGE_ROOT = 'local-bundles';
const LOCK_FILE = 'package.json.lock';
const RECORD_FILE = 'siyuan-web-url.json';
const PROBE_TIMEOUT_MS = 1500;

/** 依赖注入点：测试用真实 fs/os/path，生产从 window.require 取 */
export interface NodeBridge {
    fs: any;
    os: any;
    path: any;
    child: any;
    /** 存活探测用（`require('http')`）；缺失时探测降级为「无法确认」 */
    http?: any;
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
    /** 覆盖平台（测试）：macOS 的 `.app` 展开、候选位置都按它走 */
    platform?: string;
    /** 用户显式跳过「DSH 是否在运行」的判定（面板上的「强制接入」） */
    assumeClosed?: boolean;
    /** 覆盖存活探测（测试）：给地址，回答它还在不在 */
    probe?: (base: string) => Promise<ProbeVerdict>;
    /** 每完成一步就回调一次，面板用来画进度 */
    onStep?: (step: string) => void;
}

/** 地址探测结论：alive 有响应 / dead 拒绝连接 / unknown 判断不了 */
export type ProbeVerdict = 'alive' | 'dead' | 'unknown';

export interface DshTarget {
    profile: string;
    profileDir: string;
    staged: string;
}

/** profile 里这个包的落地情况 */
export interface PackageStatus {
    /** 是否在 dsh.profile.bundles 里 */
    registered: boolean;
    /** package.json 里的依赖写法（如 link:E:/…），没有则为 null */
    specifier: string | null;
    /** node_modules 里能解析到的包目录，没有则为 null */
    resolvedDir: string | null;
}

export type DshState =
    | { kind: 'installed'; target: DshTarget; status: PackageStatus }
    | { kind: 'registered-only'; target: DshTarget; status: PackageStatus }
    | { kind: 'not-installed'; target: DshTarget; status: PackageStatus }
    | { kind: 'unknown'; reason: string };

/** DSH 是否还在跑，以及依据 */
export interface DshLiveness {
    running: boolean;
    reason: string;
}

export interface StepResult {
    ok: boolean;
    message: string;
    steps: string[];
}

/** 插件自带的 bundle 与 profile 里实际加载的那份，内容是否一致 */
export interface BundleDrift {
    /** 能否比对（profile 里能解析到包） */
    available: boolean;
    /** 内容指纹不一致 —— 需要「更新 bundle」 */
    changed: boolean;
    sourceVersion: string;
    installedVersion: string;
    /** 比对过的文件数（给界面看，避免「什么都没比」） */
    files: number;
    reason?: string;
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
        const bridge: NodeBridge = {
            fs: req('fs'),
            os: req('os'),
            path: req('path'),
            child: req('child_process'),
        };
        try { bridge.http = req('http'); } catch { /* 没有 http 就只丢失存活探测 */ }
        return bridge;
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

/** 当前平台；浏览器模式下 `process` 不存在 */
function platformOf(options?: BootstrapOptions): string {
    if (options?.platform) return options.platform;
    try {
        return typeof process !== 'undefined' ? (process.platform ?? '') : '';
    } catch {
        return '';
    }
}

/**
 * 选中项 → 真正能 spawn 的文件。
 *
 * 两个来源都会经过这里：文件选择器返回的原始路径、配置文件里早先存下的路径。
 *   - Windows 的「复制为路径」会带首尾引号，直接拿去 `existsSync` 永远为假；
 *   - macOS 的文件选择器把 `.app` 当**文件**返回（`treatPackageAsDirectory`
 *     默认 false），而能执行的是包内的 `Contents/MacOS/<名字>`。
 */
export function executableFromSelection(selection: string, platform: string): string {
    let value = (selection ?? '').trim();
    const quoted = /^"(.*)"$/.exec(value) ?? /^'(.*)'$/.exec(value);
    if (quoted) value = quoted[1].trim();
    value = value.replace(/[\\/]+$/, '');
    if (platform !== 'darwin' || !/\.app$/i.test(value)) return value;

    const name = value.split(/[\\/]/).pop() ?? '';
    // 分隔符跟输入保持一致：mac 上恒为 `/`，混着用会让后续字符串比较/日志读起来像 bug
    const separator = value.includes('\\') && !value.includes('/') ? '\\' : '/';
    return `${value}${separator}Contents${separator}MacOS${separator}${name.replace(/\.app$/i, '')}`;
}

/** 候选可执行文件：env → 常见安装位置。不做注册表猜测。 */
export function candidateExecutables(options: BootstrapOptions): string[] {
    // 显式指定时唯一生效：用户选了路径就按他选的来，不再回落到默认位置
    const explicit = options.appExecutable?.trim();
    if (explicit) return [explicit];

    const env = environment(options);
    const platform = platformOf(options);
    const out: string[] = [];
    for (const key of ['DSH_NODE_EXECUTABLE', 'DSH_APP_EXECUTABLE']) {
        const value = env[key]?.trim();
        if (value) out.push(value);
    }
    if (platform === 'win32') {
        const programFilesX86 = env['ProgramFiles(x86)'] ?? env['ProgramFiles(X86)'];
        const roots = [
            env.DSH_APP_ROOT?.trim(),
            'D:\\deepseek-harness',
            env.ProgramFiles ? `${env.ProgramFiles}\\DeepSeek Harness` : undefined,
            programFilesX86 ? `${programFilesX86}\\DeepSeek Harness` : undefined,
            env.LOCALAPPDATA ? `${env.LOCALAPPDATA}\\Programs\\DeepSeek Harness` : undefined,
            env.LOCALAPPDATA ? `${env.LOCALAPPDATA}\\DeepSeek Harness` : undefined,
        ].filter((value): value is string => Boolean(value));
        for (const root of roots) out.push(root.endsWith('.exe') ? root : `${root}\\DeepSeek Harness.exe`);
    } else if (platform === 'darwin') {
        out.push('/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness');
        // Electron 应用也可以装在 ~/Applications（用户级安装），同样是常见位置
        const home = env.HOME?.trim();
        if (home) out.push(`${home}/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness`);
    }
    return [...new Set(out)];
}

/**
 * 这个可执行文件旁边有没有 `resources/app.asar` —— 有才是真正的 DSH 安装。
 *
 * 两种布局：Windows/Linux 是 `<exe 所在目录>/resources/app.asar`；macOS 是
 * `<App>.app/Contents/Resources/app.asar`，而面板拿到的路径已经在
 * `Contents/MacOS/` 里面（见 {@link executableFromSelection}），所以要回推包根。
 */
export function looksLikeDshInstall(bridge: NodeBridge, executable: string): boolean {
    try {
        const normalized = String(executable).replace(/\\/g, '/');
        const marker = '/contents/macos/';
        const at = normalized.toLowerCase().lastIndexOf(marker);
        if (at > 0) {
            const root = normalized.slice(0, at);
            // 打包工具的写法大小写不一（Resources / resources），两种都看
            return ['Resources', 'resources'].some((dir) =>
                bridge.fs.existsSync(`${root}/Contents/${dir}/app.asar`));
        }
        const root = bridge.path.dirname(executable);
        return bridge.fs.existsSync(bridge.path.join(root, 'resources', 'app.asar'));
    } catch {
        return false;
    }
}

export interface ExecutableProbe {
    /** 实际会用到的可执行文件；null = 一个都没找到 */
    path: string | null;
    /** 旁边有 resources/app.asar，确认是 DSH 安装 */
    verified: boolean;
    /** 探测过的候选，失败时展示给用户 */
    candidates: string[];
}

/**
 * 取第一个真实存在的可执行文件，优先选能确认为 DSH 安装的那个。
 *
 * 面板要 `verified`/`candidates` 用来显示结论与候选，安装流程只要那个路径 ——
 * 所以只有这一个实现，`resolveExecutable` 取它的 `.path`。两份实现曾经并存，
 * 改了一处忘另一处会让面板显示「已确认」而安装用的却是另一个。
 *
 * 候选统一过 {@link executableFromSelection}：手选 / 粘贴 / 配置里存着的 `.app`
 * 都在这里落到包内的可执行文件，下游（spawn、`looksLikeDshInstall`）只见得到一种形状。
 */
export function probeExecutable(options: BootstrapOptions): ExecutableProbe {
    const platform = platformOf(options);
    const candidates = candidateExecutables(options)
        .map((candidate) => executableFromSelection(candidate, platform))
        .filter(Boolean);
    const bridge = resolveBridge(options);
    if (!bridge) return { path: null, verified: false, candidates };

    const existing = candidates.filter((candidate) => {
        try {
            return bridge.fs.existsSync(candidate);
        } catch {
            return false;
        }
    });
    const verified = existing.find((candidate) => looksLikeDshInstall(bridge, candidate)) ?? null;
    return {
        path: verified ?? existing[0] ?? null,
        verified: Boolean(verified),
        candidates,
    };
}

/** 安装流程用：只要那个能用的可执行文件路径 */
export function resolveExecutable(options: BootstrapOptions): string | null {
    return probeExecutable(options).path;
}

/** 扫描 profile 目录，只保留结构认识的（`pickProfile` 用，不对外） */
function listProfiles(bridge: NodeBridge, home: string): Array<{ name: string; dir: string; pkg: any }> {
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

/** 收集步骤并顺手推给面板画进度 */
function stepRecorder(steps: string[], options: BootstrapOptions): (step: string) => void {
    return (step: string) => {
        steps.push(step);
        try {
            options.onStep?.(step);
        } catch { /* 回调失败不影响流程 */ }
    };
}

/** 看 profile 里这个包登记与落地到什么程度 */
export function inspectPackage(bridge: NodeBridge, target: DshTarget, pkg: any): PackageStatus {
    const specifierRaw = pkg?.dependencies?.[BUNDLE_PACKAGE];
    const specifier = typeof specifierRaw === 'string' && specifierRaw ? specifierRaw : null;
    let resolvedDir: string | null = null;
    const installed = bridge.path.join(target.profileDir, 'node_modules', BUNDLE_PACKAGE);
    try {
        const manifest = JSON.parse(bridge.fs.readFileSync(bridge.path.join(installed, 'package.json'), 'utf8'));
        if (manifest?.name === BUNDLE_PACKAGE) resolvedDir = installed;
    } catch { /* 没装或读不了：就是没有 */ }
    return {
        registered: isBundleRegistered(pkg),
        specifier,
        resolvedDir,
    };
}

// =====================================================================
// bundle 版本漂移：插件更新后，profile 里那份副本不会自己变
// =====================================================================

/** FNV-1a：只需要「内容变了没有」，不用抗碰撞的密码学哈希 */
function fnv1a(seed: number, bytes: ArrayLike<number>): number {
    let hash = seed >>> 0;
    for (let i = 0; i < bytes.length; i++) {
        hash = (hash ^ (bytes[i] & 0xff)) >>> 0;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

/** 字符串转字节：不依赖 Buffer，渲染进程里也稳 */
function stringBytes(text: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        out.push(code & 0xff, (code >> 8) & 0xff);
    }
    return out;
}

/**
 * 目录内容指纹：相对路径 + 文件字节。
 *
 * 不看 mtime —— 复制出来的副本时间戳必然和源不同，那个比法会永远报「有更新」。
 * 也不看 node_modules/.git：那不是包的内容。
 */
function listContentFiles(bridge: NodeBridge, dir: string): string[] {
    const entries: string[] = [];
    const walk = (current: string, prefix: string): void => {
        const items = bridge.fs.readdirSync(current, { withFileTypes: true });
        for (const item of items) {
            const name = String(item?.name ?? '');
            if (!name || name === 'node_modules' || name === '.git') continue;
            const full = bridge.path.join(current, name);
            const rel = prefix ? `${prefix}/${name}` : name;
            if (item.isDirectory()) walk(full, rel);
            else if (item.isFile()) entries.push(rel);
        }
    };
    walk(dir, '');
    entries.sort();
    return entries;
}

function fingerprintDirectory(bridge: NodeBridge, dir: string): { hash: string; files: number } {
    // 相对路径 + 文件字节：mtime 在复制后必然变化，不能作为判据。
    const entries = listContentFiles(bridge, dir);

    let hash = 0x811c9dc5;
    for (const rel of entries) {
        hash = fnv1a(hash, stringBytes(rel));
        try {
            const content = bridge.fs.readFileSync(bridge.path.join(dir, rel));
            hash = fnv1a(hash, content as unknown as ArrayLike<number>);
        } catch {
            hash = fnv1a(hash, stringBytes('unreadable'));
        }
    }
    return { hash: hash.toString(16), files: entries.length };
}

function readBundleVersion(bridge: NodeBridge, dir: string): string {
    try {
        const pkg = JSON.parse(bridge.fs.readFileSync(bridge.path.join(dir, 'package.json'), 'utf8'));
        return typeof pkg?.version === 'string' ? pkg.version : '';
    } catch {
        return '';
    }
}

/**
 * 比对「插件自带的 dsh-bundle」和「profile 里实际解析到的那份」。
 *
 * 这是接入流程里唯一的自动更新信号：插件升级只换了插件目录里的快照，
 * 暂存副本（`~/.dsh/local-bundles/<包名>`）不会被谁动，DSH 会一直加载旧代码。
 */
export function detectBundleDrift(options: BootstrapOptions): BundleDrift {
    const empty: BundleDrift = {
        available: false, changed: false, sourceVersion: '', installedVersion: '', files: 0,
    };
    const bridge = resolveBridge(options);
    if (!bridge) return { ...empty, reason: '当前环境没有 window.require' };

    const state = detectState(options);
    if (state.kind === 'unknown') return { ...empty, reason: state.reason };
    if (!state.status.resolvedDir) return { ...empty, reason: 'profile 里还解析不到这个包' };
    if (!bridge.fs.existsSync(options.bundleSource)) {
        return { ...empty, reason: `插件自带的 bundle 不存在：${options.bundleSource}` };
    }

    try {
        const source = fingerprintDirectory(bridge, options.bundleSource);
        const installed = fingerprintDirectory(bridge, state.status.resolvedDir);
        return {
            available: true,
            changed: source.hash !== installed.hash,
            sourceVersion: readBundleVersion(bridge, options.bundleSource),
            installedVersion: readBundleVersion(bridge, state.status.resolvedDir),
            files: source.files,
        };
    } catch (error) {
        return { ...empty, reason: `比对失败：${String(error)}` };
    }
}

/**
 * 把 profile 里的暂存副本刷成插件自带的样子。
 *
 * 只对「依赖指向我们自己的暂存目录」生效：如果依赖是用户自己 checkout 的
 * `link:`，那份代码归他管，不能替他去改。
 */
export async function updateInstalledBundle(options: BootstrapOptions): Promise<StepResult> {
    const steps: string[] = [];
    const record = stepRecorder(steps, options);
    const bridge = resolveBridge(options);
    const resolved = resolveTarget(options);
    if (!bridge || 'reason' in resolved) return { ok: false, message: '无法定位 profile', steps };

    const state = detectState(options);
    if (state.kind !== 'installed' || !state.status.resolvedDir) {
        return { ok: false, message: '当前没有可更新的接入', steps };
    }

    const resolvedDir = state.status.resolvedDir;
    const staged = state.target.staged;
    // node_modules/<包> 是指向暂存目录的链接，必须比 realpath —— 直接比字符串永远不相等
    const real = (value: string): string => {
        try {
            return bridge.fs.realpathSync(value);
        } catch {
            return bridge.path.resolve(value);
        }
    };
    const normalize = (value: string): string => bridge.path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
    if (normalize(real(resolvedDir)) !== normalize(real(staged))) {
        return {
            ok: false,
            message: `依赖指向 ${real(resolvedDir)}，不是插件暂存副本；请更新那个目录，或先撤销接入再重新接入`,
            steps,
        };
    }

    if (!bridge.fs.existsSync(options.bundleSource)) {
        return { ok: false, message: `插件自带的 bundle 不存在：${options.bundleSource}`, steps };
    }

    // DSH 0.4 起运行中的宿主会热重载变化的插件：不再要求先退出。
    // 但旧版本（≤1.2.0）自身没有热重载监听，第一次切换仍需重启；
    // 运行状态只影响提示，不影响是否执行更新。
    const wasRunning = (await detectRunning(options)).running;

    // 先复制到暂存目录的同级临时树并校验指纹，确认完整后才逐个原子换入。
    // 中间任何失败都不会留下半套文件：原暂存副本保持原样。
    const temp = `${staged}.next-${Date.now()}`;
    try {
        copyDirectory(bridge, options.bundleSource, temp);
        const sourceHash = fingerprintDirectory(bridge, options.bundleSource).hash;
        const tempHash = fingerprintDirectory(bridge, temp).hash;
        if (sourceHash !== tempHash) {
            try { bridge.fs.rmSync(temp, { recursive: true, force: true }); } catch { /* ignore */ }
            return { ok: false, message: '更新失败：临时副本校验不一致，未触碰正在加载的文件', steps };
        }
        record(`restaged → ${temp}（校验一致）`);
    } catch (error) {
        try { bridge.fs.rmSync(temp, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
        return { ok: false, message: `更新失败：无法准备新副本（${String(error)}）`, steps };
    }

    try {
        commitTree(bridge, temp, staged);
        record(`committed → ${staged}`);
    } catch (error) {
        try { bridge.fs.rmSync(temp, { recursive: true, force: true }); } catch { /* ignore */ }
        return { ok: false, message: `更新失败：未能原子写入暂存副本（${String(error)}）`, steps };
    }
    try { bridge.fs.rmSync(temp, { recursive: true, force: true }); } catch { /* ignore */ }

    const drift = detectBundleDrift(options);
    if (!drift.available) {
        return { ok: false, message: `已复制，但校验失败：${drift.reason ?? '未知'}`, steps };
    }
    if (drift.changed) {
        return { ok: false, message: '已复制，但内容仍不一致（文件可能被占用），请退出 DSH 后重试', steps };
    }
    record(`verified → ${drift.files} 个文件一致`);
    if (!wasRunning) {
        return { ok: true, message: 'bundle 已更新，下次启动 DeepSeek Harness 生效', steps };
    }
    return {
        ok: true,
        message: 'bundle 已更新，DSH 会自动热重载（首次从旧版切换可能需重启一次）',
        steps,
    };
}

/**
 * 把临时树中的文件逐个原子换入目标目录，最后才替换 package.json。
 *
 * 为什么不用“先删目标再复制”：运行中的 DSH 会在 profile 变更或文件变化时
 * 触发 HMR 重载，中间任何半套文件都会被它读到。逐个 `写临时文件 → rename`
 * 让每个文件对读者都是完整的；`package.json` 最后提交，保证 HMR 只在其余
 * 文件都已就位后才观察到版本变化。
 */
function commitTree(bridge: NodeBridge, source: string, destination: string): void {
    const fs = bridge.fs;
    const path = bridge.path;
    if (!fs.existsSync(destination)) fs.mkdirSync(destination, { recursive: true });

    // 先删掉目标中已不存在于新树里的旧文件，避免旧模块残留。
    const wanted = new Set(listContentFiles(bridge, source));
    for (const rel of listContentFiles(bridge, destination)) {
        if (wanted.has(rel)) continue;
        try { fs.rmSync(path.join(destination, rel), { force: true }); } catch { /* ignore */ }
    }

    const files = listContentFiles(bridge, source);
    // package.json 最后写：它是 HMR 判断“有新版本”的信号。
    const ordered = files.filter((f) => f !== 'package.json').concat(files.includes('package.json') ? ['package.json'] : []);
    for (const rel of ordered) {
        const from = path.join(source, rel);
        const to = path.join(destination, rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        const tmp = `${to}.tmp-${Date.now()}`;
        fs.copyFileSync(from, tmp);
        fs.renameSync(tmp, to);
    }
}

/** 记录文件里声明的 DSH 地址（只取 origin，探测不带 token） */
function readPublishedBase(bridge: NodeBridge, home: string): string | null {
    try {
        const raw = JSON.parse(bridge.fs.readFileSync(bridge.path.join(home, RECORD_FILE), 'utf8'));
        const candidate = typeof raw?.base === 'string' && raw.base
            ? raw.base
            : (typeof raw?.url === 'string' ? raw.url : '');
        if (!candidate) return null;
        try {
            return new URL(candidate).origin;
        } catch {
            return null;
        }
    } catch {
        return null;
    }
}

/**
 * 默认探测：对记录里的 origin 发一次短超时 GET。
 *
 * 只要拿到 HTTP 响应（200 也好 401 也好）就说明监听还在 → DSH 在跑；
 * `ECONNREFUSED` 说明端口没人听 → 已经退出。分不清的一律 `unknown`，
 * 由调用方按「在运行」保守处理。
 */
async function probeHttp(bridge: NodeBridge, base: string): Promise<ProbeVerdict> {
    const http = bridge.http;
    if (!http || typeof http.get !== 'function') return 'unknown';
    return new Promise<ProbeVerdict>((resolve) => {
        let settled = false;
        const finish = (verdict: ProbeVerdict) => {
            if (settled) return;
            settled = true;
            resolve(verdict);
        };
        try {
            const req = http.get(base, { timeout: PROBE_TIMEOUT_MS }, (res: any) => {
                try { res?.resume?.(); } catch { /* 只要响应，不读正文 */ }
                finish('alive');
            });
            req?.on?.('timeout', () => {
                try { req.destroy?.(); } catch { /* ignore */ }
                finish('unknown');
            });
            req?.on?.('error', (error: any) => {
                finish(error?.code === 'ECONNREFUSED' ? 'dead' : 'unknown');
            });
        } catch {
            finish('unknown');
        }
    });
}

/**
 * DSH 现在在不在运行。
 *
 * 三个信号，按可信度排序：
 *   1. `package.json.lock` 存在 → 有安装/管理动作正在进行；
 *   2. 记录里的地址**还在响应** → 进程活着（端口是它自己绑的）；
 *   3. 记录存在但探测不到 → 拿不准，保守当「在运行」，并把理由说清楚，
 *      让用户用「强制接入」显式越过。
 */
export async function detectLiveness(
    options: BootstrapOptions,
    target: DshTarget,
    home: string,
): Promise<DshLiveness> {
    const bridge = resolveBridge(options)!;

    try {
        if (bridge.fs.existsSync(bridge.path.join(target.profileDir, LOCK_FILE))) {
            return { running: true, reason: `profile 正被锁住（${LOCK_FILE}）` };
        }
    } catch { /* 忽略 */ }

    const base = readPublishedBase(bridge, home);
    if (!base) return { running: false, reason: '没有地址记录，视为已退出' };

    const verdict = options.probe ? await options.probe(base) : await probeHttp(bridge, base);
    if (verdict === 'alive') return { running: true, reason: `${base} 仍在响应` };
    if (verdict === 'dead') return { running: false, reason: `${base} 已无响应` };
    return { running: true, reason: `地址记录指向 ${base}，但无法确认是否仍在运行` };
}

/** 面板用的便捷入口：不关心 target/home，只回答「现在能不能写」 */
export async function detectRunning(options: BootstrapOptions): Promise<DshLiveness> {
    const resolved = resolveTarget(options);
    if ('reason' in resolved) return { running: false, reason: resolved.reason };
    const bridge = resolveBridge(options);
    if (!bridge) return { running: false, reason: '当前环境没有 window.require（非 Electron 桌面端）' };
    return detectLiveness(options, resolved.target, resolveHome(bridge, options));
}

/**
 * 写 profile 之前的统一闸门：DSH 在跑就拦住，返回一句可操作的提示。
 *
 * `install` / `uninstall` / `update` 三个动作都会改 profile，而 DSH 运行时
 * 要么被 Windows 文件锁挡住、要么让它读到半份代码。三处的判定与文案一度各写一遍，
 * 改动时很容易只修其中一处（`update` 就漏过检查，见 56eab28），所以收成一处。
 *
 * @param action 动作名，进提示文案：「接入」「撤销接入」「更新 bundle」
 * @returns 需要拦住时返回失败结果；`null` 表示可以继续
 */
async function requireDshStopped(
    options: BootstrapOptions,
    target: DshTarget,
    home: string,
    action: string,
    record: (step: string) => void,
): Promise<StepResult | null> {
    if (options.assumeClosed) {
        record('skip-liveness → 用户确认已退出');
        return null;
    }
    const liveness = await detectLiveness(options, target, home);
    if (liveness.running) {
        return {
            ok: false,
            message: `请先退出 DeepSeek Harness 再${action}（${liveness.reason}）。确认已退出可点「我已退出，继续」`,
            steps: [],
        };
    }
    record(`not-running → ${liveness.reason}`);
    return null;
}

/** 结果文件路径：helper 用它回传结论，绕开 pnpm 的 stdout */
function helperResultFile(bridge: NodeBridge): string {
    const name = `dsh-helper-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
    try {
        return bridge.path.join(bridge.os.tmpdir(), name);
    } catch {
        return bridge.path.join(process.cwd(), name);
    }
}

/** 读 helper 的结果文件（读完即删） */
function readHelperResult(bridge: NodeBridge, file: string): any {
    let parsed: any = null;
    try {
        parsed = JSON.parse(bridge.fs.readFileSync(file, 'utf8'));
    } catch {
        parsed = null;
    }
    try { bridge.fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    return parsed;
}

const tail = (text: string, max = 400): string => {
    const trimmed = (text ?? '').trim();
    return trimmed ? `：${trimmed.slice(-max)}` : '';
};

/**
 * 调 helper：在 DSH 的 Electron 运行时里执行 add/remove。
 *
 * helper 用 `lib/bin.js` 的 `runCli`，而 `runCli` 的 plugin 分支以
 * `process.exit()` 收尾 —— 它之后的代码（包括「打印结果」）永远不会执行。
 * 所以结论走 `resultFile`：helper 在 `process.on('exit')` 里同步落盘，
 * 父进程读文件，不再依赖 pnpm 输出里刚好有一行 JSON。
 */
function runHelper(
    bridge: NodeBridge,
    executable: string,
    options: BootstrapOptions,
    op: 'add' | 'remove',
    profile: string,
    target: string,
): { ok: boolean; message: string } {
    const resultFile = helperResultFile(bridge);
    // remove 必须给 pnpm 包名：pnpm add 收路径，pnpm remove 收包名，传路径会直接 exit 1
    const spec = JSON.stringify({ op, profile, target, packageName: BUNDLE_PACKAGE, resultFile });
    let stdout = '';
    let stderr = '';
    let exitCode: number | null = null;
    try {
        const result = bridge.child.spawnSync(executable, [options.helperPath, spec], {
            env: { ...(globalThis as any)?.process?.env, ...environment(options), ELECTRON_RUN_AS_NODE: '1' },
            encoding: 'utf8',
            timeout: 300_000,
        });
        stdout = result.stdout ?? '';
        stderr = result.stderr ?? '';
        exitCode = typeof result.status === 'number' ? result.status : null;
        if (result.error) return { ok: false, message: `无法启动 DSH：${String(result.error)}` };
    } catch (error) {
        return { ok: false, message: `无法启动 DSH：${String(error)}` };
    }

    const reported = readHelperResult(bridge, resultFile);
    if (reported && typeof reported.ok === 'boolean') {
        return reported.ok
            ? { ok: true, message: `${op} ok` }
            : { ok: false, message: `${op} 失败（DSH 退出码 ${reported.exitCode ?? exitCode ?? '未知'}）${tail(stderr) || tail(stdout)}` };
    }

    // 旧 helper（不写结果文件）：只能退回 stdout 末行的 JSON 约定
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
    if (line) {
        try {
            const parsed = JSON.parse(line);
            if (parsed && typeof parsed.ok === 'boolean') {
                return parsed.ok
                    ? { ok: true, message: `${op} ok` }
                    : { ok: false, message: String(parsed.message ?? parsed.error ?? 'unknown') };
            }
        } catch { /* 落到下面的通用错误 */ }
    }
    return {
        ok: false,
        message: `helper 没有返回结果（退出码 ${exitCode ?? '未知'}）${tail(stderr) || tail(stdout)}`,
    };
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
        const status = inspectPackage(bridge, resolved.target, pkg);
        if (!status.registered) return { kind: 'not-installed', target: resolved.target, status };
        // 注册了但依赖不可解析：DSH 启动时会因为找不到 bundle 而报错，如实区分
        return status.resolvedDir
            ? { kind: 'installed', target: resolved.target, status }
            : { kind: 'registered-only', target: resolved.target, status };
    } catch (error) {
        return { kind: 'unknown', reason: `读不了 ${file}: ${String(error)}` };
    }
}

export async function installToDsh(options: BootstrapOptions): Promise<StepResult> {
    const steps: string[] = [];
    const record = stepRecorder(steps, options);
    const resolved = resolveTarget(options);
    if ('reason' in resolved) return { ok: false, message: resolved.reason, steps };
    const { target } = resolved;

    const bridge = resolveBridge(options)!;

    // 已接入就什么都不做：不复制、不 spawn、不覆盖用户现有的 link: 依赖
    const state = detectState(options);
    if (state.kind === 'installed') {
        record(`already-installed → ${state.status.specifier ?? state.status.resolvedDir}`);
        return {
            ok: true,
            message: `已接入 profile「${target.profile}」（依赖 ${state.status.specifier ?? '已解析'}），无需重复接入`,
            steps,
        };
    }
    if (state.kind === 'unknown') return { ok: false, message: state.reason, steps };

    // DSH 0.4 起运行中的宿主会热启用新加入的 bundle：不再要求先退出。
    const wasRunning = (await detectRunning(options)).running;

    const executable = resolveExecutable(options);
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
        record(`staged → ${target.staged}`);
    } catch (error) {
        return { ok: false, message: `复制 bundle 失败：${String(error)}`, steps };
    }

    // 2) 走 DSH 自己的安装路径（它会顺带注册 bundle）
    let installed = runHelper(bridge, executable, options, 'add', target.profile, target.staged);
    if (!installed.ok && /already/i.test(installed.message)) {
        record('检测到已安装记录，先移除再重试');
        const removed = runHelper(bridge, executable, options, 'remove', target.profile, target.staged);
        if (removed.ok) {
            installed = runHelper(bridge, executable, options, 'add', target.profile, target.staged);
        }
    }
    if (!installed.ok) {
        return { ok: false, message: `DSH 安装失败：${installed.message}`, steps };
    }
    record(`installed → profile ${target.profile}`);

    // 3) 兜底注册：DSH 0.2.2+ 的 dsh plugin add 已经写过 bundles，这里只在缺失时补
    const pkgFile = bridge.path.join(target.profileDir, 'package.json');
    let pkg: any;
    try {
        pkg = JSON.parse(bridge.fs.readFileSync(pkgFile, 'utf8'));
        const { next, changed } = planBundlesEdit(pkg);
        if (changed) {
            bridge.fs.copyFileSync(pkgFile, `${pkgFile}.bak-${Date.now()}`);
            writeJsonAtomic(bridge, pkgFile, next);
            record('registered → dsh.profile.bundles（补写）');
        } else {
            record('dsh.profile.bundles 已含该包，跳过');
        }
    } catch (error) {
        return { ok: false, message: `写入 dsh.profile.bundles 失败：${String(error)}`, steps };
    }

    const after = detectState(options);
    if (after.kind !== 'installed') {
        return {
            ok: false,
            message: `安装已写入，但 profile 里仍解析不到 ${BUNDLE_PACKAGE}（${after.kind === 'unknown' ? after.reason : after.kind}）`,
            steps,
        };
    }
    record(`verified → ${after.status.resolvedDir}`);

    return {
        ok: true,
        message: wasRunning
            ? `已接入 profile ${target.profile}，DSH 会自动热启用`
            : `已接入 profile ${target.profile}，下次启动 DSH 生效`,
        steps,
    };
}

export async function uninstallFromDsh(options: BootstrapOptions): Promise<StepResult> {
    const steps: string[] = [];
    const record = stepRecorder(steps, options);
    const resolved = resolveTarget(options);
    if ('reason' in resolved) return { ok: false, message: resolved.reason, steps };
    const { target } = resolved;

    const bridge = resolveBridge(options)!;
    const home = resolveHome(bridge, options);

    const state = detectState(options);
    if (state.kind === 'unknown') return { ok: false, message: state.reason, steps };
    if (state.kind === 'not-installed') {
        record('not-installed → 无需撤销');
        return { ok: true, message: `profile「${target.profile}」里没有 ${BUNDLE_PACKAGE}，无需撤销`, steps };
    }

    const blockedUninstall = await requireDshStopped(options, target, home, '撤销接入', record);
    if (blockedUninstall) return { ...blockedUninstall, steps };

    const executable = resolveExecutable(options);
    if (!executable) return { ok: false, message: '找不到 DeepSeek Harness 可执行文件', steps };

    if (state.status.specifier) {
        const removed = runHelper(bridge, executable, options, 'remove', target.profile, target.staged);
        if (!removed.ok) return { ok: false, message: `DSH 卸载失败：${removed.message}`, steps };
        record(`removed → ${BUNDLE_PACKAGE}`);
    } else {
        // 只登记过、package.json 里根本没有这条依赖：没有东西可让 pnpm 删
        record('暂无依赖记录，跳过 pnpm remove');
    }

    const pkgFile = bridge.path.join(target.profileDir, 'package.json');
    try {
        const pkg = JSON.parse(bridge.fs.readFileSync(pkgFile, 'utf8'));
        const { next, changed } = planBundlesRemoval(pkg);
        if (changed) {
            writeJsonAtomic(bridge, pkgFile, next);
            record('unregistered → dsh.profile.bundles');
        } else {
            record('dsh.profile.bundles 本来就没有该包');
        }
    } catch (error) {
        return { ok: false, message: `写入 dsh.profile.bundles 失败：${String(error)}`, steps };
    }

    try {
        if (bridge.fs.existsSync(target.staged)) bridge.fs.rmSync(target.staged, { recursive: true, force: true });
        record('staged copy removed');
    } catch { /* 副本删不掉不影响主流程 */ }

    return { ok: true, message: `已从 profile ${target.profile} 撤销接入`, steps };
}
