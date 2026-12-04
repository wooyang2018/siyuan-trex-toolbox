import type { CardType, SRSCard } from '@/types/srs';
import { parseFlashcard, stripKramdownArtifacts, type ParsedFlashcard } from '../core/parse';

const BROWSER_CARD_TYPES: CardType[] = [
    'cloze',
    'qa',
    'single-choice',
    'multi-choice',
];

export function toBrowserCardType(type: string): CardType {
    return BROWSER_CARD_TYPES.includes(type as CardType)
        ? (type as CardType)
        : 'qa';
}

export function getCardDisplay(card: SRSCard): ParsedFlashcard {
    return parseFlashcard(
        card.front || card.back || '',
        toBrowserCardType(card.type),
    );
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
