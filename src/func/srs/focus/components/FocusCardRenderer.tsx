import { createEffect, createSignal, For, on, Show } from 'solid-js';
import type { CardRenderData } from '../../review/types';
import type { CardType } from '@/types/srs';
import { formatClozeQuestion, formatDisplayText } from '../../shared/card-display';

const CARD_TYPE_LABELS: Record<CardType, string> = {
    cloze: '填空',
    qa: '问答',
    'single-choice': '单选',
    'multi-choice': '多选',
};

/**
 * 档位修饰符挂在按钮上（`.srs-focus-rating-btn--again`），不是挂在容器的
 * `.srs-focus-rating` 上 —— SCSS 里 `&--again` 是在 `.srs-focus-rating-btn`
 * 里展开的。写成 `srs-focus-rating--again` 不会报错，只会让四档按钮同时
 * 失去配色。
 */
const RATINGS = [
    { value: 1, key: '1', label: '不会', class: 'srs-focus-rating-btn--again' },
    { value: 2, key: '2', label: '困难', class: 'srs-focus-rating-btn--hard' },
    { value: 3, key: '3', label: '一般', class: 'srs-focus-rating-btn--good' },
    { value: 4, key: '4', label: '简单', class: 'srs-focus-rating-btn--easy' },
];

/**
 * FocusCardRenderer — 按题型渲染 L1–L4 卡片。
 *
 * - cloze: 遮住 ==挖空==，翻面后显示答案词
 * - qa: 正面问题，背面答案
 * - single-choice: 点击选项即判分
 * - multi-choice: 多选后提交再判分
 */
export function FocusCardRenderer(props: {
    data: CardRenderData;
    phase: () => string;
    onReveal: (wasCorrect?: boolean) => void;
    onRate: (rating: number, wasCorrect?: boolean) => void;
    animationClass: string;
}) {
    const [selectedOptions, setSelectedOptions] = createSignal<Set<string>>(new Set());

    /**
     * 外层 `<Show>` 不是 keyed，同一场复习里换卡时这个组件实例是被复用的。
     * 不在换卡时清空，上一张的选择会带进下一张：多选卡一露头就已经有选中项，
     * `checkCorrect` 按上一张的标号判分；单选卡也会在点之前就显示已选。
     */
    createEffect(
        on(
            () => props.data.card.id,
            () => setSelectedOptions(new Set<string>()),
        ),
    );

    const display = () => props.data.display;
    const type = () => props.data.card.type;
    const phase = () => props.phase();

    const question = () => {
        const raw = display().question || props.data.card.front;
        return type() === 'cloze' ? formatClozeQuestion(raw) : formatDisplayText(raw);
    };

    const answer = () => {
        if (display().answer) return formatDisplayText(display().answer);
        if (props.data.card.back && props.data.card.back !== props.data.card.front)
            return formatDisplayText(props.data.card.back);
        return '';
    };

    const isChoice = () => type() === 'single-choice' || type() === 'multi-choice';

    const checkCorrect = (selected: Set<string>): boolean => {
        const correct = new Set(
            display()
                .options.filter((option) => option.correct)
                .map((option) => option.label),
        );
        return selected.size === correct.size && [...selected].every((label) => correct.has(label));
    };

    const toggleOption = (label: string) => {
        if (phase() === 'answer' || phase() === 'rating') return;
        if (type() === 'single-choice') {
            const next = new Set([label]);
            setSelectedOptions(next);
            props.onReveal(checkCorrect(next));
            return;
        }
        const next = new Set(selectedOptions());
        if (next.has(label)) next.delete(label);
        else next.add(label);
        setSelectedOptions(next);
    };

    const submitMultiChoice = () => {
        if (selectedOptions().size === 0) return;
        props.onReveal(checkCorrect(selectedOptions()));
    };

    return (
        <div class={`srs-focus-card-content ${props.animationClass}`}>
            <div class="srs-focus-card-meta">
                <Show when={props.data.card.level}>
                    <span class="srs-card-level-badge">L{props.data.card.level}</span>
                </Show>
                <span class={`srs-card-type-badge srs-card-type-badge--${type()}`}>
                    {CARD_TYPE_LABELS[type()] ?? type()}
                </span>
            </div>

            <Show when={phase() !== 'done'}>
                <div class="srs-focus-card-front">{question()}</div>
            </Show>

            <Show when={isChoice()}>
                <div class="srs-focus-options">
                    <For each={display().options}>
                        {(option) => {
                            const isSelected = () => selectedOptions().has(option.label);
                            const reveal = () => phase() === 'answer' || phase() === 'rating';
                            const isCorrect = () => reveal() && option.correct;
                            const isWrong = () => reveal() && isSelected() && !option.correct;
                            const isMissed = () => reveal() && !isSelected() && option.correct;
                            return (
                                <div
                                    class="srs-focus-option"
                                    classList={{
                                        'srs-focus-option--selected': isSelected(),
                                        'srs-focus-option--correct': isCorrect(),
                                        'srs-focus-option--wrong': isWrong(),
                                        'srs-focus-option--missed': isMissed(),
                                        'srs-focus-option--disabled': reveal(),
                                    }}
                                    onClick={() => toggleOption(option.label)}
                                >
                                    <span class="srs-focus-option-label">{option.label}</span>
                                    <span class="srs-focus-option-text">
                                        {formatDisplayText(option.text)}
                                    </span>
                                    <Show when={isCorrect()}>
                                        <span class="srs-focus-option-mark srs-focus-option-mark--correct">
                                            ✓
                                        </span>
                                    </Show>
                                    <Show when={isWrong()}>
                                        <span class="srs-focus-option-mark srs-focus-option-mark--wrong">
                                            ✗
                                        </span>
                                    </Show>
                                </div>
                            );
                        }}
                    </For>
                </div>
                <Show when={type() === 'multi-choice' && phase() === 'question'}>
                    <button
                        class="srs-focus-phase-btn srs-focus-phase-btn--outline"
                        onClick={submitMultiChoice}
                    >
                        提交答案
                    </button>
                </Show>
            </Show>

            <Show when={phase() === 'answer' || phase() === 'rating'}>
                <div class="srs-focus-card-back">
                    <div class="srs-focus-card-back__label">答案</div>
                    <div class="srs-focus-card-back__content">
                        {answer() || '此卡片没有单独的背面内容'}
                    </div>
                    <Show when={display().explanation}>
                        <div class="srs-focus-card-back__label srs-focus-card-back__label--sub">
                            解析
                        </div>
                        <div class="srs-focus-card-back__content">
                            {formatDisplayText(display().explanation)}
                        </div>
                    </Show>
                </div>
            </Show>

            <Show when={phase() === 'question' && !isChoice()}>
                <div class="srs-focus-card-controls">
                    <button class="srs-focus-phase-btn" onClick={() => props.onReveal()}>
                        显示答案 <kbd>Enter</kbd>
                    </button>
                </div>
            </Show>

            <Show when={phase() === 'answer'}>
                <div class="srs-focus-rating">
                    <For each={RATINGS}>
                        {(rating) => (
                            <button
                                class={`srs-focus-rating-btn ${rating.class}`}
                                onClick={() => props.onRate(rating.value)}
                            >
                                <span class="srs-rating-key">{rating.key}</span>
                                {rating.label}
                            </button>
                        )}
                    </For>
                </div>
            </Show>
        </div>
    );
}
