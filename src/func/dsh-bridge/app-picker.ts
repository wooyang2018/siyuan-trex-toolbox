/**
 * 「选择程序…」：打开系统原生文件选择器拿 DSH 程序的绝对路径。
 *
 * 为什么走宿主的 `siyuan-get` IPC，而不是别的方式（三条都在本机 SiYuan 3.8.12 上核过）：
 *   1. `@electron/remote` 不可用 —— 主进程只对窗口调了 `enable(webContents)`，
 *      没有 `initialize()`，渲染进程拿不到 `remote.dialog`；
 *   2. `<input type="file">` 拿不到绝对路径（新版 Electron 移除了 `File.path`），
 *      浏览器模式下更是只有文件名，而我们需要的正是绝对路径；
 *   3. 宿主自己的设置页（选 pandoc 路径、导出目录、导入 Markdown）就走这条通道：
 *      `ipcRenderer.invoke('siyuan-get', { cmd: 'showOpenDialog', ... })`
 *      返回 `{ canceled, filePaths }`，因为该 handler 不校验窗口是否 initialized，
 *      插件同窗口可以直接调。
 *
 * 选择结果**原样返回**给调用方（mac 的 `.app` 也原样返回，显示起来更像用户看到的
 * 东西）；「.app → Contents/MacOS/<名字>」的展开在 `dsh-bootstrap.ts` 里做，
 * 那样「用户选的」和「配置里早就存着的」走同一份逻辑。
 *
 * 本文件顶层不碰 `window`/`process`：单测用 Node 直接 import，靠 `deps` 注入。
 */

/** 宿主的通用 IPC 通道名（主进程 `ipcMain.handle(Channel.SIYUAN_GET, handleGet)`） */
export const SIYUAN_GET = 'siyuan-get';

export interface FileFilter {
    name: string;
    extensions: string[];
}

export interface DialogOptions {
    cmd: 'showOpenDialog';
    title: string;
    defaultPath?: string;
    properties: string[];
    /**
     * macOS 上**必须留空**：一旦给了 filters，Electron 按扩展名过滤，
     * `.app` 包会变灰选不中 —— 而 mac 用户最自然的动作正是选 `.app`。
     */
    filters?: FileFilter[];
    /** 宿主用它给同一窗口的对话框去重（顺手把 cmd/singleton 从 options 里剥掉） */
    singleton: string;
}

/**
 * 平台 → 对话框参数。纯函数，单测直接跑。
 *
 * 只列 Windows / macOS 的差异：其它平台给一份「不过滤」的通用参数即可。
 */
export function buildDialogOptions(platform: string, defaultPath?: string): DialogOptions {
    const options: DialogOptions = {
        cmd: 'showOpenDialog',
        title: '选择 DeepSeek Harness 程序',
        properties: ['openFile', 'showHiddenFiles'],
        singleton: 'dsh-app-executable',
    };
    const dir = (defaultPath ?? '').trim();
    if (dir) options.defaultPath = dir;

    if (platform === 'win32') {
        options.filters = [
            { name: '程序', extensions: ['exe'] },
            { name: '所有文件', extensions: ['*'] },
        ];
    }
    return options;
}

/**
 * 选择结果。
 *
 * 用 `kind` 而不是 `ok: boolean` 做判别属性：本仓 `strict: false`
 * （`strictNullChecks` 关），此时按 boolean 判别属性收窄**else 分支**会失效
 * （`if (r.ok) … else r.reason` 直接报「reason 不存在」）。字符串判别属性没这个问题。
 */
/**
 * 对话框的起始位置。
 *
 * 一般直接给当前程序路径：Windows 的对话框会把它选中，用户一眼看到「就是它」。
 * macOS 上一旦当前指向包内二进制（`…/X.app/Contents/MacOS/X`），就得回退到包本身
 * —— 否则对话框会打开**包里**，而用户想选的是那个 `.app`。
 */
export function dialogStartPath(current: string, platform: string): string | undefined {
    const value = (current ?? '').trim();
    if (!value) return undefined;
    if (platform !== 'darwin') return value;
    const marker = '.app/contents/macos/';
    const at = value.toLowerCase().indexOf(marker);
    return at > 0 ? value.slice(0, at + 4) : value;
}

export type PickResult = { kind: 'picked'; path: string | null } | { kind: 'failed'; reason: string };

export interface PickDeps {
    /** 测试注入；生产从 `window.require` 取 */
    require?: (id: string) => any;
    /** 测试注入；生产从 `process.platform` 取 */
    platform?: string;
    /** 对话框的起始位置（通常是当前已选/已探测到的程序所在目录） */
    defaultPath?: string;
}

function resolveRequire(deps: PickDeps): ((id: string) => any) | null {
    if (deps.require) return deps.require;
    const req = (globalThis as any)?.window?.require;
    return typeof req === 'function' ? req : null;
}

function resolvePlatform(deps: PickDeps): string {
    if (deps.platform) return deps.platform;
    try {
        return (globalThis as any)?.process?.platform ?? '';
    } catch {
        return '';
    }
}

/**
 * 打开系统文件选择器。
 *
 * 用户取消 → `{ kind: 'picked', path: null }`（不是错误）；
 * 打不开 / 宿主不给答案 → `{ kind: 'failed', reason }`。
 */
export async function pickAppExecutable(deps: PickDeps = {}): Promise<PickResult> {
    const req = resolveRequire(deps);
    if (!req) {
        return { kind: 'failed', reason: '当前不是桌面端（浏览器打开思源），无法打开系统文件选择器' };
    }

    let invoke: ((channel: string, payload: unknown) => Promise<any>) | null = null;
    try {
        const electron = req('electron');
        if (electron?.ipcRenderer?.invoke) invoke = electron.ipcRenderer.invoke.bind(electron.ipcRenderer);
    } catch {
        invoke = null;
    }
    if (!invoke) {
        return { kind: 'failed', reason: 'Electron 接口不可用，无法打开系统文件选择器' };
    }

    let answer: any;
    try {
        answer = await invoke(SIYUAN_GET, buildDialogOptions(resolvePlatform(deps), deps.defaultPath));
    } catch (error) {
        return { kind: 'failed', reason: `打开文件选择器失败：${String(error)}` };
    }

    if (!answer || !Array.isArray(answer.filePaths)) {
        // 宿主版本不支持 showOpenDialog，或它被更严格的策略拦下：给出下一步而不是空手回去
        return { kind: 'failed', reason: '文件选择器没有返回路径（思源版本可能不支持），请改用自动探测' };
    }
    if (answer.canceled) return { kind: 'picked', path: null };
    const picked = answer.filePaths[0];
    return typeof picked === 'string' && picked.trim()
        ? { kind: 'picked', path: picked }
        : { kind: 'picked', path: null };
}
