/**
 * DeepSeek Harness 侧边栏模块
 *
 * @description 在侧边栏嵌入 DeepSeek Harness 的 Web GUI，地址由 DSH 侧自动提供；
 * 支持拖拽选中文本或块引用插入输入框，以及块/文档/选区右键直接发送。
 */
import type FMiscPlugin from "@/index";
import { getBlockKramdown } from "@/api";
import { getActiveDoc } from "@frostime/siyuan-plugin-kits";

import { DockController, type BlockDragPayload, type DockConfig, type DockDeps, type SendResult } from './dock-controller';
import { registerMenus, unregisterMenus } from './menus';
import { resolveDshEndpoint } from './dsh-token';
import { DshBridgeSettingPanel } from './settings-panel';
import { DEFAULT_BLOCK_REF_TEMPLATE } from './block-payload';

// ===== 常量 =====
/** 插件名：设置的存储目录、插件目录都按它拼，避免各处硬编码漂移 */
const PLUGIN_NAME = 'siyuan-trex-toolbox';
const DOCK_TYPE = '-dsh-bridge-dock';
const BLOCK_ID_TEXT_TYPE = 'text/siyuan-block-id';
const BLOCK_ID_PATTERN = /\b\d{14}-[0-9a-z]{7}\b/i;
const CONFIG_STORAGE_NAME = 'dsh-bridge-config.json';

// ===== 模块元数据 =====
export const name = 'DshBridge';
export let enabled = false;

export const category: SettingCategory = 'dsh';
export const declareSetting = {
    title: 'AI 侧边栏',
    description: '在侧边栏嵌入 DeepSeek Harness（DSH）：拖拽选中文本或块引用进输入框、块/文档/选区右键直接发送',
    toggle: { defaultEnabled: false },
    customPanel: () => (
        <DshBridgeSettingPanel
            config={config}
            saveConfig={saveConfig}
            getAppPath={() => dshAppPath}
            setAppPath={(value) => { dshAppPath = value; void saveConfig(); }}
            bootstrapOptions={dshBootstrapOptions}
            endpoint={() => resolveDshEndpoint()}
        />
    ),
};

// ===== 模块配置 =====
const config: DockConfig = {
    // 拖整块默认只发一行块引用；正文由 DSH 用 mcp__siyuan__* 自己取
    blockDragPayload: 'meta',
    blockRefTemplate: DEFAULT_BLOCK_REF_TEMPLATE,
    // 拖选区默认附一行带 selection 的块引用：只发裸文本时模型无从知道它出自哪里
    selectionRef: true,
};

// ===== 辅助：提取块 ID =====
const extractBlockId = (value: string | null | undefined): string | null => {
    if (!value) return null;
    const m = value.match(BLOCK_ID_PATTERN);
    return m ? m[0] : null;
};

const blockIdFromElement = (target: EventTarget | null): string | null => {
    if (!(target instanceof Element)) return null;
    return target.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null;
};

const blockIdFromTransfer = (dt: DataTransfer | null): string | null => {
    if (!dt) return null;
    for (const t of [BLOCK_ID_TEXT_TYPE, 'application/x-siyuan-node-id',
                     'application/x-siyuan-block-id', 'text/plain', 'text/uri-list', 'text/html']) {
        try { const id = extractBlockId(dt.getData(t)); if (id) return id; } catch { /* ignore */ }
    }
    return null;
};

// ===== 辅助：剪贴板降级 =====
const copyToClipboard = (text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {
        const ta = Object.assign(document.createElement('textarea'),
            { value: text, style: 'position:fixed;top:-9999px;left:-9999px;' });
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch { /* ignore */ }
        ta.remove();
    });
};

// ===== 辅助：获取块内容 =====
/**
 * 通过 block/getBlockKramdown API 获取块的 kramdown 内容，
 * 清理 IAL 属性标记后返回纯 Markdown 文本。
 * 失败或内容为空时降级返回块 ID。
 */
const fetchBlockContent = async (blockId: string): Promise<string> => {
    try {
        const result = await getBlockKramdown(blockId);
        const kramdown = result?.kramdown || '';
        if (!kramdown.trim()) return blockId;
        // 清理 IAL 属性标记 {: id="..." updated="..." ...}
        const cleaned = kramdown.replace(/\{:[^}]*\}/g, '').trim();
        return cleaned || blockId;
    } catch {
        return blockId;
    }
};

// ===== 辅助：Electron webview 检测 =====
const isElectronEnv = (): boolean => /electron/i.test(navigator.userAgent);

// ===== 模块状态 =====
let plugin_: FMiscPlugin | null = null;
let dockController: DockController | null = null;

/** 用户手工指定的 DSH 可执行文件路径（探测失败时用），随配置持久化 */
let dshAppPath = '';

/** 插件自己的目录：<dataDir>/plugins/<name> */
const pluginDirectory = (): string | null => {
    try {
        const base = (window as any)?.siyuan?.config?.system?.dataDir;
        const name = plugin_?.name ?? registeredPluginName();
        const path = (window as any)?.require?.('path');
        if (!base || !name || !path) return null;
        return path.join(base, 'plugins', name);
    } catch {
        return null;
    }
};

