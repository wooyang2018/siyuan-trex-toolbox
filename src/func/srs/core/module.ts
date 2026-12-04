/**
 * Internal SRS core initializer.
 *
 * Settings live in the module's setting panel; the only persisted data is the
 * review log used for daily caps.
 */

import type FMiscPlugin from '@/index';
import { DEFAULT_SRS_SETTINGS, type SRSSettings } from '@/types/srs';
import { initReviewLog, setPlugin } from './review-log';

/**
 * 每项设置允许的范围。定义在这里，加载路径（`applySettings`）与设置面板的
 * `set` 都从它取值 —— 之前同一组上下限写在三个地方，改一处就漏掉另两处。
 */
export const SRS_SETTING_BOUNDS = {
    newPerDay: { min: 1, max: 200 },
    reviewsPerDay: { min: 1, max: 1000 },
    dayStartHour: { min: 0, max: 23 },
} as const satisfies Record<keyof SRSSettings, { min: number; max: number }>;

let settings: SRSSettings = { ...DEFAULT_SRS_SETTINGS };
let coreLoaded = false;

export function getSettings(): SRSSettings {
    return settings;
}

export function updateSetting<K extends keyof SRSSettings>(
    key: K,
    value: SRSSettings[K],
): void {
    settings = { ...settings, [key]: clampSetting(key, value) };
}

export function applySettings(values?: Partial<Record<keyof SRSSettings, unknown>>): void {
    if (!values) return;
    settings = {
        newPerDay: clampSetting('newPerDay', values.newPerDay, settings.newPerDay),
        reviewsPerDay: clampSetting(
            'reviewsPerDay',
            values.reviewsPerDay,
            settings.reviewsPerDay,
        ),
        dayStartHour: clampSetting('dayStartHour', values.dayStartHour, settings.dayStartHour),
    };
}

/** Clamp to the key's declared range; non-numeric input keeps the fallback. */
export function clampSetting<K extends keyof SRSSettings>(
    key: K,
    value: unknown,
    fallback?: number,
): SRSSettings[K] {
    const numeric = Number(value);
    const bounds = SRS_SETTING_BOUNDS[key];
    if (!Number.isFinite(numeric)) {
        return (fallback ?? settings[key]) as SRSSettings[K];
    }
    return Math.min(bounds.max, Math.max(bounds.min, Math.round(numeric))) as SRSSettings[K];
}

export async function load(plugin: FMiscPlugin): Promise<void> {
    if (coreLoaded) return;
    coreLoaded = true;
    setPlugin(plugin);
    try {
        await initReviewLog();
        console.debug('[SRS-Core] module loaded');
    } catch (error) {
        console.error('[SRS-Core] module load failed:', error);
        coreLoaded = false;
        throw error;
    }
}

export function unload(): void {
    if (!coreLoaded) return;
    coreLoaded = false;
    console.debug('[SRS-Core] module unloaded');
}
