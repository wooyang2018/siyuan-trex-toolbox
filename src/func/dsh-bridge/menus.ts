/**
 * 思源 → AI 侧边栏 的菜单联动
 *
 * @description
 * 把「当前正在看的内容」一句话送进 AI 输入框，省掉手动复制粘贴或拖拽：
 * - 块标菜单：块的 Markdown、块 ID，或套用提示词预设
 * - 文档菜单：文档 ID + 标题、文档全文
 * - 编辑器右键：选中文本，或套用提示词预设
 *
 * 所有发送都走 dsh-bridge 的 DockController；侧边栏没打开时由调用方先尝试打开，
 * 仍不可用则降级为复制到剪贴板。
 */
import { showMessage } from 'siyuan';

import type FMiscPlugin from '@/index';
import type { SendResult, PromptPreset } from './dock-controller';
import { getBlockByID, getBlockKramdown } from '@/api';

export interface TemplateVars {
    /** 代替提示词模板里的 {{selection}} */
    selection?: string;
    /** 代替 {{docId}} */
    docId?: string;
    /** 代替 {{docTitle}} */
    docTitle?: string;
}

export interface MenuDeps {
    /** 把文本送进 AI 输入框，返回注入结果 */
    sendText: (text: string) => Promise<SendResult>;
    /** 解析提示词模板（与提示词栏共用同一套变量） */
    resolveTemplateWith: (template: string, vars: TemplateVars) => Promise<string>;
    /** 读取当前配置的提示词预设 */
    getPrompts: () => PromptPreset[];
}

interface MenuNode {
    label: string;
    icon?: string;
    type?: 'submenu';
    submenu?: MenuNode[];
    click?: () => void | Promise<void>;
}

const BLOCK_ID_PATTERN = /\b\d{14}-[0-9a-z]{7}\b/i;

/** 去掉 kramdown 里的 IAL 属性块，只留正文 */
const cleanKramdown = (kramdown: string): string =>
    (kramdown || '').replace(/\{:[^}]*\}/g, '').trim();

// =====================================================================
//  内容读取
// =====================================================================

const readBlockMarkdown = async (ids: string[]): Promise<string> => {
    const parts: string[] = [];
    for (const id of ids) {
        try {
            const res = await getBlockKramdown(id);
            const text = cleanKramdown(res?.kramdown ?? '');
            parts.push(text || id);
        } catch {
            parts.push(id);
        }
    }
    return parts.join('\n\n');
};

const readDocTitle = async (docId: string): Promise<string> => {
    try {
        const doc = await getBlockByID(docId);
        return doc?.content ?? '';
    } catch {
        return '';
    }
};

/** 从 click-blockicon 的 detail 里取块 ID 列表（兼容单选与多选） */
const collectBlockIds = (detail: any): string[] => {
    const ids: string[] = [];

    if (Array.isArray(detail?.blockElements)) {
        for (const el of detail.blockElements) {
            const id = el?.dataset?.nodeId;
            if (typeof id === 'string' && BLOCK_ID_PATTERN.test(id)) ids.push(id);
        }
    }
    const single = detail?.data?.id;
    if (!ids.length && typeof single === 'string' && BLOCK_ID_PATTERN.test(single)) {
        ids.push(single);
    }
    return [...new Set(ids)];
};

// =====================================================================
//  菜单构建
// =====================================================================

/** 统一的发送动作：注入成功给成功提示，降级时说明已复制 */
const send = async (deps: MenuDeps, text: string, label: string): Promise<void> => {
    const result = await deps.sendText(text);
    if (result === 'injected') {
        showMessage(`✓ 已发送：${label}`, 1500, 'info');
    } else {
        showMessage('AI 输入框不可用，已复制到剪贴板', 3000, 'info');
    }
};

/**
 * 把提示词预设展开成菜单项。
 * selection 用懒加载函数，点击时才读块内容，避免右击菜单就发起网络请求。
 */
const buildPromptItems = (
    deps: MenuDeps,
    getVars: () => Promise<TemplateVars>,
): MenuNode[] =>
    deps.getPrompts()
        .filter((preset) => preset.template?.trim())
        .map((preset) => ({
            label: `${preset.icon} ${preset.name || preset.id}`,
            click: async () => {
                const text = await deps.resolveTemplateWith(preset.template, await getVars());
                await send(deps, text, preset.name || preset.id);
            },
        }));

const buildBlockSubmenu = (deps: MenuDeps, ids: string[]): MenuNode[] => {
    const items: MenuNode[] = [
        {
            label: ids.length > 1 ? `发送 ${ids.length} 个块的 Markdown` : '发送此块（Markdown）',
            icon: 'iconFile',
            click: async () => send(deps, await readBlockMarkdown(ids), '块内容'),
        },
        {
            label: ids.length > 1 ? '发送块 ID 列表' : '发送块 ID',
            icon: 'iconCopy',
            click: () => send(deps, ids.join('\n'), '块 ID'),
        },
    ];

    // 预设里的 {{selection}} 用块内容填充
    items.push(...buildPromptItems(deps, async () => ({
        selection: await readBlockMarkdown(ids),
    })));

    return items;
};

