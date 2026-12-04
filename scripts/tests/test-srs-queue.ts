#!/usr/bin/env node
/**
 * Due queue rules — imports the real queue module (no mirror copy).
 *
 * Covers daily caps, new/review split, day-start boundary, and the rule that
 * page/block practice does not consume the due allowance.
 *
 * 运行: node --experimental-strip-types scripts/tests/test-srs-queue.ts
 */
import {
    buildDueQueue,
    countReviewedToday,
    isCardDue,
} from '../../src/func/srs/review/queue.ts';
import type {
    ReviewLogEntry,
    SRSCard,
    SRSSettings,
} from '../../src/types/srs.ts';

let pass = 0;
let fail = 0;

function eq(name: string, actual: unknown, expected: unknown) {
    if (actual === expected) {
        pass++;
        console.log(`  \x1b[32m✓\x1b[0m ${name}`);
    } else {
        fail++;
        console.log(
            `  \x1b[31m✗\x1b[0m ${name}\n      expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
        );
    }
}

const SETTINGS: SRSSettings = {
    newPerDay: 5,
    reviewsPerDay: 10,
    dayStartHour: 4,
};

let counter = 0;
function card(overrides: Partial<SRSCard> = {}): SRSCard {
    const now = Date.now();
    const id = overrides.id ?? `card-${++counter}`;
    return {
        id,
        cardId: `riff-${id}`,
        blockId: `block-${id}`,
        type: 'qa',
        deckId: 'deck',
        markdown: 'front',
        lastReview: 0,
        nextReview: now,
        reps: 0,
        lapses: 0,
        state: 'new',
        ...overrides,
    };
}

function dueReview(id: string, nextReview: number): SRSCard {
    return card({
        id,
        state: 'review',
        nextReview,
        lastReview: nextReview - 86400_000,
        reps: 3,
    });
}

console.log('\n\x1b[1m到期判定\x1b[0m');
eq('新卡始终到期', isCardDue(card({ state: 'new' }), 4), true);
eq('过去时间到期', isCardDue(dueReview('past', Date.now() - 1000), 4), true);
eq(
    '未来时间不到期',
    isCardDue(dueReview('future', Date.now() + 3600_000), 4),
    false,
);
// lastReview 被钳到 0 的 learning 卡（解不出原生时间戳时的兜底）必须仍算到期。
// 「0」表示从未复习，不能读成「很久以前复习过」而跳过。
eq(
    'lastReview 为 0 的 learning 卡仍到期',
    isCardDue(
        card({ state: 'learning', nextReview: Date.now() - 1000, lastReview: 0, reps: 1 }),
        4,
    ),
    true,
);

console.log('\n\x1b[1m每日上限\x1b[0m');
const reviews = Array.from({ length: 30 }, (_, index) =>
    dueReview(`review-${index}`, Date.now() - (index + 1) * 1000),
);
const newCards = Array.from({ length: 20 }, (_, index) =>
    card({ id: `new-${index}`, state: 'new' }),
);
eq('review 卡上限 10', buildDueQueue(reviews, SETTINGS).length, 10);
eq(
    '已复习 7 张后只剩 3 张',
    buildDueQueue(reviews, SETTINGS, { review: 7, new: 0 }).length,
    3,
);
eq(
    '新卡上限 5',
    buildDueQueue(newCards, SETTINGS, { review: 0, new: 0 }).length,
    5,
);
eq(
    '新卡额度用尽',
    buildDueQueue(newCards, SETTINGS, { review: 0, new: 5 }).length,
    0,
);
const mixed = buildDueQueue([...reviews, ...newCards], SETTINGS, {
    review: 8,
    new: 3,
});
eq('混合队列 review2 + new2', mixed.length, 4);
eq('review 排在新卡前', mixed[0].startsWith('review-'), true);

console.log('\n\x1b[1m跨会话计数\x1b[0m');
const now = new Date(2026, 0, 10, 10, 0, 0).getTime();
const at = (hour: number) => new Date(2026, 0, 10, hour, 0, 0).getTime();
const entries: ReviewLogEntry[] = [
    { cardId: 'a', rating: 3, state: 'new', reps: 1, lapses: 0, timestamp: at(5), scope: 'due' },
    { cardId: 'b', rating: 3, state: 'review', reps: 2, lapses: 0, timestamp: at(6), scope: 'due' },
    { cardId: 'c', rating: 3, state: 'review', reps: 3, lapses: 0, timestamp: at(7), scope: 'document' },
    { cardId: 'd', rating: 3, state: 'review', reps: 3, lapses: 0, timestamp: at(2), scope: 'due' },
];
const today = countReviewedToday(entries, 4, now);
eq('新卡今日 1 张', today.new, 1);
eq('复习卡今日只算 due 的 1 张（页面练习不计）', today.review, 1);

const legacy: ReviewLogEntry[] = [
    { cardId: 'e', rating: 3, state: 'review', reps: 1, lapses: 0, timestamp: at(6), scope: 'due' },
];
// 旧日志没有 scope：类型上不可能，但运行时兼容路径应把它算作 due。
delete (legacy[0] as Partial<ReviewLogEntry>).scope;
eq('旧日志缺 scope 仍计入', countReviewedToday(legacy, 4, now).review, 1);

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
