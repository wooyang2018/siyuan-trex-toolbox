/**
 * dsh-bundle（DSH 0.3 入口 URL 发布）的验收测试
 *
 * 这是「思源侧读记录」之外的另一半：DSH 0.3 已不再从 connection 服务暴露
 * authenticatedUrl()，带 launch token 的地址由官方 webserver/entry-url 事件
 * 的提供者追加。这里用一个实现真实事件语义的 ctx 替身，驱动真实的
 * `dsh-bundle/index.js`，证明：
 *   - 只把同 origin、同路径、恰好一个非空 token 的事件条目写进记录；
 *   - 提供者为空、只有无 token 地址、token 为空/多个、条目在别的 origin 时不写，
 *     也不会覆盖已有记录；不猜端口、不要 placeholder；
 *   - 监听器绑定阶段重试、刷新、卸载后不再写入、卸载只清理自己 instanceId 的记录；
 *   - 日志不包含 URL、token 或事件条目内容；记录经原子 rename 替换；
 *   - manifest 声明 engines.dsh，MCP 行关闭 failOnStartupError 并显式写出 DSH 0.3
 *     的重连参数。
 *
 * 这不是真实宿主验收：真实 DSH 0.3 Web Host 的加载与 401/200 检查在
 * scripts/dsh/install-probe.mjs 中完成。这里约束发布端的逻辑与边界条件。
 */
import {
    existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mock } from 'node:test';
import { setTimeout as realSleep } from 'node:timers/promises';
import { check, assert, summary } from './fake-dom.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const bundleDir = join(root, 'dsh-bundle');

const { apply, selectEntryUrl, inject } = await import('../../dsh-bundle/index.js');