const buildDocSubmenu = (deps: MenuDeps, docId: string): MenuNode[] => [
    {
        label: '发送文档信息（ID + 标题）',
        icon: 'iconInfo',
        click: async () => {
            const title = await readDocTitle(docId);
            await send(deps, `文档：${title || docId}\n文档 ID：${docId}`, '文档信息');
        },
    },
    {
        label: '发送文档全文（Markdown）',
        icon: 'iconFile',
        click: async () => send(deps, await readBlockMarkdown([docId]), '文档全文'),
    },
];

// =====================================================================
//  事件处理
// =====================================================================

type DetailHandler = (detail: any) => void;

let handlerBlockIcon: DetailHandler | null = null;
let handlerDocIcon: DetailHandler | null = null;
let handlerDocTree: DetailHandler | null = null;
let handlerContentMenu: DetailHandler | null = null;

export const registerMenus = (plugin: FMiscPlugin, deps: MenuDeps): void => {
    // ── 块标菜单 ──
    handlerBlockIcon = (detail: any) => {
        if (!detail?.menu) return;
        const ids = collectBlockIds(detail);
        if (!ids.length) return;
        detail.menu.addItem({
            label: 'DSH',
            icon: 'iconAI',
            type: 'submenu',
            submenu: buildBlockSubmenu(deps, ids),
        });
    };
    plugin.eventBus.on('click-blockicon', handlerBlockIcon);

    // ── 文档标题图标菜单 ──
    handlerDocIcon = (detail: any) => {
        if (!detail?.menu) return;
        const docId = detail?.data?.rootID ?? detail?.data?.id;
        if (typeof docId !== 'string' || !BLOCK_ID_PATTERN.test(docId)) return;
        detail.menu.addItem({
            label: 'DSH',
            icon: 'iconAI',
            type: 'submenu',
            submenu: buildDocSubmenu(deps, docId),
        });
    };
    plugin.eventBus.on('click-editortitleicon', handlerDocIcon);

    // ── 文档树右键菜单 ──
    handlerDocTree = (detail: any) => {
        if (!detail?.menu || !detail?.elements) return;
        const elements = Array.from(detail.elements) as HTMLElement[];
        // 只处理文档节点，笔记本节点不参与
        const docNodes = elements.filter((ele) => {
            const id = ele?.dataset?.nodeId;
            return typeof id === 'string' && BLOCK_ID_PATTERN.test(id) && ele.dataset.type !== 'notebook';
        });
        if (!docNodes.length) return;

        if (docNodes.length > 1) {
            detail.menu.addItem({
                label: `DSH：发送 ${docNodes.length} 个文档 ID`,
                icon: 'iconAI',
                click: () =>
                    send(deps, docNodes.map((ele) => ele.dataset.nodeId).join('\n'), '文档 ID'),
            });
            return;
        }

        detail.menu.addItem({
            label: 'DSH',
            icon: 'iconAI',
            type: 'submenu',
            submenu: buildDocSubmenu(deps, docNodes[0].dataset.nodeId!),
        });
    };
    plugin.eventBus.on('open-menu-doctree', handlerDocTree);

    // ── 编辑器右键菜单：仅在存在选区时出现 ──
    handlerContentMenu = (detail: any) => {
        if (!detail?.menu) return;
        const selection = window.getSelection()?.toString() ?? '';
        if (!selection.trim()) return;

        detail.menu.addItem({
            label: 'DSH',
            icon: 'iconAI',
            type: 'submenu',
            submenu: [
                {
                    label: '发送选中内容',
                    icon: 'iconFile',
                    click: () => send(deps, selection, '选中内容'),
                },
                ...buildPromptItems(deps, async () => ({ selection })),
            ],
        });
    };
    plugin.eventBus.on('open-menu-content', handlerContentMenu);
};

export const unregisterMenus = (plugin: FMiscPlugin): void => {
    const pairs: Array<[string, DetailHandler | null]> = [
        ['click-blockicon', handlerBlockIcon],
        ['click-editortitleicon', handlerDocIcon],
        ['open-menu-doctree', handlerDocTree],
        ['open-menu-content', handlerContentMenu],
    ];
    for (const [event, handler] of pairs) {
        if (handler) plugin.eventBus.off(event as any, handler as any);
    }
    handlerBlockIcon = null;
    handlerDocIcon = null;
    handlerDocTree = null;
    handlerContentMenu = null;
};
