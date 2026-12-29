/**
 * dsh-bundle（DSH 0.4 入口 URL 发布）的验收测试
 *
 * 这是「思源侧读记录」之外的另一半：`siyuan-web-url` 订阅并（在重新激活时）
 * 通过官方 `webserver/entry-url` 事件收集入口，由令牌认证插件把带 launch token
 * 的完整入口追加到事件列表；本行从不读取凭据，也不自行拼 URL。这里用一个实现
 * 真实事件语义的 ctx 替身，驱动真实的 `dsh-bundle/index.js`，证明：
 *   - 不声明任何注入依赖，不读取 webServer.getOrigin() / DSH_WEB_URL；
 *   - 插件激活时通过 webApp.getAdvertisedUrl() 主动收集一次，热重载后也能拿到地址；
 *   - 没有 webApp 时（启动早期或非 Web 宿主）不写，等启动事件到达；
 *   - 提供者在本插件之后注册也能被看到（微任务延后读取条目）；
 *   - 只把同 origin、同路径、恰好一个非空 token 的事件条目写进记录；
 *   - 没有事件、提供者为空、只有无 token 地址、token 为空/多个、条目在别的
 *     origin 时不写，也不会覆盖已有记录；不猜端口、不要 placeholder；
 *   - 多次有效事件以后一条为准；卸载后不再写入，且只清理自己 instanceId 的记录；
 *   - 日志不包含 URL、token 或事件条目内容；记录经原子 rename 替换；
 *   - 有 HMR 服务时，package.json 更新触发一次 reconcileProfile，无 HMR 时不监听。
 *
 * 这里约束发布端的逻辑与边界条件。真实 DSH 0.4 Web 宿主的加载、入口一致性与
 * 401/3xx 检查在 scripts/dsh/install-probe.mjs 中完成。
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

const bundleModule = await import('../../dsh-bundle/index.js');
const { apply, selectEntryUrl, watchPackageUpdates } = bundleModule;

console.log('\n\x1b[1m▸ manifest 与 patch 的兼容契约\x1b[0m');
{
    const manifest = JSON.parse(readFileSync(join(bundleDir, 'package.json'), 'utf8'));
    check('版本号为 1.3.0', manifest.version, '1.3.0');
    check('engines.dsh 限定到 0.4 系列', manifest.engines?.dsh, '^0.4.0-rc.1');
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
    const source = readFileSync(join(bundleDir, 'index.js'), 'utf8');
    // 注释里会提到「不读 getOrigin / DSH_WEB_URL」，所以断言只看去注释后的代码。
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    assert(!/export\s+const\s+inject/.test(source), '发布端不再声明注入依赖');
    assert(!/\bgetOrigin\b/.test(code), '发布端不读取监听器端口');
    assert(!/\bDSH_WEB_URL\b/.test(code), '发布端不读取环境变量兜底');
    assert(!/\bsetInterval\b/.test(code), '发布端没有周期轮询');
    assert(/ctx\.on\(\s*'webserver\/entry-url'/.test(source), '发布端订阅官方入口事件');
    assert(/getAdvertisedUrl/.test(source), '发布端用官方 webApp 服务取得 advertised base');
    assert(/\.emit\(\s*webServer,\s*'webserver\/entry-url'/.test(source), '发布端通过官方事件收集条目');
    assert(/reconcileProfile/.test(source), '发布端通过公开 HMR 服务触发重载');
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

/**
 * 造一个实现 Cordis 事件语义的宿主替身。官方令牌提供者也是监听器之一，
 * 默认在本插件之后注册（`providerBeforeListener` 可反过来）；派发时按注册
 * 顺序调用所有监听器，提供者把 token 条目追加到同一个列表。
 */
