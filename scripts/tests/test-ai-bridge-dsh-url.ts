/**
 * DSH Web 地址解析的验收测试
 *
 * 覆盖真实发生过的事故：桌面端的 Web 端口每次启动都会变
 * （13872 → 4246 → 2653 ……），而配置里存的还是旧端口。
 * `resolveEffectiveUrl` 必须能把 DSH 条目救回来，同时不误伤其它本地入口。
 *
 * 测试用临时 HOME 造一份 record 文件，并通过 window.require 桥接到真实
 * node 模块，因此跑的是注入到思源里的那份实现，只是宿主环境换成 Node。
 */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realRequire = createRequire(import.meta.url);
const home = mkdtempSync(join(tmpdir(), 'dsh-url-test-'));
const dshDir = join(home, '.dsh');
realRequire('node:fs').mkdirSync(dshDir, { recursive: true });

const RECORD = {
    url: 'http://127.0.0.1:2653/?token=TESTTOKEN_abcdefghijklmnop',
    base: 'http://127.0.0.1:2653',
    updatedAt: '2026-12-01T12:02:00.000Z',
};
writeFileSync(join(dshDir, 'siyuan-web-url.json'), JSON.stringify(RECORD), 'utf8');

// 让被测代码里的 window.require 拿到「假 HOME + 真 fs/path」
(globalThis as any).window = {
    require: (name: string) => {
        if (name === 'os') return { homedir: () => home };
        return realRequire(name);
    },
};

const { resolveEffectiveUrl, readDshWebUrl, invalidateDshWebUrl } =
    await import('../../src/func/ai-bridge/dsh-token.ts');
const { check, summary } = await import('./fake-dom.ts');

console.log('\n\x1b[1m▸ 读取 record\x1b[0m');
invalidateDshWebUrl();
const record = readDshWebUrl(true);
check('读到 base', record?.base, RECORD.base);
check('读到 token 地址', record?.url, RECORD.url);

console.log('\n\x1b[1m▸ 端口轮换后，DSH 条目应被救回\x1b[0m');
check(
    '配置写 13872、实际 2653 → 用落盘地址',
    resolveEffectiveUrl({ name: 'DSH', url: 'http://127.0.0.1:13872' }),
    RECORD.url,
);

console.log('\n\x1b[1m▸ 不误伤其它本地入口\x1b[0m');
check(
    'CodeBuddy 原样返回',
    resolveEffectiveUrl({ name: 'CodeBuddy', url: 'http://localhost:12345' }),
    'http://localhost:12345',
);

console.log('\n\x1b[1m▸ 已带 token 的地址不再改写\x1b[0m');
const explicit = 'http://127.0.0.1:9999/?token=ALREADY';
check('保留用户手填地址', resolveEffectiveUrl({ name: 'DSH', url: explicit }), explicit);

console.log('\n\x1b[1m▸ record 缺失时全部原样返回\x1b[0m');
rmSync(dshDir, { recursive: true, force: true });
invalidateDshWebUrl();
check('无 record 时返回配置值', resolveEffectiveUrl({ name: 'DSH', url: 'http://127.0.0.1:13872' }), 'http://127.0.0.1:13872');
check('readDshWebUrl 返回 null', readDshWebUrl(true), null);

rmSync(home, { recursive: true, force: true });
summary('dsh web 地址解析');
