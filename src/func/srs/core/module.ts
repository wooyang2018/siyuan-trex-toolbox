/**
 * Internal SRS core initializer.
 *
 * Settings live in the module's setting panel; the only persisted data is the
 * review log used for daily caps.
 */

import type FMiscPlugin from '@/index';
import { DEFAULT_SRS_SETTINGS, type SRSSettings } from '@/types/srs';
import { initReviewLog, setPlugin } from './review-log';

let settings: SRSSettings = { ...DEFAULT_SRS_SETTINGS };
let coreLoaded = false;

export function getSettings(): SRSSettings {
    return settings;
}

export function updateSetting<K extends keyof SRSSettings>(
    key: K,
    value: SRSSettings[K],
): void {
    settings = { ...settings, [key]: value };
}

export function applySettings(values?: Partial<Record<keyof SRSSettings, unknown>>): void {
    if (!values) return;
    settings = {
        newPerDay: normalizeNumber(values.newPerDay, settings.newPerDay, 1, 200),
        reviewsPerDay: normalizeNumber(values.reviewsPerDay, settings.reviewsPerDay, 1, 1000),
        dayStartHour: normalizeNumber(values.dayStartHour, settings.dayStartHour, 0, 23),
    };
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

function normalizeNumber(
    value: unknown,
    fallback: number,
    min: number,
    max: number,
): number {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.min(max, Math.max(min, Math.round(numeric)));
}
