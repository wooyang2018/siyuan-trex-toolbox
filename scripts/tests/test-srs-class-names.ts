#!/usr/bin/env node
/**
 * SRS 样式类名与 TSX 引用的一致性检查。
 *
 * 为什么需要它：类名写错不会报错、不会让任何断言失败，只会让样式安静地不生效。
 * `srs-focus-rating--again`（应该是 `...-btn--again`）就是这样活着过了好几轮：
 * 四档评分按钮完全没有配色，而 tsc、build、单测全是绿的。
 *
 * 两个方向都查：
 *   正向 —— SCSS 里定义的类，源码里必须有人用（或存在动态拼接前缀），否则是死样式；
 *   反向 —— 源码里的 `srs-*` token，SCSS 里必须有定义，否则是拼错。
 *
 * SCSS 的 `&--variant` 会展开成父选择器加后缀，所以这里自己展开一遍，不能直接
 * 在文本里找 `.srs-xxx`。
 *
 * 运行: node --experimental-strip-types scripts/tests/test-srs-class-names.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../../src');
const SRS = join(SRC, 'func/srs');

let pass = 0;
let fail = 0;

function check(name: string, problems: string[]): void {
    if (problems.length === 0) {
        pass++;
        console.log(`  \x1b[32m✓\x1b[0m ${name}`);
        return;
    }
    fail++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    for (const problem of problems) console.log(`      ${problem}`);
}

/** 非类名的 `srs-*` 字符串：存储键，不是 CSS 类。 */
const NOT_A_CLASS = new Set(['srs-review-log']);

function walk(dir: string, extensions: string[], out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full, extensions, out);
        else if (extensions.some((ext) => entry.name.endsWith(ext))) out.push(full);
    }
    return out;
}

function stripComments(text: string): string {
    return text
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('//'))
        .join('\n');
}

/**
 * 展开 SCSS 选择器：`&` 用父选择器替换，普通嵌套选择器用后代关系拼接。
 * 返回展开后每个选择器里出现过的 `.srs-*` 类名。
 *
 * 按字符扫而不是按行扫：`&--correct { color: … }` 这类单行块必须和跨行块
 * 一视同仁，按行处理会整条漏掉（漏掉的正好是 `--correct` 这种变体）。
 */
function scssClasses(text: string): Set<string> {
    const classes = new Set<string>();
    const stack: (string | null)[] = [];
    let buffer = '';

    for (const char of stripComments(text)) {
        if (char === ';') {
            buffer = ''; // 声明结尾，丢弃
        } else if (char === '{') {
            const selector = buffer.trim();
            buffer = '';
            const parent = stack.length > 0 ? stack[stack.length - 1] : null;

            // @media / @keyframes 等不产生选择器，只占一层保证 `}` 配对。
            if (!selector || selector.startsWith('@')) {
                stack.push(null);
                continue;
            }

            const resolved = selector
                .split(',')
                .map((part) => {
                    const piece = part.trim();
                    if (!piece) return '';
                    if (piece.includes('&')) return piece.replace(/&/g, parent ?? '');
                    return parent ? `${parent} ${piece}` : piece;
                })
                .join(', ');

            stack.push(resolved);
            for (const match of resolved.matchAll(/\.(srs-[a-zA-Z0-9_-]+)/g)) {
                classes.add(match[1]);
            }
        } else if (char === '}') {
            stack.pop();
            buffer = '';
        } else {
            buffer += char;
        }
    }

    return classes;
}

function usedTokens(files: string[]): Set<string> {
    const tokens = new Set<string>();
    for (const file of files) {
        const text = stripComments(readFileSync(file, 'utf8'));
        for (const match of text.matchAll(/srs-[a-zA-Z0-9_-]+/g)) {
            tokens.add(match[0]);
        }
    }
    return tokens;
}

/** 动态拼接前缀（如 `srs-card-type-badge--${type()}`）覆盖到的类名。 */
function coveredByPrefix(name: string, tokens: Set<string>): boolean {
    for (const token of tokens) {
        if (token.endsWith('-') && name.startsWith(token)) return true;
    }
    return false;
}

const scssFiles = walk(SRS, ['.scss']);
const codeFiles = walk(SRS, ['.ts', '.tsx']);

console.log('SRS 类名一致性');

const defined = new Set<string>();
for (const file of scssFiles) {
    for (const name of scssClasses(readFileSync(file, 'utf8'))) defined.add(name);
}

const used = usedTokens(codeFiles);

check(
    'SCSS 定义的每个类都被引用了（没有死样式）',
    [...defined]
        .filter((name) => !used.has(name) && !coveredByPrefix(name, used))
        .map((name) => `无引用：.${name}`),
);

check(
    '源码里的每个 srs-* token 都有对应样式（没有拼错）',
    [...used]
        .filter((token) => !NOT_A_CLASS.has(token) && !token.endsWith('-'))
        .filter((token) => !defined.has(token))
        .map((token) => `未定义：${token}`),
);

console.log(`\n  ${pass} 通过, ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