/**
 * 模块被关掉时 `load()` 没跑过，`plugin_` 还是 null，但设置面板照样会渲染
 * （`customPanel` 不区分开关状态）。这时从宿主已加载的插件列表里找回自己，
 * 免得面板显示「无法定位插件目录」这种既不是事实、也没法操作的结论。
 */
const registeredPluginName = (): string | null => {
    try {
        const self = (window as any)?.siyuan;
        const plugins = self?.ws?.app?.plugins ?? [];
        const found = plugins.find((item: any) => item?.name === PLUGIN_NAME);
        return found?.name ?? null;
    } catch {
        return null;
    }
};

/** 组装 bootstrap 需要的两处路径 */
const dshBootstrapOptions = () => {
    const dir = pluginDirectory();
    const path = (window as any)?.require?.('path');
    if (!dir || !path) return null;
    return {
        bundleSource: path.join(dir, 'dsh-bundle'),
        helperPath: path.join(dir, 'dsh-install-helper.mjs'),
        appExecutable: dshAppPath.trim() || undefined,
    };
};

// ===== 菜单联动 =====
/**
 * 确保 AI 侧边栏已展开。
 *
 * SiYuan 只在 dock 首次显示时才调用 addDock 的 init，
 * 所以没打开过侧边栏时 click 一下 dock 图标，等它把控制器建出来。
 */
const ensureDockOpen = async (): Promise<boolean> => {
    if (dockController?.isMounted()) return true;

    // SiYuan 把 dock 图标渲染成 .dock__item[data-type=<注册时的 type>]，
    // 不同版本层级略有差异，按优先级逐个尝试。
    const selectors = [
        `.dock__item[data-type="${DOCK_TYPE}"]`,
        `#dockRight [data-type="${DOCK_TYPE}"]`,
        `[data-type="${DOCK_TYPE}"]`,
    ];
    let dockItem: HTMLElement | null = null;
    for (const selector of selectors) {
        dockItem = document.querySelector(selector) as HTMLElement | null;
        if (dockItem) break;
    }
    if (!dockItem) return false;

    dockItem.click();
    for (let i = 0; i < 20; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (dockController?.isMounted()) return true;
    }
    return false;
};

/** 菜单入口：把文本送进 AI 输入框，侧边栏不可用时降级复制 */
const sendToAgent = async (text: string): Promise<SendResult> => {
    if (!text.trim()) return 'clipboard';

    if (!(await ensureDockOpen()) || !dockController) {
        copyToClipboard(text);
        return 'clipboard';
    }
    return dockController.sendText(text);
};

// ===== 配置持久化 =====
const saveConfig = async () => {
    if (!plugin_) return;
    await plugin_.saveData(CONFIG_STORAGE_NAME, {
        blockDragPayload: config.blockDragPayload,
        blockRefTemplate: config.blockRefTemplate,
        selectionRef: config.selectionRef,
        dshAppPath,
    });
};


// ===== Dock =====
function createDock(plugin: FMiscPlugin) {
    const useWebview = isElectronEnv();

    const deps: DockDeps = {
        copyToClipboard,
        blockIdFromElement,
        blockIdFromTransfer,
        useWebview,
        fetchBlockContent,
        resolveUrl: resolveDshEndpoint,
        currentDocId: () => {
            try { return getActiveDoc() ?? ''; } catch { return ''; }
        },
    };

    plugin.addDock({
        config: {
            position: 'RightTop',
            size: { width: 300, height: 0 },
            icon: 'iconAI',
            title: 'DeepSeek Harness',
            show: true,
        },
        data: null,
        type: DOCK_TYPE,
        init(dock: any) {
            dockController = new DockController(dock.element, config, deps);
            dockController.mount();
        },
        destroy() {
            dockController?.dispose();
            dockController = null;
            console.log('[DSH Bridge] dock destroyed');
        },
    });
}

// ===== 生命周期 =====
export function load(plugin: FMiscPlugin) {
    if (enabled) return;
    enabled = true;
    plugin_ = plugin;

    const start = () => {
        createDock(plugin);
        registerMenus(plugin, { sendText: sendToAgent });
    };

    plugin.loadData(CONFIG_STORAGE_NAME).then((stored: any) => {
        if (stored) {
            if (stored.blockDragPayload === 'meta' || stored.blockDragPayload === 'markdown') {
                config.blockDragPayload = stored.blockDragPayload as BlockDragPayload;
            }
            if (typeof stored.blockRefTemplate === 'string' && stored.blockRefTemplate.trim()) {
                config.blockRefTemplate = stored.blockRefTemplate;
            }
            // 老配置里没有这个键 → 保持默认 true，不要被 undefined 覆写成「关」
            if (typeof stored.selectionRef === 'boolean') {
                config.selectionRef = stored.selectionRef;
            }
            if (typeof stored.dshAppPath === 'string') dshAppPath = stored.dshAppPath;
        }
        start();
    }).catch(() => start());
}

export function unload(plugin?: FMiscPlugin) {
    if (!enabled) return;
    enabled = false;
    const p = plugin || plugin_;
    if (p) unregisterMenus(p);
    dockController?.dispose();
    dockController = null;
    plugin_ = null;
}
