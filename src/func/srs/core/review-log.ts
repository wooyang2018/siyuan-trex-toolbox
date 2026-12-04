/**
 * Review history storage — the only plugin-owned data.
 *
 * Cards and schedules stay in SiYuan native decks; this log only tracks how
 * many reviews happened today so the due queue can enforce daily caps.
 */

import type FMiscPlugin from '@/index';
import type { ReviewLogEntry } from '@/types/srs';

const STORAGE_KEY = 'srs-review-log.json';
const MAX_ENTRIES = 10000;

let pluginRef: FMiscPlugin | null = null;
let entries: ReviewLogEntry[] = [];

export function setPlugin(plugin: FMiscPlugin): void {
    pluginRef = plugin;
}

export async function initReviewLog(): Promise<void> {
    if (!pluginRef) {
        console.error('[SRS] initReviewLog: plugin not ready');
        return;
    }
    const raw = await pluginRef.loadData(STORAGE_KEY);
    const parsed = typeof raw === 'string' ? safeParse(raw) : raw;
    entries = Array.isArray(parsed) ? (parsed as ReviewLogEntry[]) : [];
}

export function getReviewLog(): ReviewLogEntry[] {
    return entries;
}

export async function appendReviewLog(entry: ReviewLogEntry): Promise<void> {
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) {
        entries = entries.slice(-MAX_ENTRIES);
    }
    if (!pluginRef) return;
    try {
        await pluginRef.saveData(STORAGE_KEY, entries);
    } catch (error) {
        console.error('[SRS] saveReviewLog failed:', error);
    }
}

function safeParse(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch (error) {
        console.error('[SRS] parse review log failed:', error);
        return [];
    }
}
