/**
 * DSH 地址解析的验收测试
 *
 * 这个模块的职责只有一句话：记录里有一条带 token 的地址就返回它，否则返回
 * `missing`。**没有兜底** —— 端口是 DSH 启动时动态选的，cookie 又绑定
 * host:port，任何「猜一个」的兜底都只会把失败伪装成加载中。
 *
 * 用临时 HOME + 真实 fs 跑注入到插件里的那份实现。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realRequire = createRequire(import.meta.url);
const { check, summary } = await import('./fake-dom.ts');

const home = mkdtempSync(join(tmpdir(), 'dsh-endpoint-'));
const dshDir = join(home, '.dsh');
const recordFile = join(dshDir, 'siyuan-web-url.json');
mkdirSync(dshDir, { recursive: true });

// 让被测代码里的 window.require 拿到「假 HOME + 真 fs/path/os」
(globalThis as any).window = {
    require: (name: string) => {
        if (name === 'os') return { homedir: () => home };
        return realRequire(name);
    },
};

const { resolveDshEndpoint, invalidateDshWebUrl, readDshWebUrl } =
    await import('../../src/func/dsh-bridge/dsh-token.ts');

const TOKEN_URL = 'http://127.0.0.1:2653/?token=TESTTOKEN_abcdefghijklmnop';

/** 写一条记录并清缓存 */
function put(payload: any): void {
    writeFileSync(recordFile, typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8');
    invalidateDshWebUrl();
}

console.log('\n\x1b[1m▸ 记录带 token\x1b[0m');
{
    put({ url: TOKEN_URL, base: 'http://127.0.0.1:2653', updatedAt: '2026-12-01T12:02:00.000Z' });
    const endpoint = resolveDshEndpoint(true);
    check('kind', endpoint.kind, 'ready');
    check('url', endpoint.kind === 'ready' ? endpoint.url : '', TOKEN_URL);
    check('writtenAt', endpoint.kind === 'ready' ? endpoint.writtenAt : '', '2026-12-01T12:02:00.000Z');
    check('readDshWebUrl 也能拿到 base', readDshWebUrl(true)?.base, 'http://127.0.0.1:2653');
}

console.log('\n\x1b[1m▸ 新记录字段与 URL 校验\x1b[0m');
{
    // DSH 0.3 的写入端附带 instanceId 等额外字段；读取端须保持兼容并只返回旧结构。
    put({
        url: TOKEN_URL,
        base: 'http://127.0.0.1:2653',
        updatedAt: '2026-12-19T09:00:00.000Z',
        pid: 4321,
        instanceId: 'instance-abc',
    });
    check('带 instanceId 的记录仍为 ready', resolveDshEndpoint(true).kind, 'ready');
    check('只暴露旧字段', JSON.stringify(readDshWebUrl(true)), JSON.stringify({
        url: TOKEN_URL,
        base: 'http://127.0.0.1:2653',
        updatedAt: '2026-12-19T09:00:00.000Z',
    }));
    for (const [label, url] of [
        ['非 http 协议', 'javascript:alert(1)//?token=x'],
        ['文件协议', 'file:///C:/ts?token=x'],
        ['带用户名密码', 'http://user:pass@127.0.0.1:2653/?token=x'],
        ['空 token', 'http://127.0.0.1:2653/?token='],
        ['多个 token', 'http://127.0.0.1:2653/?token=a&token=b'],
        ['不是 URL', 'not a url ?token=x'],
    ] as const) {
        put({ url, base: 'http://127.0.0.1:2653' });
        const endpoint = resolveDshEndpoint(true);
        check(`${label} → missing`, endpoint.kind, 'missing');
        check(`${label} → bad-record`, endpoint.kind === 'missing' ? endpoint.reason : '', 'bad-record');
    }
}

console.log('\n\x1b[1m▸ 记录缺 token → bad-record（不做 base 兜底）\x1b[0m');
{
    put({ url: 'http://127.0.0.1:2653', base: 'http://127.0.0.1:2653' });
    const endpoint = resolveDshEndpoint(true);
    check('kind', endpoint.kind, 'missing');
    check('reason', endpoint.kind === 'missing' ? endpoint.reason : '', 'bad-record');
    check('readDshWebUrl 返回 null', readDshWebUrl(true), null);
}

console.log('\n\x1b[1m▸ 文件不是 JSON → bad-record\x1b[0m');
{
    put('not-json-at-all');
    const endpoint = resolveDshEndpoint(true);
    check('reason', endpoint.kind === 'missing' ? endpoint.reason : '', 'bad-record');
}

console.log('\n\x1b[1m▸ 文件不存在 → no-record（不猜端口）\x1b[0m');
{
    rmSync(recordFile, { force: true });
    invalidateDshWebUrl();
    const endpoint = resolveDshEndpoint(true);
    check('kind', endpoint.kind, 'missing');
    check('reason', endpoint.kind === 'missing' ? endpoint.reason : '', 'no-record');
}

console.log('\n\x1b[1m▸ 缓存与刷新\x1b[0m');
{
    put({ url: TOKEN_URL, base: 'http://127.0.0.1:2653', updatedAt: 'a' });
    const first = resolveDshEndpoint();
    check('首次 ready', first.kind, 'ready');

    // 直接改文件但不清缓存：应该仍读到旧值
    writeFileSync(recordFile, JSON.stringify({
        url: 'http://127.0.0.1:9999/?token=SECOND',
        base: 'http://127.0.0.1:9999',
        updatedAt: 'b',
    }), 'utf8');

    const cached = resolveDshEndpoint();
    check('无 refresh 时命中缓存', cached.kind === 'ready' ? cached.url : '', TOKEN_URL);
    const refreshed = resolveDshEndpoint(true);
    check('refresh 后读到新值', refreshed.kind === 'ready' ? refreshed.url : '', 'http://127.0.0.1:9999/?token=SECOND');
}

rmSync(home, { recursive: true, force: true });
summary('dsh 地址解析');
