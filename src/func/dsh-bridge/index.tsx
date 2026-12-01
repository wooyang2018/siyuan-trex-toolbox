/**
 * DeepSeek Harness 侧边栏模块
 *
 * @description 在侧边栏嵌入 DeepSeek Harness 的 Web GUI，地址由 DSH 侧自动提供；
 * 支持拖拽选中文本或块内容插入输入框、提示词预设，以及块/文档/选区右键直接发送。
 */
import type FMiscPlugin from "@/index";
import { getBlockByID, getBlockKramdown } from "@/api";
import { getActiveDoc } from "@frostime/siyuan-plugin-kits";

import { DockController, type BlockDragPayload, type DockConfig, type DockDeps, type PromptPreset, type SendResult } from './dock-controller';
import { registerMenus, unregisterMenus, type TemplateVars } from './menus';
import { resolveDshEndpoint } from './dsh-token';
import { DshBridgeSettingPanel } from './settings-panel';
import { DEFAULT_BLOCK_REF_TEMPLATE } from './block-payload';

// ===== 常量 =====
const DOCK_TYPE = '-dsh-bridge-dock';
const BLOCK_ID_TEXT_TYPE = 'text/siyuan-block-id';
const BLOCK_ID_PATTERN = /\b\d{14}-[0-9a-z]{7}\b/i;
const CONFIG_STORAGE_NAME = 'dsh-bridge-config.json';

const DEFAULT_PROMPTS: PromptPreset[] = [
    { id: 'translate', icon: '🌐', name: '翻译',
      template: '请将以下内容翻译成中文：\n\n{{selection}}' },
    { id: 'research', icon: '🔬', name: 'Research & Summarize',
      template: 'Please research and summarize the following topic:\n\n{{selection}}' },
    { id: 'diagram', icon: '📊', name: 'Generate Diagram',
      template: 'Please generate a Mermaid diagram to illustrate:\n\n{{selection}}' },
    { id: 'polish', icon: '✨', name: '润色',
      template: '请润色以下内容，使其更加流畅自然：\n\n{{selection}}' },
];

// ===== 模块元数据 =====
export const name = 'DshBridge';
export let enabled = false;

export const category: SettingCategory = 'dsh';
export const declareSetting = {
    title: 'AI 侧边栏',
    description: '在侧边栏嵌入 DeepSeek Harness（DSH）：拖拽选中文本或块引用进输入框、提示词预设、块/文档/选区右键直接发送',
    toggle: { defaultEnabled: false },
    customPanel: () => (
        <DshBridgeSettingPanel
            config={config}
            defaultPrompts={DEFAULT_PROMPTS}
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
    prompts: [...DEFAULT_PROMPTS] as PromptPreset[],
    promptBarOpen: true,
    // 拖整块默认只发一行块引用；正文由 DSH 用 mcp__siyuan__* 自己取
    blockDragPayload: 'meta',
    blockRefTemplate: DEFAULT_BLOCK_REF_TEMPLATE,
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

// ===== 辅助：模板变量解析 =====
/**
 * 解析提示词模板，替换以下变量：
 * - {{selection}} 当前选中文本（或调用方传入的内容）
 * - {{docId}}     当前文档 ID
 * - {{docTitle}}  当前文档标题
 *
 * 全部用函数式替换，避免内容里的 `$&`、`$1` 被当成替换模式。
 */
const resolveTemplateWith = async (template: string, vars: TemplateVars = {}): Promise<string> => {
    let result = template;
    const docId = vars.docId ?? getActiveDoc() ?? '';

    if (result.includes('{{selection}}')) {
        const selection = vars.selection ?? window.getSelection()?.toString() ?? '';
        result = result.replace(/\{\{selection\}\}/g, () => selection);
    }

    if (result.includes('{{docId}}')) {
        result = result.replace(/\{\{docId\}\}/g, () => docId);
    }

    if (result.includes('{{docTitle}}')) {
        let title = vars.docTitle ?? '';
        if (!title && docId) {
            try {
                const doc = await getBlockByID(docId);
                title = doc?.content ?? '';
            } catch { /* ignore */ }
        }
        result = result.replace(/\{\{docTitle\}\}/g, () => title);
    }

    return result;
};

/** 提示词栏使用：变量取当前选中文本与当前文档 */
const resolveTemplate = (template: string): Promise<string> => resolveTemplateWith(template);

// ===== 模块状态 =====
let plugin_: FMiscPlugin | null = null;
let dockController: DockController | null = null;

/** 用户手工指定的 DSH 可执行文件路径（探测失败时用），随配置持久化 */
let dshAppPath = '';

/** 插件自己的目录：<dataDir>/plugins/<name> */
const pluginDirectory = (): string | null => {
    try {
        const base = (window as any)?.siyuan?.config?.system?.dataDir;
        const name = plugin_?.name;
        const path = (window as any)?.require?.('path');
        if (!base || !name || !path) return null;
        return path.join(base, 'plugins', name);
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
        prompts: config.prompts,
        promptBarOpen: config.promptBarOpen,
        blockDragPayload: config.blockDragPayload,
        blockRefTemplate: config.blockRefTemplate,
        dshAppPath,
    });
};


// ===== Dock =====
function createDock(plugin: FMiscPlugin) {
    const useWebview = isElectronEnv();

    const deps: DockDeps = {
        resolveTemplate,
        copyToClipboard,
        blockIdFromElement,
        blockIdFromTransfer,
        saveConfig,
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
        registerMenus(plugin, {
            sendText: sendToAgent,
            resolveTemplateWith,
            getPrompts: () => config.prompts,
        });
    };

    plugin.loadData(CONFIG_STORAGE_NAME).then((stored: any) => {
        if (stored) {
            if (Array.isArray(stored.prompts)) config.prompts = stored.prompts;
            if (typeof stored.promptBarOpen === 'boolean') config.promptBarOpen = stored.promptBarOpen;
            if (stored.blockDragPayload === 'meta' || stored.blockDragPayload === 'markdown') {
                config.blockDragPayload = stored.blockDragPayload as BlockDragPayload;
            }
            if (typeof stored.blockRefTemplate === 'string' && stored.blockRefTemplate.trim()) {
                config.blockRefTemplate = stored.blockRefTemplate;
            }
            if (typeof stored.dshAppPath === 'string') dshAppPath = stored.dshAppPath;
        }
        if (!Array.isArray(config.prompts) || !config.prompts.length) {
            config.prompts = [...DEFAULT_PROMPTS];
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
