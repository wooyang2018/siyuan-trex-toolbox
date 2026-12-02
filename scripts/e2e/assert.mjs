/**
 * 断言与计数。
 *
 * 和 `scripts/tests/fake-dom.ts` 里的同名函数刻意不同：那一套服务于单测，
 * 这一套服务于 e2e —— 多一个 `detail` 参数，失败时把现场（实际 DOM 状态、
 * 探测结果）一并打出来，因为重跑一次端到端要十几秒，不能让失败只说「不对」。
 */

let checks = 0;
let failures = 0;

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * 严格相等比较（走 JSON，便于对比对象/数组）。
 *
 * @param detail 失败时附加的现场说明；成功时不打印
 */
export function check(label, actual, expected, detail) {
    checks++;
    if (JSON.stringify(actual) === JSON.stringify(expected)) {
        console.log(`  \x1b[32m✓\x1b[0m ${label}`);
        return true;
    }
    failures++;
    console.log(`  \x1b[31m✗ ${label}\x1b[0m`);
    console.log(`      期望: ${JSON.stringify(expected)}`);
    console.log(`      实际: ${JSON.stringify(actual)}`);
    if (detail !== undefined) console.log(`      现场: ${detail}`);
    return false;
}

/** 布尔断言；`detail` 在成功时也打印（用它交代「实测到了什么」） */
export function assert(condition, label, detail) {
    checks++;
    if (condition) {
        console.log(`  \x1b[32m✓\x1b[0m ${label}`);
        return true;
    }
    failures++;
    console.log(`  \x1b[31m✗ ${label}\x1b[0m`);
    if (detail !== undefined) console.log(`      ${detail}`);
    return false;
}

export function stats() {
    return { checks, failures };
}

/** 手动记一笔失败（用于「收尾检查」这类不走 check/assert 的断言） */
export function recordFailure() {
    checks++;
    failures++;
}

/** 手动记一笔通过 */
export function recordPass(label) {
    checks++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
}

export function summary(name) {
    console.log(`\n\x1b[1m${name}: ${checks - failures}/${checks} 通过\x1b[0m`);
    return failures;
}
