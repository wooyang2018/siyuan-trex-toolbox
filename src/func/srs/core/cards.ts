/**
 * Collect the cards for one review scope from SiYuan's native riffcards.
 *
 * There is no global card cache: a document/block session reads only the
 * candidate blocks under that scope, and a due session reads the kernel's due
 * list. Each card is projected from `blocks.markdown` + the native `riffCard`
 * schedule; nothing is written here.
 */

import type { CardState, ReviewScope, SRSCard } from '@/types/srs';
import {
    getBlockKramdown,
    getRiffCards,
    getRiffDueCards,
    sql,
} from '@/api';
import { inferCardLevel, inferCardType } from './card-type';

interface BlockRow {
    id: string;
    root_id?: string;
    rootID?: string;
    content?: string;
    markdown?: string;
}

interface NativeRow {
    id?: string;
    blockID?: string;
    blockId?: string;
    cardID?: string;
    deckID?: string;
    deckId?: string;
    riffCardID?: string;
    riffCard?: {
        due?: string | number;
        reps?: number;
        lapses?: number;
        state?: string | number;
        lastReview?: string | number;
    } | null;
    due?: string | number;
    reps?: number;
    lapses?: number;
    state?: string | number;
    lastReview?: string | number;
    created?: string | number;
    updated?: string | number;
    content?: string;
    markdown?: string;
    rootID?: string;
    root_id?: string;
    ial?: Record<string, string> | null;
}

export interface ScopeCollection {
    cards: SRSCard[];
    label: string;
    /** Blocks carrying custom-riff-decks but no live native card. */
    orphanCount: number;
}

const CARD_ID_SEPARATOR = '::';
const CHUNK_SIZE = 100;

export async function collectScopeCards(scope: ReviewScope): Promise<ScopeCollection> {
    if (scope.kind === 'due') return collectDueCards();

    const rows =
        scope.kind === 'document'
            ? await loadDocumentCandidates(scope.id)
            : await loadBlockCandidates(scope.id);
    const label =
        scope.kind === 'document' ? await loadDocumentTitle(scope.id) : '本块';
    return buildFromCandidates(rows, label);
}

/**
 * Refresh only one card's scheduling fields after a review. This replaces the
 * old full-deck scan.
 */
export async function refreshCardSchedule(card: SRSCard): Promise<SRSCard | null> {
    const rows = (await getRiffCards(card.deckId)) as NativeRow[];
    const row = rows.find((item) => getBlockId(item) === card.blockId);
    if (!row) return null;

    const schedule = readSchedule(row, card);
    return {
        ...card,
        cardId: String(row.riffCardID ?? row.cardID ?? card.cardId),
        ...schedule,
        updatedAt: Date.now(),
    };
}

async function buildFromCandidates(
    rows: BlockRow[],
    label: string,
): Promise<ScopeCollection> {
    const candidates = uniqueById(rows);
    if (candidates.length === 0) return { cards: [], label, orphanCount: 0 };

    const blockIds = candidates.map((row) => row.id);
    const deckByBlock = await loadDeckAttrs(blockIds);
    const deckIds = uniqueStrings([...deckByBlock.values()]);
    const cardsByBlock = await loadCardsByDeck(deckIds);

    const cards: SRSCard[] = [];
    for (const candidate of candidates) {
        const deckId = deckByBlock.get(candidate.id);
        const riff = deckId ? cardsByBlock.get(candidate.id) : undefined;
        if (!deckId || !riff || !isReviewable(riff)) continue;
        const markdown = await resolveMarkdown(candidate);
        if (!markdown) continue;
        const card = buildCard(candidate, riff, markdown, deckId);
        if (!card.cardId) continue;
        cards.push(card);
    }

    sortCards(cards);
    return { cards, label, orphanCount: candidates.length - cards.length };
}

async function collectDueCards(): Promise<ScopeCollection> {
    const rows = (await getRiffDueCards('')) as NativeRow[];
    const blockIds = uniqueStrings(rows.map(getBlockId));
    if (blockIds.length === 0) return { cards: [], label: '今日到期', orphanCount: 0 };

    const [blocks, deckByBlock] = await Promise.all([
        loadBlocks(blockIds),
        loadDeckAttrs(blockIds),
    ]);

    const cards: SRSCard[] = [];
    for (const row of rows) {
        const blockId = getBlockId(row);
        if (!blockId) continue;
        const block = blocks.get(blockId);
        const deckId = getDeckId(row, deckByBlock.get(blockId));
        if (!deckId) continue;
        const markdown = await resolveMarkdown({
            id: blockId,
            root_id: block?.root_id,
            content: block?.content,
            markdown: block?.markdown ?? row.markdown,
        });
        if (!markdown) continue;
        const card = buildCard(
            { id: blockId, root_id: block?.root_id, content: block?.content },
            row,
            markdown,
            deckId,
        );
        if (card.cardId) cards.push(card);
    }

    sortCards(cards);
    return { cards, label: '今日到期', orphanCount: 0 };
}

