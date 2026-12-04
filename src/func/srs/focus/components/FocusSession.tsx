import { createSignal, createMemo, Show, onMount, onCleanup } from 'solid-js';
import { showMessage } from 'siyuan';
import { FocusProgress } from './FocusProgress';
import { FocusCardRenderer } from './FocusCardRenderer';
import { FocusSummary } from './FocusSummary';
import {
    startSession,
    getCurrentCardData,
    revealCard,
    rateCard,
    skipCard,
    getReviewStats,
    getLastSummary,
    discardSession,
} from '../../review/session';
import type { CardRenderData, ReviewSummaryData } from '../../review/types';
import type { Rating, ReviewScope } from '@/types/srs';

type FocusPhase = 'question' | 'answer' | 'rating' | 'done';

/**
 * FocusSession — 沉浸式 L1–L4 复习会话。
 *
 * 阶段流转：question → answer → rating → 下一张(question) → done。
 * 作用域（文档/块/到期）在构造时固定，会话只复习该范围的卡片。
 */
export function FocusSession(props: { scope: ReviewScope; onClose: () => void }) {
    const [phase, setPhase] = createSignal<FocusPhase>('question');
    const [cardData, setCardData] = createSignal<CardRenderData | null>(null);
    const [summary, setSummary] = createSignal<ReviewSummaryData | null>(null);
    const [emptyMessage, setEmptyMessage] = createSignal<string | null>(null);
    const [loading, setLoading] = createSignal(true);
    const [tick, setTick] = createSignal(0);
    const [animationClass, setAnimationClass] = createSignal('srs-slide-in-right');
    const [lastWasCorrect, setLastWasCorrect] = createSignal<boolean | undefined>(undefined);

    const stats = createMemo(() => {
        if (phase() === 'done') return null;
        tick();
        return getReviewStats();
    });

    const prepare = async () => {
        setLoading(true);
        setEmptyMessage(null);
        setSummary(null);
        setCardData(null);
        const result = await startSession(props.scope);
        if (!result.session) {
            setEmptyMessage(result.message ?? '暂无可复习的卡片。');
            setLoading(false);
            setPhase('done');
            return;
        }
        setCardData(getCurrentCardData());
        setPhase('question');
        setLoading(false);
        setAnimationClass('srs-slide-in-right');
    };

    onMount(prepare);

    let timerId: ReturnType<typeof setInterval> | null = null;
    onMount(() => {
        timerId = setInterval(() => setTick((value) => value + 1), 1000);
    });
    onCleanup(() => {
        if (timerId) clearInterval(timerId);
        discardSession();
    });

    const finish = () => {
        setSummary(getLastSummary());
        setCardData(null);
        setPhase('done');
    };

    const goToNextCard = () => {
        setAnimationClass('srs-slide-in-right');
        setLastWasCorrect(undefined);
        setPhase('question');
    };

    const handleReveal = (wasCorrect?: boolean) => {
        setLastWasCorrect(wasCorrect);
        revealCard();
        setCardData(getCurrentCardData());
        setPhase('answer');
    };

    const handleRate = async (rating: number, wasCorrect?: boolean) => {
        setPhase('rating');
        try {
            const next = await rateCard(rating as Rating, wasCorrect ?? lastWasCorrect());
            if (!next) {
                finish();
                return;
            }
            setCardData(next);
            goToNextCard();
        } catch (error) {
            showMessage(`评分未写入思源：${errorMessage(error)}`, 4000);
            setPhase('answer');
        }
    };

    const handleSkip = async () => {
        try {
            const next = await skipCard();
            if (!next) {
                finish();
                return;
            }
            setCardData(next);
            goToNextCard();
        } catch (error) {
            showMessage(`跳过未写入思源：${errorMessage(error)}`, 4000);
        }
    };

    const handleExit = () => {
        props.onClose();
    };

    const isInputFocused = (event: KeyboardEvent): boolean => {
        const target = event.target as HTMLElement | null;
        if (!target) return false;
        const tag = target.tagName;
        return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
    };

    const handleKey = (event: KeyboardEvent) => {
        if (isInputFocused(event)) return;
        if (phase() === 'done') {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                handleExit();
            }
            return;
        }
        if (!cardData()) return;

        switch (event.key) {
            case ' ':
            case 'ArrowRight':
                event.preventDefault();
                if (phase() === 'question') handleReveal();
                else if (phase() === 'answer') void handleSkip();
                break;
            case 'Enter':
                event.preventDefault();
                if (phase() === 'question') handleReveal();
                break;
            case '1':
            case '2':
            case '3':
            case '4':
                if (phase() === 'answer') {
                    event.preventDefault();
                    void handleRate(Number(event.key), lastWasCorrect());
                }
                break;
            case 'Escape':
                event.preventDefault();
                event.stopPropagation();
                handleExit();
                break;
        }
    };

    // Capture phase so Esc is intercepted before SiYuan Dialog's own handler.
    onMount(() => document.addEventListener('keydown', handleKey, true));
    onCleanup(() => document.removeEventListener('keydown', handleKey, true));

    const currentDisplay = () => {
        if (loading()) return null;
        if (phase() === 'done') return null;
        return cardData();
    };

    const progressCurrent = () => {
        const current = stats();
        if (current) {
            return current.currentIndex + (phase() === 'answer' || phase() === 'rating' ? 1 : 0);
        }
        return 0;
    };
    const progressTotal = () => stats()?.total ?? 0;

    return (
        <div class="srs-focus-root">
            <div class="srs-focus-session">
                <div class="srs-focus-topbar">
                    <Show when={phase() !== 'done' && stats()}>
                        <FocusProgress current={progressCurrent()} total={progressTotal()} />
                    </Show>
                    <button
                        class="srs-focus-exit-btn"
                        onClick={handleExit}
                        title="关闭复习"
                    >
                        Esc 退出
                    </button>
                </div>

                <div class="srs-focus-card-area">
                    <Show when={loading()}>
                        <div class="srs-focus-loading">正在读取本范围的闪卡…</div>
                    </Show>

                    <Show when={phase() === 'done'}>
                        <FocusSummary
                            summary={summary()}
                            message={emptyMessage()}
                            onRestart={prepare}
                            onClose={handleExit}
                        />
                    </Show>

                    <Show when={currentDisplay()}>
                        <div class="srs-focus-card">
                            <FocusCardRenderer
                                data={cardData()!}
                                phase={phase}
                                onReveal={handleReveal}
                                onRate={handleRate}
                                animationClass={animationClass()}
                            />
                        </div>
                    </Show>
                </div>

                <Show when={phase() !== 'done' && cardData()}>
                    <div class="srs-focus-actions">
                        <button
                            class="srs-focus-phase-btn srs-focus-phase-btn--outline"
                            onClick={handleSkip}
                        >
                            跳过
                        </button>
                        <Show when={phase() === 'question'}>
                            <span class="srs-focus-hint-text">
                                <kbd>Enter</kbd> 显示答案 · <kbd>Esc</kbd> 退出
                            </span>
                        </Show>
                        <Show when={phase() === 'answer'}>
                            <span class="srs-focus-hint-text">
                                <kbd>1</kbd> 不会 · <kbd>2</kbd> 困难 · <kbd>3</kbd> 一般 ·{' '}
                                <kbd>4</kbd> 简单
                            </span>
                        </Show>
                    </div>
                </Show>
            </div>
        </div>
    );
}

function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
}
