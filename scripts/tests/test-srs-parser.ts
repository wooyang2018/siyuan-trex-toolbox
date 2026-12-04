#!/usr/bin/env node
/**
 * L1–L4 parser — imports the real parser (no mirror copy).
 *
 * The `siyuan-flashcard` skill writes four templates; the review panel must
 * parse all four correctly, including the nested L3/L4 superblocks.
 *
 * 运行: node --experimental-strip-types scripts/tests/test-srs-parser.ts
 */
import {
    parseFlashcard,
    stripKramdownArtifacts,
} from '../../src/func/srs/core/parse.ts';
import {
    inferCardLevel,
    inferCardType,
} from '../../src/func/srs/core/card-type.ts';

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

function trueish(name: string, value: unknown) {
    eq(name, Boolean(value), true);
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
- C. 需要浮点时间戳
- D. 只支持定长值
}}}

答案：A。

解析：标准 LRU 每次读命中都要修改链表，且扫描流量会冲刷热点。
}}}`;

const L4 = `{{{row
{{{row
L4（实战避坑）【多选题】容器里配置 Go 的 GOMEMLIMIT，哪些做法合理？

- [ ] 设为 cgroup 上限的 80%–90%
- [ ] 设为 cgroup 上限的 100%
- [ ] 内存充足但 GC 吃满 CPU 时调大 GOGC
- [ ] 设置后分配会直接返回 error
}}}

答案：第 1、3 项正确。

- [x] 设为 cgroup 上限的 80%–90%
- [x] 内存充足但 GC 吃满 CPU 时调大 GOGC

解析：GOMEMLIMIT 是软上限，不会让分配直接返回 error。
}}}`;

console.log('\n\x1b[1m四类模板\x1b[0m');
eq('L1 类型', inferCardType(L1), 'cloze');
eq('L2 类型', inferCardType(L2), 'qa');
eq('L3 类型', inferCardType(L3), 'single-choice');
eq('L4 类型', inferCardType(L4), 'multi-choice');

console.log('\n\x1b[1m层级前缀\x1b[0m');
eq('L1 层级', inferCardLevel(L1), 1);
eq('L2 层级', inferCardLevel(L2), 2);
eq('L3 层级', inferCardLevel(L3), 3);
eq('L4 层级', inferCardLevel(L4), 4);
eq('半角括号兼容', inferCardLevel('L2(原理) 问题'), 2);
eq('无层级', inferCardLevel('普通问题'), null);

console.log('\n\x1b[1mL1 填空\x1b[0m');
const l1 = parseFlashcard(L1, 'cloze');
eq('L1 question 保留挖空标记', l1.question.includes('==并发三色标记清除=='), true);
eq('L1 answer 收集两个洞', l1.answer, '并发三色标记清除 / 混合写屏障');

console.log('\n\x1b[1mL2 问答\x1b[0m');
const l2 = parseFlashcard(L2, 'qa');
trueish('L2 question 是问题', l2.question.includes('为什么 Raft'));
trueish('L2 answer 是答案', l2.answer.includes('更高任期'));

console.log('\n\x1b[1mL3 单选\x1b[0m');
const l3 = parseFlashcard(L3, 'single-choice');
eq('L3 选项数', l3.options.length, 4);
eq('L3 正确项', l3.options.filter((option) => option.correct).map((option) => option.label).join(''), 'A');
trueish('L3 question 含题干', l3.question.includes('标准 LRU'));
trueish('L3 解析', l3.explanation.includes('链表'));

console.log('\n\x1b[1mL4 多选\x1b[0m');
const l4 = parseFlashcard(L4, 'multi-choice');
eq('L4 选项数', l4.options.length, 4);
eq(
    'L4 正确项',
    l4.options.filter((option) => option.correct).map((option) => option.label).join(''),
    'AC',
);
trueish('L4 解析', l4.explanation.includes('软上限'));

console.log('\n\x1b[1m上游允许的背面写法\x1b[0m');
// card-design.md 要求 L4 背面「用已勾选 - [x] 标出正确项**并逐项说明理由**」，
// 所以 [x] 行的文本可以比正面多一段理由。去重不能只靠文本相等。
const l4WithReasons = `{{{row
{{{row
L4（实战避坑）【多选题】下列哪些做法合理？

- [ ] 设为 cgroup 上限的 80%–90%
- [ ] 设为 100%
- [ ] 内存充足但 CPU 被 GC 吃满时调大 GOGC
}}}

答案：第 1、3 项正确。

- [x] 设为 cgroup 上限的 80%–90% —— 预留堆外内存与突发缓冲
- [x] 内存充足但 CPU 被 GC 吃满时调大 GOGC —— 避免 GC 抖动

解析：软上限。
}}}`;
const l4r = parseFlashcard(l4WithReasons, 'multi-choice');
eq('带理由的 [x] 不新增选项', l4r.options.length, 3);
eq(
    '带理由的 [x] 仍标对正确项',
    l4r.options.filter((option) => option.correct).map((option) => option.label).join(''),
    'AC',
);

// L3 模板的答案行写的是「答案：A。」；多选题若照写连写字母，不能把 AC 当成一个 token。
const l4LetterAnswer = `{{{row
{{{row
L4（实战避坑）【多选题】下列哪些做法合理？

- [ ] 设为 cgroup 上限的 80%–90%
- [ ] 设为 100%
- [ ] 调大 GOGC
}}}

答案：AC。

解析：软上限。
}}}`;
eq(
    '答案写连写字母 AC',
    parseFlashcard(l4LetterAnswer, 'multi-choice')
        .options.filter((option) => option.correct)
        .map((option) => option.label)
        .join(''),
    'AC',
);

console.log('\n\x1b[1m边界\x1b[0m');
const plain = parseFlashcard('普通段落', 'qa');
eq('QA 单段没有背面', plain.answer, '');
eq('去除 IAL', stripKramdownArtifacts('文本 {: id="x"} 继续'), '文本  继续');
eq('去除超级块包裹', stripKramdownArtifacts('{{{row\n问题\n\n答案\n}}}'), '问题\n\n答案');

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
