#!/usr/bin/env node
/**
 * Card type inference — cards carry only `custom-riff-decks`; type comes from content.
 *
 * Covers the four templates the `siyuan-flashcard` skill writes, plus the two
 * ordering/sourcing traps that would silently mis-type a card:
 *   - a choice card that highlights a word inside an option must stay a choice card;
 *   - `blocks.content` (== marks stripped) would demote a cloze card to qa,
 *     so the inference must be fed markdown.
 *
 * Imports the real module (no mirror copy), so a change to card-type.ts is
 * what gets tested.
 *
 * 运行: node --experimental-strip-types scripts/tests/test-card-type-inference.ts
 */
import { inferCardType } from '../../src/func/srs/core/card-type.ts';

let pass = 0;
let fail = 0;

function eq(name: string, actual: unknown, expected: unknown) {
    if (actual === expected) {
        pass++;
        console.log(`  \x1b[32m✓\x1b[0m ${name}`);
    } else {
        fail++;
        console.log(`  \x1b[31m✗\x1b[0m ${name}\n      expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

const L1 = 'L1（定义）Go GC 采用 ==并发三色标记清除== 算法，在 1.8 版本通过引入 ==混合写屏障== 消除了栈重扫描。';

const L2 = `{{{row
L2（原理）为什么 Raft 的 Leader 不能直接提交前任任期遗留的日志条目？

因为拥有更高任期日志的节点仍可能当选并覆盖它；Leader 只能通过提交当前任期的条目间接提交旧条目。
}}}`;

const L3 = `{{{row
{{{row
L3（设计权衡）【单选题】读多写少但偶发全表扫描时，标准 LRU 的核心缺陷是什么？

- A. 读命中要移动链表节点，且仍会被单次大扫描冲刷热点
- B. 无法淘汰冷数据
}}}

答案：A。
}}}`;

const L4 = `{{{row
{{{row
L4（实战避坑）【多选题】容器里配置 Go 的 GOMEMLIMIT，哪些做法合理？

- [ ] 设为 cgroup 上限的 80%–90%
- [ ] 设为 cgroup 上限的 100%
}}}

答案：第 1 项正确。

- [x] 设为 cgroup 上限的 80%–90%
}}}`;

console.log('\n\x1b[1m四类模板\x1b[0m');
eq('L1 挖空 → cloze', inferCardType(L1), 'cloze');
eq('L2 问答 → qa', inferCardType(L2), 'qa');
eq('L3 【单选题】 → single-choice', inferCardType(L3), 'single-choice');
eq('L4 【多选题】 → multi-choice', inferCardType(L4), 'multi-choice');

console.log('\n\x1b[1m判断顺序：选择题标记优先于高亮\x1b[0m');
const choiceWithHighlight = L3.replace('读命中要移动链表节点', '读命中要移动 ==链表节点==');
eq('选项里含 ==高亮== 的单选仍是 single-choice', inferCardType(choiceWithHighlight), 'single-choice');
const multiWithHighlight = L4.replace('80%–90%', '==80%–90%==');
eq('选项里含 ==高亮== 的多选仍是 multi-choice', inferCardType(multiWithHighlight), 'multi-choice');

console.log('\n\x1b[1m输入来源：必须是 markdown\x1b[0m');
// blocks.content 会去掉 == 标记；把它当输入会把填空卡降成问答卡。
const contentOfL1 = L1.replace(/==/g, '');
eq('去掉 == 的 content 会被判成 qa（所以调用方必须传 markdown）', inferCardType(contentOfL1), 'qa');

console.log('\n\x1b[1m边界\x1b[0m');
eq('空字符串 → qa', inferCardType(''), 'qa');
eq('单个 == 不成对 → qa', inferCardType('a == b 的比较'), 'qa');
eq('缺【单选题】标记的选择题退化为 qa（可检测的降级）', inferCardType(L3.replace('【单选题】', '')), 'qa');

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
