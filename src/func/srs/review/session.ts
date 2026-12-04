/**
 * Review session state machine.
 *
 * The session owns an explicit card list collected for one scope, so a block or
 * document session reviews exactly that scope. Native scheduling is still the
 * source of truth: each rating is written back through `reviewRiffCard`, then
 * only that card is refreshed.
 */

import { createStore, produce } from 'solid-js/store';
import type { Rating, ReviewScope } from '@/types/srs';
import { reviewRiffCard, skipReviewRiffCard } from '@/api';
import { collectScopeCards, refreshCardSchedule } from '../core/cards';
import { getReviewLog, appendReviewLog } from '../core/review-log';
import { getSettings } from '../core/module';
import { getCardDisplay } from '../shared/card-display';
import { buildDueQueue, countReviewedToday } from './queue';
import type {
    CardRenderData,
    ReviewSession,
    ReviewStats,
    ReviewSummaryData,
    StartResult,
} from './types';

interface ReviewStoreState {
    session: ReviewSession | null;
    summary: ReviewSummaryData | null;
}

const [store, setStore] = createStore<ReviewStoreState>({
    session: null,
    summary: null,
});

export async function startSession(scope: ReviewScope): Promise<StartResult> {
    let collection;
    try {
        collection = await collectScopeCards(scope);
    } catch (error) {
        console.error('[SRS] collectScopeCards failed:', error);
        return {
            empty: 'error',
            message: `读取闪卡失败：${errorMessage(error)}`,
        };
    }

    if (collection.cards.length === 0) {
        if (collection.orphanCount > 0) {
            return {
                empty: 'orphans',
                message: `本页有 ${collection.orphanCount} 张卡片属性指向已删除或不存在的牌组，未参与复习。请用 siyuan-flashcard 重新确认牌组并注册。`,
            };
        }
        return {
            empty: 'no-cards',
            message:
                scope.kind === 'due'
                    ? '今日没有到期卡片。'
                    : '本页还没有注册闪卡。先用 siyuan-flashcard 制卡并注册牌组。',
        };
    }

    let cards = collection.cards;
    if (scope.kind === 'due') {
        const settings = getSettings();
        const today = countReviewedToday(getReviewLog(), settings.dayStartHour);
        const dueIds = new Set(buildDueQueue(cards, settings, today));
        cards = cards.filter((card) => dueIds.has(card.id));
        if (cards.length === 0) {
            return {
                empty: 'cap',
                message: '今日复习额度已用完，可在设置里调整新卡/复习上限。',
            };
        }
    }

    const session: ReviewSession = {
        scope,
        cards,
        currentIndex: 0,
        revealed: false,
        startTime: Date.now(),
        reviewedCount: 0,
        correctCount: 0,
        skippedCount: 0,
        ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0 },
    };
    setStore({ session, summary: null });
    return { session };
}

export function getCurrentCardData(): CardRenderData | null {
    const session = store.session;
    if (!session) return null;
    const card = session.cards[session.currentIndex];
    if (!card) return null;
    return { card, display: getCardDisplay(card), isRevealed: session.revealed };
}

export function revealCard(): void {
    setStore(
        produce((state) => {
            if (state.session) state.session.revealed = true;
        }),
    );
}

export async function rateCard(
    rating: Rating,
    wasCorrect?: boolean,
): Promise<CardRenderData | null> {
    const session = store.session;
    if (!session) return null;
    const card = session.cards[session.currentIndex];
    if (!card) return null;

    await reviewRiffCard(card.deckId, card.blockId, rating);
    const updated = await refreshCardSchedule(card);
    const isCorrect = wasCorrect !== undefined ? wasCorrect : rating >= 3;

    await appendReviewLog({
        cardId: card.id,
        rating,
        state: card.state,
        reps: updated?.reps ?? card.reps,
        lapses: updated?.lapses ?? card.lapses,
        timestamp: Date.now(),
        scope: session.scope.kind,
    });

    setStore(
        produce((state) => {
            if (!state.session) return;
            if (updated) state.session.cards[state.session.currentIndex] = updated;
            state.session.reviewedCount++;
            state.session.ratingCounts[rating]++;
            if (isCorrect) state.session.correctCount++;
            state.session.currentIndex++;
            state.session.revealed = false;
        }),
    );

    if (store.session!.currentIndex >= store.session!.cards.length) {
        finishSession();
        return null;
    }
    return getCurrentCardData();
}

export async function skipCard(): Promise<CardRenderData | null> {
    const session = store.session;
    if (!session) return null;
    const card = session.cards[session.currentIndex];
    if (!card) return null;

    await skipReviewRiffCard(card.deckId, card.blockId);
    setStore(
        produce((state) => {
            if (!state.session) return;
            state.session.skippedCount++;
            state.session.currentIndex++;
            state.session.revealed = false;
        }),
    );

    if (store.session!.currentIndex >= store.session!.cards.length) {
        finishSession();
        return null;
    }
    return getCurrentCardData();
}

export function getReviewStats(): ReviewStats | null {
    const session = store.session;
    if (!session) return null;
    const total = session.cards.length;
    return {
        total,
        reviewed: session.reviewedCount,
        correct: session.correctCount,
        skipped: session.skippedCount,
        remaining: total - session.currentIndex,
        elapsedTime: Date.now() - session.startTime,
        progress: total ? session.currentIndex / total : 0,
        currentIndex: session.currentIndex,
    };
}

export function getLastSummary(): ReviewSummaryData | null {
    return store.summary;
}

export function discardSession(): void {
    setStore({ session: null });
}

function finishSession(): void {
    if (!store.session) return;
    setStore('summary', createSummary(store.session));
    setStore('session', null);
}

function createSummary(session: ReviewSession): ReviewSummaryData {
    const elapsedTime = Date.now() - session.startTime;
    const accuracy = session.reviewedCount
        ? session.correctCount / session.reviewedCount
        : 0;
    return {
        total: session.cards.length,
        reviewed: session.reviewedCount,
        correct: session.correctCount,
        skipped: session.skippedCount,
        remaining: Math.max(0, session.cards.length - session.currentIndex),
        elapsedTime,
        progress: session.cards.length
            ? Math.min(1, session.currentIndex / session.cards.length)
            : 0,
        ratingCounts: { ...session.ratingCounts },
        accuracy,
        currentIndex: session.currentIndex,
    };
}

function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
}
