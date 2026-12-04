/**
 * Pure queue rules for the due-card session.
 *
 * Kept free of `@/api` so the Node test runner can import it directly.
 */

import type { ReviewLogEntry, SRSCard, SRSSettings } from '@/types/srs';

export interface TodayCount {
    review: number;
    new: number;
}

/**
 * A card is due if it is new, or its next review is in the past. Learning /
 * relearning cards already reviewed today do not reappear until the next day.
 */
export function isCardDue(card: SRSCard, dayStartHour: number): boolean {
    if (card.state === 'new') return true;
    const now = Date.now();
    if (card.nextReview > now) return false;
    if (
        (card.state === 'learning' || card.state === 'relearning') &&
        card.lastReview > 0
    ) {
        const dayStart = new Date(now);
        dayStart.setHours(dayStartHour, 0, 0, 0);
        if (dayStart.getTime() > now) dayStart.setDate(dayStart.getDate() - 1);
        if (card.lastReview >= dayStart.getTime()) return false;
    }
    return true;
}

/**
 * Build the due queue: review cards first (oldest due first), new cards last,
 * capped by the remaining daily allowance.
 */
export function buildDueQueue(
    cards: SRSCard[],
    settings: SRSSettings,
    todayReviewed: TodayCount = { review: 0, new: 0 },
): string[] {
    const dueCards = cards.filter((card) => isCardDue(card, settings.dayStartHour));
    const remainingReviewSlots = Math.max(0, settings.reviewsPerDay - todayReviewed.review);
    const remainingNewSlots = Math.max(0, settings.newPerDay - todayReviewed.new);

    const reviewCards = dueCards
        .filter((card) => card.state !== 'new')
        .sort((a, b) => a.nextReview - b.nextReview)
        .slice(0, remainingReviewSlots);
    const newCards = dueCards
        .filter((card) => card.state === 'new')
        .slice(0, remainingNewSlots);
    return [...reviewCards, ...newCards].map((card) => card.id);
}

/**
 * Count today's reviews for the due queue. Page/block practice is deliberately
 * excluded: explicit practice should not consume the daily due allowance.
 * Legacy entries without `scope` are treated as due for backward compatibility.
 */
export function countReviewedToday(
    entries: ReviewLogEntry[],
    dayStartHour: number,
    now = Date.now(),
): TodayCount {
    const dayStart = new Date(now);
    dayStart.setHours(dayStartHour, 0, 0, 0);
    if (new Date(now).getHours() < dayStartHour) {
        dayStart.setDate(dayStart.getDate() - 1);
    }
    const dayStartMs = dayStart.getTime();

    let review = 0;
    let fresh = 0;
    for (const entry of entries) {
        if (entry.timestamp < dayStartMs) continue;
        if (entry.scope && entry.scope !== 'due') continue;
        if (entry.state === 'new') fresh++;
        else review++;
    }
    return { review, new: fresh };
}