function makeHost(options = {}) {
    const work = options.work ?? mkdtempSync(join(tmpdir(), 'dsh-bundle-test-'));
    const outputFile = typeof options.outputFile === 'function'
        ? options.outputFile(work)
        : (options.outputFile ?? join(work, 'siyuan-web-url.json'));
    const warnings = [];
    const emitted = [];
    const listeners = new Set();
    let disposeEffect = null;
    let webApp = ('webApp' in options) ? options.webApp : {
        getAdvertisedUrl: () => options.base ?? BASE,
    };
    let provider = options.providers
        ?? ((base, entries) => {
            entries.push({ label: 'dsh web', url: `${base.replace(/\/$/, '')}/?token=TESTTOKEN_unit_abcdefghijklmnop`, open: true });
        });
    const providerListener = (base, entries) => provider(base, entries);
    const webServer = { marker: 'webServer-subject' };

    const ctx = {
        logger: { warn: (...args) => warnings.push(args.join(' ')) },
        webServer,
        get(name) {
            if (name === 'webApp') return webApp;
            if (name === 'hmr') return options.hmr;
            if (name === 'webServer') return webServer;
            return undefined;
        },
        emit(target, name, base, entries) {
            emitted.push(name);
            if (name === 'webserver/entry-url') {
                // 官方 WebApp 用同一个入口事件收集条目：这里让收集者按监听器顺序追加。
                for (const listener of [...listeners]) listener(base, entries);
            }
        },
        effect(fn) { disposeEffect = fn(); },
        on(name, listener) {
            if (name === 'webserver/entry-url') listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };

    const config = options.config ? options.config(outputFile) : { outputFile };
    apply(ctx, config);
    if (options.providerBeforeListener) {
        const ordered = [providerListener, ...listeners];
        listeners.clear();
        for (const listener of ordered) listeners.add(listener);
    } else {
        listeners.add(providerListener);
    }

    // 模拟官方 WebApp 的入口收集：同步派发给全部监听器，提供者在其中追加条目。
    const dispatch = (base = BASE) => {
        const entries = [];
        for (const listener of [...listeners]) listener(base, entries);
    };
    return {
        work, outputFile, warnings, emitted, ctx, listeners,
        dispatch,
        setWebApp(value) { webApp = value; },
        setProviders(value) { provider = value; },
        dispose: async () => { if (typeof disposeEffect === 'function') await disposeEffect(); },
        readRecord() {
            try { return JSON.parse(readFileSync(outputFile, 'utf8')); } catch { return null; }
        },
        cleanup() { if (!options.keepDir) rmSync(work, { recursive: true, force: true }); },
    };
}

// 写入走真实 fs/promises 线程池；用 node:timers/promises 的真实短睡让事件循环跑完
// 微任务 → mkdir → write → rename。全局定时器由 mock.timers 冻结，用来证明发布端
// 不依赖任何定时器。
const flush = async (rounds = 12) => {
    for (let i = 0; i < rounds; i++) await realSleep(8);
};

console.log('\n\x1b[1m▸ 只订阅事件：注册顺序、记录字段与不泄漏日志\x1b[0m');
mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
{
    // 本插件先注册监听器，提供者后注册（第一次派发时才加入）——微任务延后读取保证看得到。
    const host = makeHost();
    check('没有注入依赖', bundleModule.inject, undefined);
    host.dispatch();
    await flush();
    const record = host.readRecord();
    assert(record !== null, '派发事件后写出记录');
    check('url 来自提供者追加的事件条目', record?.url, TOKEN_URL);
    check('base 来自事件参数', record?.base, BASE);
    check('保留 pid 字段', record?.pid, process.pid);
    assert(typeof record?.instanceId === 'string' && record.instanceId.length > 0, '记录带 instanceId');
    assert(Date.parse(record.updatedAt) > 0, 'updatedAt 是 ISO 时间');
    check('日志无告警', host.warnings, []);
    check('激活时通过官方 entry-url 事件自取一次', host.emitted.filter((n) => n === 'webserver/entry-url').length, 1);

    // 同一实例再次收到有效事件：以后一条为准，instanceId 不变。
    const first = host.readRecord();
    host.setProviders((base, entries) => {
        entries.push({ label: 'dsh web', url: `${base.replace(/\/$/, '')}/?token=SECOND_unit_token`, open: true });
    });
    host.dispatch();
    await flush();
    const second = host.readRecord();
    check('后一条有效事件覆盖前一条', second?.url, `${BASE}?token=SECOND_unit_token`);
    check('同一实例的 instanceId 不变', second?.instanceId, first?.instanceId);

    await host.dispose();
    check('卸载删除自己写的记录', existsSync(host.outputFile), false);
    check('卸载后无临时文件残留', readdirSync(host.work).filter((n) => n.endsWith('.tmp')), []);
    host.cleanup();

    // 提供者先注册时也一样。
    const first2 = makeHost({ providerBeforeListener: true });
    first2.dispatch();
    await flush();
    check('提供者先注册时同样写出记录', first2.readRecord()?.url, TOKEN_URL);
    await first2.dispose();
    first2.cleanup();
}

console.log('\n\x1b[1m▸ 没有事件、没有合格条目时不写、不覆盖、不猜端口\x1b[0m');
{
    // 环境里有 DSH_WEB_URL 也不该被使用。
    const savedEnv = process.env.DSH_WEB_URL;
    process.env.DSH_WEB_URL = 'http://127.0.0.1:56000/';
    // 没有 webApp 服务（启动早期 / 非 Web 宿主）：不得凭 DSH_WEB_URL 或猜端口写入。
    const silent = makeHost({ webApp: null });
    mock.timers.tick(60000);
    await flush();
    check('没有 webApp 且没有事件：不写记录', existsSync(silent.outputFile), false);
    check('不读取 DSH_WEB_URL 兜底', silent.emitted.includes('webserver/entry-url'), false);
    await silent.dispose();
    silent.cleanup();
    if (savedEnv === undefined) delete process.env.DSH_WEB_URL;
    else process.env.DSH_WEB_URL = savedEnv;

    for (const [label, providers] of [
        ['没有提供者', (_base, _entries) => {}],
        ['提供者只有无 token 地址', (_base, entries) => { entries.push({ label: 'clean', url: 'http://127.0.0.1:54321/' }); }],
        ['提供者给空 token', (_base, entries) => { entries.push({ url: 'http://127.0.0.1:54321/?token=' }); }],
        ['提供者给多个 token', (_base, entries) => { entries.push({ url: 'http://127.0.0.1:54321/?token=a&token=b' }); }],
        ['提供者给别的 origin', (_base, entries) => { entries.push({ url: 'http://127.0.0.1:55000/?token=x' }); }],
    ]) {
        const host = makeHost({ providers });
        host.dispatch();
        await flush();
        check(`${label}：不写记录`, existsSync(host.outputFile), false);
        await host.dispose();
        host.cleanup();
    }

    const host = makeHost();
    host.dispatch();
    await flush();
    const validRaw = readFileSync(host.outputFile, 'utf8');
    host.setProviders((_base, _entries) => {});
    host.dispatch();
    await flush();
    check('没有合格条目时保留上一条有效记录原样', readFileSync(host.outputFile, 'utf8'), validRaw);
    await host.dispose();
    host.cleanup();
}

console.log('\n\x1b[1m▸ 卸载后挂起的微任务不再写入；失败日志不含敏感内容\x1b[0m');
{
    const host = makeHost();
    host.dispatch(); // 监听器回调里排了一个微任务，此时尚未执行
    await host.dispose(); // 立刻卸载：排队的发布必须被丢弃
    await flush();
    check('卸载后挂起的微任务不重建记录', existsSync(host.outputFile), false);
    host.cleanup();

    const broken = makeHost({
        providers(base, entries) {
            entries.push({ url: `${base.replace(/\/$/, '')}/?token=SECRET_SHOULD_NOT_LOG`, open: true });
        },
    });
    broken.dispatch();
    await flush();
    assert(broken.readRecord()?.url?.includes('SECRET_SHOULD_NOT_LOG'), '测试前提：已写出带 token 的记录');
    check('写入成功无告警', broken.warnings, []);
    // 让目标路径成为一个目录，rename 必失败；日志仍然只能是固定字符串。
    const dirTarget = makeHost({ outputFile: (work) => join(work, 'nested-dir') });
    const blockedFile = join(dirTarget.work, 'nested-dir');
    mkdirSync(blockedFile, { recursive: true });
    dirTarget.dispatch();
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
    shared.dispatch();
    await flush();
    const own = shared.readRecord();
    assert(own !== null && typeof own.instanceId === 'string', '已写出自己的记录');
    const other = makeHost({ outputFile: shared.outputFile, work: shared.work, keepDir: true });
    other.dispatch();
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
    host.dispatch();
    await flush();
    assert(statSync(host.outputFile).size > 0, '写出非空 JSON 记录');
    check('目录里只剩目标记录（临时文件已 rename）', readdirSync(host.work), ['siyuan-web-url.json']);
    await host.dispose();
    host.cleanup();

    // 已有记录时，新的有效事件经原子替换更新，不留临时文件。
    const replaced = makeHost();
    const stale = JSON.stringify({ url: 'http://127.0.0.1:1/?token=STALE', base: 'http://127.0.0.1:1/', updatedAt: 'old', instanceId: 'old' });
    writeFileSync(replaced.outputFile, stale, 'utf8');
    replaced.dispatch();
    await flush();
    check('有效事件替换旧实例的记录', replaced.readRecord()?.url, TOKEN_URL);
    check('替换后目录里只有目标记录', readdirSync(replaced.work), ['siyuan-web-url.json']);
    await replaced.dispose();
    check('卸载只删除自己替换后的记录', existsSync(replaced.outputFile), false);
    replaced.cleanup();
}

mock.timers.reset();

console.log('\n\x1b[1m▸ HMR：用公开 hmr.watchConfig 监听 package.json，回调内直接 reconcileProfile\x1b[0m');
{
    const calls = { watchConfig: 0, reconcile: 0, dispose: 0, watchedFile: null };
    let refresh = null;
    const hmr = {
        async watchConfig(file, callback) {
            calls.watchConfig++;
            calls.watchedFile = file;
            refresh = callback;
            return async () => { calls.dispose++; };
        },
        // 真实契约：watchConfig 的回调已在 runExclusive 事务内；再 nest 会抛错。
        async reconcileProfile() {
            calls.reconcile++;
            return { warnings: [], pending: [] };
        },
    };
    const dir = mkdtempSync(join(tmpdir(), 'dsh-hmr-watch-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }), 'utf8');
    const stop = watchPackageUpdates({}, dir, { hmr, logger: { warn() {} } });
    await realSleep(30);
    check('只监听 package.json 这一个文件', calls.watchedFile, join(dir, 'package.json'));
    assert(typeof refresh === 'function', 'refresh 回调已注册');
    await refresh();
    check('回调内直接调用 reconcileProfile 一次', calls.reconcile, 1);
    stop();
    await realSleep(20);
    check('停止时释放 watchConfig 注册', calls.dispose, 1);
    await refresh();
    check('停止后不再 reconcile', calls.reconcile, 1);
    check('没有 HMR 服务时不返回监听器', watchPackageUpdates({}, dir), null);
    const noWatch = { reconcileProfile() {} };
    check('HMR 缺少 watchConfig 时不监听', watchPackageUpdates({ get: () => noWatch }, dir), null);
    rmSync(dir, { recursive: true, force: true });
}

summary('dsh-bundle 入口 URL 发布与兼容声明');
