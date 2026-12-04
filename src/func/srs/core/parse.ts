/**
 * Parse a card's kramdown/markdown into structured review data.
 *
 * The `siyuan-flashcard` skill writes four templates; this parser is the
 * consumer side of that contract:
 *   L1  ==挖空==             → cloze
 *   L2  {{{row 问答 }}}      → qa
 *   L3  【单选题】双层超级块  → single-choice
 *   L4  【多选题】双层超级块  → multi-choice
 *
 * It is deliberately free of `@/api` imports so the Node test runner can import
 * it directly. Slice/type imports are type-only and erased by type stripping.
 */

import type { CardLevel, CardType } from '@/types/srs';
import { inferCardLevel } from './card-type.ts';

export interface ChoiceOption {
    label: string;
    text: string;
    correct: boolean;
}

export interface ParsedFlashcard {
    type: CardType;
    level?: CardLevel;
    /** Cloze: text with ==holes== ; QA/Choice: question prompt */
    question: string;
    /** Cloze: hole answers ; QA: answer text ; Choice: answer line */
    answer: string;
    /** Choice: parsed options (empty for non-choice types) */
    options: ChoiceOption[];
    /** Choice: explanation text after the answer line */
    explanation: string;
    /** Original raw markdown/kramdown */
    raw: string;
}

/**
 * Strip SiYuan IAL markers and superblock wrappers from kramdown.
 * Removes `{: id="..." ...}` and `{{{row` / `}}}` while preserving the inner
 * text and blank lines that separate superblock children.
 */
export function stripKramdownArtifacts(text: string): string {
    return text
        .replace(/\{\{\{row\s*/g, '')
        .replace(/\}\}\}/g, '')
        .replace(/\{:[^}]*\}/g, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Parse a card's markdown with its inferred type. */
export function parseFlashcard(markdown: string, cardType: CardType): ParsedFlashcard {
    const raw = markdown;
    let parsed: Omit<ParsedFlashcard, 'level'>;
    switch (cardType) {
        case 'cloze':
            parsed = parseCloze(raw);
            break;
        case 'single-choice':
            parsed = parseChoice(raw, false);
            break;
        case 'multi-choice':
            parsed = parseChoice(raw, true);
            break;
        case 'qa':
        default:
            parsed = parseQA(raw);
            break;
    }
    return { ...parsed, level: inferCardLevel(raw) ?? undefined };
}

function parseCloze(raw: string): Omit<ParsedFlashcard, 'level'> {
    const cleaned = stripKramdownArtifacts(raw);
    const holes: string[] = [];
    const clozeRe = /==([^=\n]+?)==/g;
    let match: RegExpExecArray | null;
    while ((match = clozeRe.exec(cleaned)) !== null) {
        holes.push(match[1].trim());
    }
    return {
        type: 'cloze',
        question: cleaned,
        answer: holes.join(' / '),
        options: [],
        explanation: '',
        raw,
    };
}

function parseQA(raw: string): Omit<ParsedFlashcard, 'level'> {
    const cleaned = stripKramdownArtifacts(raw);
    const blocks = splitQaBlocks(cleaned);
    const question = blocks[0] || cleaned;
    const answer = blocks.slice(1).join('\n\n').trim();
    return {
        type: 'qa',
        question,
        answer,
        options: [],
        explanation: '',
        raw,
    };
}

function splitQaBlocks(cleaned: string): string[] {
    const blocks = cleaned
        .split(/\n\s*\n/)
        .map((block) => block.trim())
        .filter((block) => block.length > 0);
    if (blocks.length > 1) return blocks;

    const text = blocks[0] || cleaned;
    const explicit = text.match(
        /^(?:问题|题目|Q|问)[：:]\s*(.+?)(?:\s+(?:答案|回答|A|答)[：:]\s*)(.+)$/s,
    );
    if (explicit) return [explicit[1].trim(), explicit[2].trim()];

    const firstQuestionMark = text.search(/[？?]/);
    if (firstQuestionMark > 0 && firstQuestionMark < text.length - 1) {
        return [
            text.slice(0, firstQuestionMark + 1).trim(),
            text.slice(firstQuestionMark + 1).trim(),
        ];
    }
    return [text];
}

function normalizeOptionText(text: string): string {
    return text
        .replace(/[`*_~]/g, '')
        .replace(/==/g, '')
        .replace(/\s+/g, '')
        .replace(/[。．.]$/, '')
        .trim();
}

function parseChoice(raw: string, multi: boolean): Omit<ParsedFlashcard, 'level'> {
    const clean = stripKramdownArtifacts(raw);
    const lines = clean
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

    const questionParts: string[] = [];
    const options: ChoiceOption[] = [];
    let answerText = '';
    let explanation = '';
    let inAnswer = false;
    let inExplanation = false;
    let optionIndex = 0;

    for (const line of lines) {
        const labeled = line.match(/^[-*]\s*([A-D])[.、)]\s*(.*)$/);
        const checkbox = line.match(/^[-*]\s*\[([ xX])\]\s*(.*)$/);

        if (labeled) {
            options.push({ label: labeled[1], text: labeled[2].trim(), correct: false });
            inAnswer = false;
            inExplanation = false;
            continue;
        }

        if (checkbox) {
            const checked = checkbox[1] === 'x' || checkbox[1] === 'X';
            const text = checkbox[2].trim();
            const existing = inAnswer
                ? options.find(
                      (option) => normalizeOptionText(option.text) === normalizeOptionText(text),
                  )
                : undefined;
            if (existing) {
                existing.correct = checked;
            } else {
                options.push({
                    label: String.fromCharCode(65 + optionIndex),
                    text,
                    correct: checked,
                });
                optionIndex++;
            }
            inExplanation = false;
            continue;
        }

        const answerLine = line.match(/^答案\s*[：:]\s*(.*)$/);
        if (answerLine) {
            answerText = answerLine[1].trim();
            inAnswer = true;
            inExplanation = false;
            continue;
        }

        const explanationLine = line.match(/^解析\s*[：:]\s*(.*)$/);
        if (explanationLine) {
            explanation = explanationLine[1].trim();
            inExplanation = true;
            continue;
        }

        if (inExplanation) {
            explanation = explanation ? `${explanation}\n${line}` : line;
            continue;
        }
        if (inAnswer) continue;
        questionParts.push(line);
    }

    // Prefer explicit answer letters/numbers when the answer lines didn't mark
    // any option (older cards may only carry 「答案：B、C」).
    if (options.length > 0 && !options.some((option) => option.correct) && answerText) {
        const labels: string[] = answerText.match(/[A-D](?![A-Za-z])/g) ?? [];
        if (labels.length > 0) {
            for (const option of options) {
                option.correct = labels.includes(option.label);
            }
        } else {
            const numberMatches = answerText.match(/(\d+)\s*(?:、|,|，|和|项)/g) ?? [];
            const numbers = numberMatches
                .map((part) => Number((part.match(/\d+/) ?? [''])[0]))
                .filter((number) => Number.isFinite(number) && number > 0);
            for (const number of numbers) {
                const option = options[number - 1];
                if (option) option.correct = true;
            }
        }
    }

    const question = questionParts.join('\n').trim() || clean;
    const answer =
        answerText ||
        options
            .filter((option) => option.correct)
            .map((option) => option.label)
            .join('、');

    return {
        type: multi ? 'multi-choice' : 'single-choice',
        question,
        answer,
        options,
        explanation,
        raw,
    };
}