async function loadDocumentCandidates(docId: string): Promise<BlockRow[]> {
    return sql(
        `SELECT DISTINCT b.id, b.root_id, b.content, b.markdown
         FROM blocks b
         JOIN attributes a ON a.block_id = b.id AND a.name = 'custom-riff-decks'
         WHERE b.root_id = ${quote(docId)} AND a.value != ''
         LIMIT 500`,
    );
}

async function loadBlockCandidates(blockId: string): Promise<BlockRow[]> {
    return sql(
        `WITH RECURSIVE sub(id) AS (
             SELECT id FROM blocks WHERE id = ${quote(blockId)}
             UNION ALL
             SELECT b.id FROM blocks b JOIN sub s ON b.parent_id = s.id
         )
         SELECT DISTINCT b.id, b.root_id, b.content, b.markdown
         FROM blocks b
         JOIN sub ON sub.id = b.id
         JOIN attributes a ON a.block_id = b.id AND a.name = 'custom-riff-decks'
         WHERE a.value != ''
         LIMIT 500`,
    );
}

async function loadDocumentTitle(docId: string): Promise<string> {
    try {
        const rows = await sql(
            `SELECT content FROM blocks WHERE id = ${quote(docId)} LIMIT 1`,
        );
        return String(rows?.[0]?.content || '本篇');
    } catch (error) {
        console.error('[SRS] loadDocumentTitle failed:', error);
        return '本篇';
    }
}

async function loadBlocks(blockIds: string[]): Promise<Map<string, BlockRow>> {
    const blocks = new Map<string, BlockRow>();
    for (const chunkIds of chunk(blockIds, CHUNK_SIZE)) {
        const ids = chunkIds.map(quote).join(',');
        const rows = await sql(
            `SELECT id, root_id, content, markdown FROM blocks WHERE id IN (${ids}) LIMIT ${chunkIds.length}`,
        );
        for (const row of rows ?? []) blocks.set(row.id, row as BlockRow);
    }
    return blocks;
}

async function loadDeckAttrs(blockIds: string[]): Promise<Map<string, string>> {
    const decks = new Map<string, string>();
    for (const chunkIds of chunk(blockIds, CHUNK_SIZE)) {
        const ids = chunkIds.map(quote).join(',');
        const rows = await sql(
            `SELECT block_id, value FROM attributes
             WHERE block_id IN (${ids}) AND name = 'custom-riff-decks'
             LIMIT ${chunkIds.length * 8}`,
        );
        for (const row of rows ?? []) {
            const value = String(row.value || '').split(',')[0]?.trim();
            if (value && !decks.has(row.block_id)) decks.set(row.block_id, value);
        }
    }
    return decks;
}

/**
 * Load one deck's card list and index it by block ID. The kernel's
 * `getRiffCardsByBlockIDs` returns placeholders for freshly-added cards in
 * 3.8.12, so the deck list is the reliable source for scope collection.
 */
async function loadCardsByDeck(deckIds: string[]): Promise<Map<string, NativeRow>> {
    const byBlock = new Map<string, NativeRow>();
    for (const deckId of deckIds) {
        try {
            const rows = (await getRiffCards(deckId)) as NativeRow[];
            for (const row of rows) {
                const blockId = getBlockId(row);
                if (blockId && !byBlock.has(blockId)) byBlock.set(blockId, row);
            }
        } catch (error) {
            console.error('[SRS] getRiffCards failed:', deckId, error);
        }
    }
    return byBlock;
}

async function resolveMarkdown(row: BlockRow): Promise<string> {
    const cached = (row.markdown || row.content || '').trim();
    if (cached) return cached;
    try {
        const result = await getBlockKramdown(row.id);
        return String(result?.kramdown || '').trim();
    } catch (error) {
        console.error('[SRS] getBlockKramdown failed:', row.id, error);
        return '';
    }
}

