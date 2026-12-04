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
 * The card type is decided once, in `card-type.ts`, and handed in here — the
 * same card must not be classified twice by two different rules.
 *
 * It is deliberately free of `@/api` imports so the Node test runner can import
 * it directly. Slice/type imports are type-only and erased by type stripping.
 */

import type { CardType } from '@/types/srs';

export interface ChoiceOption {
    label: string;
    text: string;
    correct: boolean;
}

export interface ParsedFlashcard {
    /** Cloze: text with ==holes== ; QA/Choice: question prompt */
    question: string;
    /** Cloze: hole answers ; QA: answer text ; Choice: answer line */
    answer: string;
    /** Choice: parsed options (empty for non-choice types) */
    options: ChoiceOption[];
    /** Choice: explanation text after the answer line */
    explanation: string;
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

/** Parse a card's markdown with the type already inferred by `card-type.ts`. */
export function parseFlashcard(markdown: string, cardType: CardType): ParsedFlashcard {
    switch (cardType) {
        case 'cloze':
            return parseCloze(markdown);
        case 'single-choice':
            return parseChoice(markdown);
        case 'multi-choice':
            return parseChoice(markdown);
        case 'qa':
        default:
            return parseQA(markdown);
    }
}

function parseCloze(markdown: string): ParsedFlashcard {
    const cleaned = stripKramdownArtifacts(markdown);
    const holes: string[] = [];
    const clozeRe = /==([^=\n]+?)==/g;
    let match: RegExpExecArray | null;
    while ((match = clozeRe.exec(cleaned)) !== null) {
        holes.push(match[1].trim());
    }
    return {
        question: cleaned,
        answer: holes.join(' / '),
        options: [],
        explanation: '',
    };
}

function parseQA(markdown: string): ParsedFlashcard {
    const cleaned = stripKramdownArtifacts(markdown);
    const blocks = splitQaBlocks(cleaned);
    const question = blocks[0] || cleaned;
    const answer = blocks.slice(1).join('\n\n').trim();
    return {
        question,
        answer,
        options: [],
        explanation: '',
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

/**
 * L4 的背面按 skill 要求是「已勾选标出正确项**并逐项说明理由**」，所以 `[x]`
 * 行的文本通常比正面那条长（多一段 `—— 理由`）。只按文本相等去重会把每条
 * 已勾选行都当成新选项，选项数翻倍、正确答案落到新加的字母上。这里改成
 * 「已勾选行以某一项开头即为同一项」。
 */
function findOptionForCheckedLine(
    options: ChoiceOption[],
    text: string,
): ChoiceOption | undefined {
    const normalized = normalizeOptionText(text);
    if (!normalized) return undefined;
    return options.find((option) => {
        const candidate = normalizeOptionText(option.text);
        if (!candidate) return false;
        return (
            candidate === normalized ||
            (normalized.length > candidate.length && normalized.startsWith(candidate))
        );
    });
}

/**
 * 读「答案：…」里的选项字母。两种写法都要认：L3 模板只写一个字母（`A。`），
 * 多选题可能连着写（`AC。`）。旧实现用 `[A-D](?![A-Za-z])`，「AC」里的 C 前面
 * 是字母，会被跳过，于是多选题只标中最后一项。
 *
 * 按分隔符切词再整词校验，避免把英文答案里的某个字母（`Direct` 的 D）当成选项。
 */
function readAnswerLabels(answerText: string): string[] {
    const labels: string[] = [];
    for (const token of answerText.split(/[\s、,，。.;；:：和与及/]+/)) {
        const letters = token.replace(/^[^A-D]+|[^A-D]+$/g, '');
        if (!/^[A-D]+$/.test(letters)) continue;
        for (const letter of letters) labels.push(letter);
    }
    return labels;
}

function parseChoice(markdown: string): ParsedFlashcard {
    const clean = stripKramdownArtifacts(markdown);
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
                ? findOptionForCheckedLine(options, text)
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
        const labels = readAnswerLabels(answerText);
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
        question,
        answer,
        options,
        explanation,
    };
}
