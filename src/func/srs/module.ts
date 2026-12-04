import type FMiscPlugin from '@/index';
import { showMessage } from 'siyuan';
import { getActiveDoc } from '@frostime/siyuan-plugin-kits';
import { solidDialog } from '@/libs/dialog';
import { load as initCore, unload as unloadCore, getSettings, updateSetting, applySettings } from './core/module';
import { FocusSession } from './focus/components/FocusSession';
import type { ReviewScope } from '@/types/srs';
import './core/index.scss';
import './focus/index.scss';

export const name = 'SRS';
export let enabled = false;

export const category: SettingCategory = 'toggles';
export const toggleGroup: ToggleGroup = 'learning';

const numberItem = (
    key: 'newPerDay' | 'reviewsPerDay' | 'dayStartHour',
    title: string,
    description: string,
    min: number,
    max: number,
) => ({
    key,
    type: 'number' as const,
    title,
    description,
    get: () => getSettings()[key],
    set: (value: any) => {
        const numeric = Number(value);
        updateSetting(
            key,
            Number.isFinite(numeric)
                ? Math.min(max, Math.max(min, Math.round(numeric)))
                : getSettings()[key],
        );
    },
});

export const declareSetting = {
    title: '闪卡复习',
    description:
        '按当前文档或块复习 L1–L4 闪卡，支持填空遮词、单选/多选判分与本轮统计。牌组与卡片管理仍用思源原生闪卡。',
    toggle: { defaultEnabled: true },
    configLoad: (values: Record<string, any>) => applySettings(values ?? {}),
    configDump: () => ({ ...getSettings() }),
    configs: [
        numberItem('newPerDay', '每日新卡上限', '仅约束「今日到期」队列；按页/块即时练不占额度。', 1, 200),
        numberItem('reviewsPerDay', '每日复习上限', '仅约束「今日到期」队列；按页/块即时练不占额度。', 1, 1000),
        numberItem('dayStartHour', '每日起始小时', '跨零点学习时用来划分“今天”，默认 4 点。', 0, 23),
    ],
};

function openReview(scope: ReviewScope): void {
    let dialog: ReturnType<typeof solidDialog> | null = null;
    dialog = solidDialog({
        title: '闪卡复习',
        width: '94%',
        height: '88vh',
        maxWidth: '1180px',
        loader: () =>
            FocusSession({
                scope,
                onClose: () => dialog?.close(),
            }),
    });
}

function currentDocId(): string {
    try {
        return getActiveDoc() || '';
    } catch (error) {
        console.error('[SRS] getActiveDoc failed:', error);
        return '';
    }
}

function reviewCurrentDoc(): void {
    const docId = currentDocId();
    if (!docId) {
        showMessage('请先打开一篇文档，再复习本篇闪卡', 3000);
        return;
    }
    openReview({ kind: 'document', id: docId });
}

function reviewDue(): void {
    openReview({ kind: 'due' });
}

function registerTopMenu(plugin: FMiscPlugin): void {
    plugin.registerMenuTopMenu('srs', [
        { label: '复习当前文档闪卡', icon: 'iconRiffCard', click: reviewCurrentDoc },
        { label: '复习今日到期', icon: 'iconRiffCard', click: reviewDue },
    ]);
}

function registerCommands(plugin: FMiscPlugin): void {
    plugin.addCommandV2({
        langKey: 'srsReviewDoc',
        langText: '闪卡：复习当前文档',
        hotkey: '⌥+R',
        callback: reviewCurrentDoc,
    });
    plugin.addCommandV2({
        langKey: 'srsReviewDue',
        langText: '闪卡：复习今日到期',
        hotkey: '⌥+⇧+R',
        callback: reviewDue,
    });
}

function registerBlockReview(plugin: FMiscPlugin): void {
    plugin.eventBus.on('click-blockicon', (event: CustomEvent) => {
        const detail = event.detail;
        const blocks = Array.from((detail.blockElements || []) as HTMLElement[]);
        const blockId = blocks
            .map(
                (element) =>
                    element.closest('[data-node-id]')?.getAttribute('data-node-id') || '',
            )
            .find((id) => /^\d{14}-[a-z0-9]{7}$/.test(id));
        if (!blockId) return;
        detail.menu.addItem({
            label: '复习此处闪卡',
            icon: 'iconRiffCard',
            click: () => openReview({ kind: 'block', id: blockId }),
        });
    });

    plugin.eventBus.on('click-editortitleicon', (event: CustomEvent) => {
        const detail = event.detail;
        const rootId = String(detail?.data?.rootID || '');
        if (!rootId) return;
        detail.menu.addItem({
            label: '复习本篇闪卡',
            icon: 'iconRiffCard',
            click: () => openReview({ kind: 'document', id: rootId }),
        });
    });
}

export async function load(plugin: FMiscPlugin): Promise<void> {
    if (enabled) return;
    enabled = true;
    try {
        await initCore(plugin);
        registerTopMenu(plugin);
        registerCommands(plugin);
        registerBlockReview(plugin);
        console.debug('[SRS] module loaded');
    } catch (error) {
        enabled = false;
        console.error('[SRS] load failed:', error);
        throw error;
    }
}

export function unload(): void {
    if (!enabled) return;
    enabled = false;
    unloadCore();
    console.debug('[SRS] module unloaded');
}
