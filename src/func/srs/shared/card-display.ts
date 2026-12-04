import type { SRSCard } from '@/types/srs';
import { parseFlashcard, stripKramdownArtifacts, type ParsedFlashcard } from '../core/parse';

export function getCardDisplay(card: SRSCard): ParsedFlashcard {
    return parseFlashcard(card.markdown, card.type);
}

export function formatDisplayText(text: string): string {
    return stripKramdownArtifacts(text)
        .replace(/==([^=]*?)==/g, '$1')
        .replace(/={2,}/g, '')
        .trim();
}

export function formatClozeQuestion(text: string): string {
    return stripKramdownArtifacts(text)
        .replace(/==([^=]*?)==/g, '____')
        .replace(/={2,}/g, '____')
        .trim();
}
