/**
 * SRS shared type definitions.
 *
 * The plugin is a review companion over SiYuan's native riffcards: the cards
 * themselves live in native decks, and only the review log is plugin-owned.
 */

/** Card types the L1–L4 templates can produce. */
export type CardType = 'cloze' | 'qa' | 'single-choice' | 'multi-choice';

/** Cognitive level encoded in the card's first line: L1（…）…L4（…） */
export type CardLevel = 1 | 2 | 3 | 4;

/** Rating grades (SM-2 based, via SiYuan native riffcard). */
export type Rating = 1 | 2 | 3 | 4;

/** Card scheduling state. */
export type CardState = 'new' | 'learning' | 'review' | 'relearning';

/** Where a review session got its cards. */
export type ReviewScope =
    | { kind: 'document'; id: string }
    | { kind: 'block'; id: string }
    | { kind: 'due' };

/** In-memory projection of a native riffcard. */
export interface SRSCard {
    id: string;
    /** Native riffcard ID (riffCardID), required by reviewRiffCard. */
    cardId: string;
    blockId: string;
    rootId: string;
    type: CardType;
    level?: CardLevel;
    deckId: string;
    front: string;
    back: string;
    lastReview: number; // timestamp ms
    nextReview: number; // timestamp ms
    reps: number;
    lapses: number;
    state: CardState;
    createdAt: number;
    updatedAt: number;
}

/** Daily caps. Only the due queue enforces them. */
export interface SRSSettings {
    /** New cards per day */
    newPerDay: number;
    /** Reviews per day */
    reviewsPerDay: number;
    /** Day starts at hour (0-23) */
    dayStartHour: number;
}

export const DEFAULT_SRS_SETTINGS: SRSSettings = {
    newPerDay: 20,
    reviewsPerDay: 200,
    dayStartHour: 4,
};

/** Review history entry; used for cross-session daily caps. */
export interface ReviewLogEntry {
    cardId: string;
    rating: Rating;
    /** Pre-review state, used to count new vs review cards. */
    state: CardState;
    reps: number;
    lapses: number;
    timestamp: number;
    scope: ReviewScope['kind'];
}