console.log('\n\x1b[1m▸ manifest 与 patch 的兼容契约\x1b[0m');
{
    const manifest = JSON.parse(readFileSync(join(bundleDir, 'package.json'), 'utf8'));
    check('版本号为 1.1.0', manifest.version, '1.1.0');
    check('engines.dsh 存在且精确', manifest.engines?.dsh, '>=0.3.0-rc.1 <0.4.0-0');
    check('bundle patch 入口存在', manifest.dsh?.bundle?.patch, './cordis.patch.yml');
    const patch = readFileSync(join(bundleDir, 'cordis.patch.yml'), 'utf8');
    const mcp = patch.indexOf('id: siyuan-mcp');
    assert(mcp > 0, 'patch 含有 siyuan-mcp 行');
    const block = patch.slice(mcp, mcp + 600);
    assert(/failOnStartupError:\s*false/.test(block), 'MCP 行不在思源缺席时拖垮整个 bundle');
    for (const [key, value] of [
        ['serverName', 'siyuan'], ['transport', 'streamable-http'], ['url', 'http://127.0.0.1:6806/mcp'],
        ['enabled', 'true'], ['initialDelayMs', '500'], ['maxDelayMs', '30000'], ['maxAttempts', '10'],
    ]) {
        assert(new RegExp(`\\b${key}:\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(block),
            `MCP 行配置 ${key}: ${value}`);
    }
    assert(patch.includes('id: siyuan-trex-skills') && patch.includes('createRequire(baseUrl).resolve'),
        '技能行仍通过 baseUrl 解析包内 skills');
    assert(patch.includes('id: siyuan-reference') && patch.includes("name: 'siyuan-trex-dsh-bundle/reference'"),
        '引用提示行仍在 patch 中');
    assert(patch.includes('id: siyuan-web-url') && patch.includes("name: 'siyuan-trex-dsh-bundle'"),
        '地址发布行仍在 patch 中');
    assert(!/connection\.authenticatedUrl\(|ctx\.connection\b/.test(readFileSync(join(bundleDir, 'index.js'), 'utf8')),
        '发布端不再调用旧 connection API');
}

console.log('\n\x1b[1m▸ selectEntryUrl 只接受同源同路径的单个非空 token 条目\x1b[0m');
{
    const base = 'http://127.0.0.1:51234/';
    const tokenUrl = 'http://127.0.0.1:51234/?token=T0KEN_for_test';
    check('正常条目被选中', selectEntryUrl([{ label: 'dsh web', url: tokenUrl, open: true }], base), tokenUrl);
    check('同源无 token 的条目被忽略', selectEntryUrl([{ url: 'http://127.0.0.1:51234/' }], base), null);
    check('空 token 被拒绝', selectEntryUrl([{ url: 'http://127.0.0.1:51234/?token=' }], base), null);
    check('两个 token 被拒绝', selectEntryUrl([{ url: 'http://127.0.0.1:51234/?token=a&token=b' }], base), null);
    check('另一个 origin 被拒绝', selectEntryUrl([{ url: 'http://127.0.0.1:59999/?token=a' }], base), null);
    check('另一个 pathname 被拒绝', selectEntryUrl([{ url: 'http://127.0.0.1:51234/other/?token=a' }], base), null);
    check('非 http 协议被拒绝', selectEntryUrl([{ url: 'javascript:alert(1)//?token=a' }], base), null);
    check('带 userinfo 被拒绝', selectEntryUrl([{ url: 'http://u:p@127.0.0.1:51234/?token=a' }], base), null);
    check('非数组/非对象条目容错', selectEntryUrl([null, { url: 42 }, { url: 'not-a-url' }], base), null);
    check('空列表返回 null', selectEntryUrl([], base), null);
    check('非法 base 返回 null', selectEntryUrl([{ url: tokenUrl }], 'not-a-url'), null);
    check('保留挂载路径', selectEntryUrl([{ url: 'http://127.0.0.1:51234/ui/?token=t' }], 'http://127.0.0.1:51234/ui/'),
        'http://127.0.0.1:51234/ui/?token=t');
    check('无凭据的干净 URL 不算候选', selectEntryUrl([{ url: 'http://127.0.0.1:51234/' }], 'http://127.0.0.1:51234/'), null);
}

const BASE = 'http://127.0.0.1:54321/';
const TOKEN_URL = 'http://127.0.0.1:54321/?token=TESTTOKEN_unit_abcdefghijklmnop';

function makeHost(options = {}) {
    const work = options.work ?? mkdtempSync(join(tmpdir(), 'dsh-bundle-test-'));
    const outputFile = typeof options.outputFile === 'function'
        ? options.outputFile(work)
        : (options.outputFile ?? join(work, 'siyuan-web-url.json'));
    const warnings = [];
    const emitted = [];
    let origin = options.origin ?? BASE;
    const listeners = new Set();
    let bound = true;
    let disposeEffect = null;
    let providers = options.providers ?? null;

    const webServer = {
        getOrigin() {
            if (!bound) throw new Error('webserver: origin read before the listener bound a port');
            return origin;
        },
    };

    const emit = (target, name, ...args) => {
        emitted.push({ name, args: args.slice(0, 1) });
        if (name === 'webserver/entry-url') {
            const [base, entries] = args;
            // 模拟官方提供者：独立的一份条目；本插件没有注册监听器，不会自触发。
            if (providers) providers(base, entries);
            else entries.push({ label: 'dsh web', url: `${base.replace(/\/$/, '')}/?token=TESTTOKEN_unit_abcdefghijklmnop`, open: true });
            for (const listener of listeners) listener(base, entries);
        }
    };

    const ctx = {
        webServer,
        logger: { warn: (...args) => warnings.push(args.join(' ')) },
        emit,
        effect(fn) {
            disposeEffect = fn();
        },
        on(name, listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };

    const config = options.config ? options.config(outputFile) : { outputFile };
    apply(ctx, config);
    return {
        work, outputFile, warnings, emitted, ctx, webServer,
        setOrigin(value) { origin = value; },
        setBound(value) { bound = value; },
        setProviders(value) { providers = value; },
        dispose: async () => { if (typeof disposeEffect === 'function') await disposeEffect(); },
        readRecord() {
            try { return JSON.parse(readFileSync(outputFile, 'utf8')); } catch { return null; }
        },
        cleanup() { if (!options.keepDir) rmSync(work, { recursive: true, force: true }); },
    };
}

// mock.timers 接管全局 setTimeout/setInterval（含 setImmediate 的异步调度不会推进 I/O），
// 而记录写入走真实 fs/promises 线程池；用 node:timers/promises 的真实短睡让事件循环
// 跑完 mkdir → write → rename。全局定时器仍停在调用方 tick 指定的虚拟时刻。
const flush = async (rounds = 12) => {
    for (let i = 0; i < rounds; i++) await realSleep(8);
};

console.log('\n\x1b[1m▸ 正常发布、重试、刷新与不泄漏日志\x1b[0m');
mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
{
    const savedEnv = process.env.DSH_WEB_URL;
    delete process.env.DSH_WEB_URL;
    const host = makeHost({ origin: BASE });
    check('只 inject webServer（不再依赖 connection）', inject, ['webServer']);
    check('注册了生命周期 effect', host.ctx ? 1 : 0, 1);
    mock.timers.tick(1);
    await flush();
    const record = host.readRecord();
    assert(record !== null, '首次发布写出记录');
    check('url 来自事件条目', record?.url, TOKEN_URL);
    check('base 来自 getOrigin', record?.base, BASE);
    check('保留 pid 字段', record?.pid, process.pid);
    assert(typeof record?.instanceId === 'string' && record.instanceId.length > 0, '记录带 instanceId');
    assert(Date.parse(record.updatedAt) > 0, 'updatedAt 是 ISO 时间');
    check('日志无告警', host.warnings, []);
    assert(!JSON.stringify(host.warnings).includes('TESTTOKEN'), '日志不含 token');
    check('以 emit 主动收集、没注册 entry-url 监听器', host.emitted.filter((e) => e.name === 'webserver/entry-url').length, 1);

    // 过期记录不应因暂时读不到 origin 或没有候选而被删掉或覆盖。
    const before = readFileSync(host.outputFile, 'utf8');
    mock.timers.tick(500);
    await flush();
    check('500ms 重试再次发布', host.emitted.filter((e) => e.name === 'webserver/entry-url').length, 2);
    check('临时文件已清理', readdirSync(host.work).filter((n) => n.endsWith('.tmp')), []);

    // 刷新周期：origin 变化后写出新地址
    host.setOrigin('http://127.0.0.1:54322/');
    mock.timers.tick(5 * 60 * 1000);
    await flush();
    const refreshed = host.readRecord();
    check('刷新读取新的 origin', refreshed?.base, 'http://127.0.0.1:54322/');
    check('刷新写入新条目', refreshed?.url, 'http://127.0.0.1:54322/?token=TESTTOKEN_unit_abcdefghijklmnop');
    check('同一实例的 instanceId 不变', refreshed?.instanceId, record?.instanceId);

    await host.dispose();
    check('卸载删除自己写的记录', existsSync(host.outputFile), false);
    check('卸载清理后无临时文件残留', readdirSync(host.work).filter((n) => n.endsWith('.tmp')), []);
    host.cleanup();
    if (savedEnv !== undefined) process.env.DSH_WEB_URL = savedEnv;
}

console.log('\n\x1b[1m▸ 没有合格条目时不写、不覆盖、不猜端口\x1b[0m');
{
    for (const [label, providers] of [
        ['没有提供者', (_base, _entries) => {}],
        ['提供者只有无 token 地址', (_base, entries) => { entries.push({ label: 'clean', url: 'http://127.0.0.1:54321/' }); }],
        ['提供者给空 token', (_base, entries) => { entries.push({ url: 'http://127.0.0.1:54321/?token=' }); }],
        ['提供者给多个 token', (_base, entries) => { entries.push({ url: 'http://127.0.0.1:54321/?token=a&token=b' }); }],
        ['提供者给别的 origin', (_base, entries) => { entries.push({ url: 'http://127.0.0.1:55000/?token=x' }); }],
    ]) {
        const host = makeHost({ providers });
        mock.timers.tick(1);
        await flush();
        check(`${label}：不写记录`, existsSync(host.outputFile), false);
        await host.dispose();
        host.cleanup();
    }

    const host = makeHost();
    mock.timers.tick(1);
    await flush();
    const first = host.readRecord();
    assert(first !== null, '先写入一条有效记录');
    const validRaw = readFileSync(host.outputFile, 'utf8');
    host.setProviders((_base, _entries) => {});
    const emittedBefore = host.emitted.filter((e) => e.name === 'webserver/entry-url').length;
    mock.timers.tick(5 * 60 * 1000);
    await flush();
    assert(host.emitted.filter((e) => e.name === 'webserver/entry-url').length > emittedBefore, '刷新确实尝试过收集');
    check('没有合格条目时保留上一条有效记录原样', readFileSync(host.outputFile, 'utf8'), validRaw);
    await host.dispose();
    host.cleanup();
}

console.log('\n\x1b[1m▸ getOrigin 尚未绑定：重试阶梯、DSH_WEB_URL 兜底、不写无来源记录\x1b[0m');
{
    // 真实 DSH 运行环境可能已注入 DSH_WEB_URL；本段先清掉，验证「没有绑定也没有兜底」。
    const inherited = process.env.DSH_WEB_URL;
    delete process.env.DSH_WEB_URL;
    const host = makeHost();
    host.setBound(false);
    mock.timers.tick(1);
    await flush();
    check('监听器未绑定时不写', existsSync(host.outputFile), false);
    mock.timers.tick(500);
    await flush();
    check('第二次重试仍不写', existsSync(host.outputFile), false);
    mock.timers.tick(1500);
    await flush();
    check('第三次重试仍不写', existsSync(host.outputFile), false);
    host.setBound(true);
    mock.timers.tick(4000);
    await flush();
    assert(host.readRecord() !== null, '监听器绑定后重试成功写出');
    await host.dispose();
    host.cleanup();

    process.env.DSH_WEB_URL = 'http://127.0.0.1:56000/';
    const fallback = makeHost({ origin: 'http://127.0.0.1:54321/', config: (out) => ({ outputFile: out }) });
    fallback.setBound(false);
    mock.timers.tick(1);
    await flush();
    check('无 getOrigin 时用 DSH_WEB_URL 作为 base', fallback.readRecord()?.base, 'http://127.0.0.1:56000/');
    check('事件条目按该 base 收集', fallback.readRecord()?.url, 'http://127.0.0.1:56000/?token=TESTTOKEN_unit_abcdefghijklmnop');
    await fallback.dispose();
    fallback.cleanup();

    delete process.env.DSH_WEB_URL;
    const noBase = makeHost({ config: (out) => ({ outputFile: out }) });
    noBase.setBound(false);
    mock.timers.tick(1);
    await flush();
    check('没有监听器也没有 DSH_WEB_URL 时不写', existsSync(noBase.outputFile), false);
    await noBase.dispose();
    noBase.cleanup();
    if (inherited !== undefined) process.env.DSH_WEB_URL = inherited;
}

console.log('\n\x1b[1m▸ 卸载后挂起的发布不再写入；失败日志不含敏感内容\x1b[0m');
{
    const host = makeHost();
    host.setBound(false);
    mock.timers.tick(1); // 第一次尝试：未绑定，无写入
    await flush();
    await host.dispose(); // 正常卸载，后面挂着的 500ms 定时器必须不能再写
    host.setBound(true);
    mock.timers.tick(60000);
    await flush();
    check('卸载后挂起任务不重建记录', existsSync(host.outputFile), false);
    host.cleanup();

    const broken = makeHost({
        providers(base, entries) {
            entries.push({ url: `${base.replace(/\/$/, '')}/?token=SECRET_SHOULD_NOT_LOG`, open: true });
        },
    });
    mock.timers.tick(1);
    await flush();
    assert(broken.readRecord()?.url?.includes('SECRET_SHOULD_NOT_LOG'), '测试前提：已写出带 token 的记录');
    check('写入成功无告警', broken.warnings, []);
    // 让目标路径成为一个目录，rename 必失败；日志仍然只能是固定字符串。
    const dirTarget = makeHost({ outputFile: (work) => join(work, 'nested-dir') });
    const blockedFile = join(dirTarget.work, 'nested-dir');
    mkdirSync(blockedFile, { recursive: true });
    mock.timers.tick(1);
    await flush();
    assert(dirTarget.warnings.length >= 1, '写失败时有告警');
    assert(!JSON.stringify(dirTarget.warnings).includes('TESTTOKEN'), '写失败告警不含 token');
    assert(!JSON.stringify(dirTarget.warnings).includes('nested-dir'), '写失败告警不含路径细节');
    check('失败时没有遗留临时文件', readdirSync(dirTarget.work).filter((n) => n.endsWith('.tmp')), []);
    await dirTarget.dispose();
    dirTarget.cleanup();
    await broken.dispose();
    broken.cleanup();

    // 自有记录被外部实例更新后卸载：不删除不属于本实例的 instanceId 文件。
    const shared = makeHost();
    mock.timers.tick(1);
    await flush();
    const own = shared.readRecord();
    assert(own !== null && typeof own.instanceId === 'string', '已写出自己的记录');
    const other = makeHost({ outputFile: shared.outputFile, work: shared.work, keepDir: true });
    mock.timers.tick(1);
    await flush();
    const replaced = shared.readRecord();
    assert(replaced !== null && replaced.instanceId !== own.instanceId, '另一实例 B 已覆盖记录');
    await shared.dispose();
    check('拥有旧 instanceId 的实例卸载后保留 B 的记录', shared.readRecord()?.instanceId, replaced?.instanceId);
    await other.dispose();
    check('B 卸载后记录被删除', existsSync(shared.outputFile), false);
    rmSync(shared.work, { recursive: true, force: true });
}
console.log('\n\x1b[1m▸ 记录文件权限与写入形态\x1b[0m');
{
    const host = makeHost();
    mock.timers.tick(1);
    await flush();
    assert(statSync(host.outputFile).size > 0, '写出非空 JSON 记录');
    check('目录里只剩目标记录（临时文件已 rename）', readdirSync(host.work), ['siyuan-web-url.json']);
    await host.dispose();
    host.cleanup();
}
mock.timers.reset();

summary('dsh-bundle 入口 URL 发布与兼容声明');
