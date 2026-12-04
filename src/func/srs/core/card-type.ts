/**
 * Card type inference — the single source of truth for a native riffcard's type.
 *
 * Cards carry no type attribute. The only attribute a card needs is
 * `custom-riff-decks` (deck membership, read by the SiYuan kernel). The type is
 * a pure function of the card's own markdown, following the templates written
 * by the `siyuan-flashcard` skill:
 *
 *   【单选题】  → single-choice
 *   【多选题】  → multi-choice
 *   ==hole==    → cloze
 *   otherwise   → qa
 *
 * Order matters: a choice card may legitimately highlight a word inside an
 * option, so the choice markers are checked before the cloze marker.
 *
 * The input must be kramdown/markdown, not `blocks.content`: SiYuan strips the
 * `==` marks from `content`, which would silently turn every cloze card into a
 * QA card. Callers pass `block.markdown` first for exactly this reason.
 *
 * This module has no imports so it can be exercised directly by the Node test
 * runner (scripts/tests/test-card-type-inference.ts).
 */

import type { CardLevel, CardType } from '@/types/srs';

export type InferredCardType = CardType;

export function inferCardType(markdown: string): InferredCardType {
    if (/【单选题】/.test(markdown)) return 'single-choice';
    if (/【多选题】/.test(markdown)) return 'multi-choice';
    if (/==.+?==/.test(markdown)) return 'cloze';
    return 'qa';
}

/**
 * Read the L1–L4 prefix from the card's first meaningful line.
 * The skill mandates full-width parentheses; half-width is accepted as a
 * tolerant fallback so legacy cards still display their level.
 */
export function inferCardLevel(markdown: string): CardLevel | null {
    const match = markdown.match(/^\s*L([1-4])\s*[（(]/m);
    if (!match) return null;
    return Number(match[1]) as CardLevel;
}
