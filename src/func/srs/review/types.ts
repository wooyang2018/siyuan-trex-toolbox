import type { Rating, ReviewScope, SRSCard } from '@/types/srs';
import type { ParsedFlashcard } from '../core/parse';

export interface ReviewSession {
    scope: ReviewScope;
    cards: SRSCard[];
    currentIndex: number;
    revealed: boolean;
    startTime: number;
    reviewedCount: number;
    correctCount: number;
    skippedCount: number;
    ratingCounts: Record<Rating, number>;
}

export interface ReviewStats {
    total: number;
    reviewed: number;
    correct: number;
    skipped: number;
    remaining: number;
    elapsedTime: number;
    progress: number;
    currentIndex: number;
}

export interface ReviewSummaryData extends ReviewStats {
    ratingCounts: Record<Rating, number>;
    accuracy: number;
}

export interface CardRenderData {
    card: SRSCard;
    display: ParsedFlashcard;
    isRevealed: boolean;
}

export type EmptyReason = 'no-cards' | 'cap' | 'orphans' | 'error';

export interface StartResult {
    session?: ReviewSession;
    empty?: EmptyReason;
    message?: string;
}
