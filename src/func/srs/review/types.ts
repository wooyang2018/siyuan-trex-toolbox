import type { Rating, ReviewScope, SRSCard } from '@/types/srs';
import type { ParsedFlashcard } from '../core/parse';

export interface ReviewSession {
    scope: ReviewScope;
    cards: SRSCard[];
    currentIndex: number;
    startTime: number;
    reviewedCount: number;
    correctCount: number;
    ratingCounts: Record<Rating, number>;
}

/** Everything the progress bar needs; nothing here changes with time. */
export interface ReviewStats {
    total: number;
    currentIndex: number;
}

/** Everything the summary screen shows. */
export interface ReviewSummaryData {
    reviewed: number;
    accuracy: number;
    elapsedTime: number;
    ratingCounts: Record<Rating, number>;
}

export interface CardRenderData {
    card: SRSCard;
    display: ParsedFlashcard;
}

export interface StartResult {
    session?: ReviewSession;
    message?: string;
}