function buildCard(
    block: BlockRow,
    row: NativeRow,
    markdown: string,
    deckId: string,
): SRSCard {
    const schedule = readSchedule(row);
    return {
        id: `${deckId}${CARD_ID_SEPARATOR}${block.id}`,
        cardId: String(row.riffCardID ?? row.cardID ?? ''),
        blockId: block.id,
        rootId: String(block.root_id || row.rootID || row.root_id || ''),
        type: inferCardType(markdown),
        level: inferCardLevel(markdown) ?? undefined,
        deckId,
        front: markdown,
        back: markdown,
        ...schedule,
    };
}

function readSchedule(
    row: NativeRow,
    fallback?: SRSCard,
): Pick<SRSCard, 'lastReview' | 'nextReview' | 'reps' | 'lapses' | 'state' | 'createdAt' | 'updatedAt'> {
    const rc = row.riffCard ?? row;
    const now = Date.now();
    const createdAt =
        parseNativeTime(row.created) ?? fallback?.createdAt ?? now;
    const updatedAt =
        parseNativeTime(row.updated) ?? fallback?.updatedAt ?? createdAt;
    const reps = Number(rc.reps ?? row.reps ?? fallback?.reps ?? 0) || 0;
    const lapses = Number(rc.lapses ?? row.lapses ?? fallback?.lapses ?? 0) || 0;
    const nextReview =
        parseNativeTime(rc.due ?? row.due) ?? fallback?.nextReview ?? now;
    const lastReview = Math.max(
        0,
        parseNativeTime(rc.lastReview) ??
            fallback?.lastReview ??
            (reps > 0 ? updatedAt : 0),
    );
    const state = normalizeState(rc.state ?? row.state, reps);
    return { lastReview, nextReview, reps, lapses, state, createdAt, updatedAt };
}

function getBlockId(row: NativeRow): string {
    return String(row.id ?? row.blockID ?? row.blockId ?? '');
}

function isReviewable(row: NativeRow): boolean {
    return Boolean(row.riffCardID || row.riffCard);
}

function getDeckId(row: NativeRow, attrDeck?: string): string {
    const direct = row.deckID ?? row.deckId;
    if (direct) return String(direct);
    const fromIal = row.ial?.['custom-riff-decks'];
    if (fromIal) return String(fromIal).split(',')[0]?.trim() || '';
    return attrDeck || '';
}

function normalizeState(state: NativeRow['state'], reps: number): CardState {
    if (typeof state === 'string') {
        const lower = state.toLowerCase();
        if (lower.includes('relearn')) return 'relearning';
        if (lower.includes('learn')) return 'learning';
        if (lower.includes('review')) return 'review';
        if (lower.includes('new')) return 'new';
    }
    const numeric = Number(state);
    if (!Number.isFinite(numeric)) return reps > 0 ? 'review' : 'new';
    if (numeric <= 0) return 'new';
    if (numeric === 1) return reps > 0 ? 'learning' : 'new';
    if (numeric === 2) return 'review';
    return 'relearning';
}

function parseNativeTime(value: unknown): number | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'number') return value > 1_000_000_000_000 ? value : value * 1000;
    const text = String(value).trim();
    if (/^\d{14}$/.test(text)) {
        const year = Number(text.slice(0, 4));
        const month = Number(text.slice(4, 6)) - 1;
        const day = Number(text.slice(6, 8));
        const hour = Number(text.slice(8, 10));
        const minute = Number(text.slice(10, 12));
        const second = Number(text.slice(12, 14));
        return new Date(year, month, day, hour, minute, second).getTime();
    }
    const time = new Date(text.replace(' ', 'T')).getTime();
    return Number.isFinite(time) ? time : null;
}

function sortCards(cards: SRSCard[]): void {
    cards.sort((a, b) => {
        const aNew = a.state === 'new' ? 1 : 0;
        const bNew = b.state === 'new' ? 1 : 0;
        if (aNew !== bNew) return aNew - bNew;
        return a.nextReview - b.nextReview;
    });
}

function uniqueById(rows: BlockRow[]): BlockRow[] {
    const map = new Map<string, BlockRow>();
    for (const row of rows) {
        if (row.id && !map.has(row.id)) map.set(row.id, row);
    }
    return [...map.values()];
}

function uniqueStrings(values: string[]): string[] {
    return [...new Set(values.filter(Boolean))];
}

function chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
    return chunks;
}

function quote(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}
