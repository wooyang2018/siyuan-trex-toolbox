/**
 * 「复制诊断信息」文本的验收测试
 *
 * 这段文本是用户报障时唯一能拿到的现场，但它在组件闭包里待了很久，一行都测不到。
 * 抽成纯函数后在这里固定住：哪些字段必须在、哪些必须缺失、以及不能把整段
 * pnpm 日志糊进去。
 */
import { check, assert, summary } from './fake-dom.ts';

const { buildDiagnostics } = await import('../../src/func/dsh-bridge/settings/diagnostics.ts');

const target = {
    profile: 'desktop',
    profileDir: 'C:/u/.dsh/profiles/desktop',
    staged: 'C:/u/.dsh/local-bundles/x',
};
const status = { registered: true, specifier: 'link:E:/x/dsh-bundle', resolvedDir: 'C:/u/node_modules/x' };
const exe = { path: 'D:/dsh/DeepSeek Harness.exe', verified: true, candidates: ['D:/dsh/DeepSeek Harness.exe'] };

const base = (over = {}) => ({
    summary: '已接入 profile「desktop」 · bundle 1.0.0',
    state: { kind: 'installed', target, status },
    endpoint: { kind: 'ready', url: 'http://127.0.0.1:2449/?token=t', writtenAt: '2026-12-02T10:00:00.000Z' },
    alive: { running: true, reason: 'http://127.0.0.1:2449/?token=t 仍在响应' },
    drift: {
        available: true, changed: false, sourceVersion: '1.0.0',
        installedVersion: '1.0.0', files: 25,
    },
    exe,
    appPath: '',
    blocked: null,
    lastError: '',
    lastSteps: [],
    ...over,
});

const lines = (text) => text.split('\n');
const field = (text, key) => {
    const hit = lines(text).find((line) => line.startsWith(`${key}:`));
    return hit ? hit.slice(key.length + 1).trim() : null;
};

console.log('\n\x1b[1m▸ 已接入且健康：字段齐、一眼能读\x1b[0m');
{
    const text = buildDiagnostics(base());
    check('summary 原样带出', field(text, 'summary'), '已接入 profile「desktop」 · bundle 1.0.0');
    check('state', field(text, 'state'), 'installed');
    check('profile 带目录', field(text, 'profile'), 'desktop (C:/u/.dsh/profiles/desktop)');
    check('依赖写法', field(text, 'dependency'), 'link:E:/x/dsh-bundle');
    check('解析到的目录', field(text, 'resolved'), 'C:/u/node_modules/x');
    check('存活的结论', field(text, 'liveness'), 'running · http://127.0.0.1:2449/?token=t 仍在响应');
    assert(/changed=false/.test(field(text, 'bundle')), 'bundle 行带比对结论', field(text, 'bundle'));
    assert(/files=25/.test(field(text, 'bundle')), 'bundle 行带文件数', field(text, 'bundle'));
    check('可执行文件', field(text, 'executable'),
        'D:/dsh/DeepSeek Harness.exe · verified');
    check('候选路径', field(text, 'candidates'), 'D:/dsh/DeepSeek Harness.exe');
    assert(!/blocked:|last error:|steps:/.test(text), '没有失败信息时不写那三行', text);
}

console.log('\n\x1b[1m▸ 无法检测：不编造 profile 字段\x1b[0m');
{
    const text = buildDiagnostics(base({
        state: { kind: 'unknown', reason: '读不了 package.json' },
        drift: null,
        alive: null,
        exe: { path: null, verified: false, candidates: [] },
        endpoint: { kind: 'missing', reason: 'no-record' },
    }));
    check('state 带原因', field(text, 'state'), 'unknown (读不了 package.json)');
    assert(!/^profile:/m.test(text), '不知道 profile 时就不写 profile 行', text);
    assert(!/^dependency:/m.test(text), '同样不写依赖行', text);
    check('探测未完成', field(text, 'liveness'), '(probing)');
    check('bundle 不可用', field(text, 'bundle'), '(unavailable)');
    check('没找到程序', field(text, 'executable'), '(not found)');
    check('没有候选', field(text, 'candidates'), '(none)');
    check('地址缺失也如实写', field(text, 'endpoint'), 'no-record');
}

console.log('\n\x1b[1m▸ 失败与被拦：只多出对应的行\x1b[0m');
{
    const withBlocked = buildDiagnostics(base({
        blocked: { message: '请先退出 DeepSeek Harness 再更新 bundle（…仍在响应）', mode: 'update' },
    }));
    assert(/^blocked:/m.test(withBlocked), '被拦下有 blocked 行', withBlocked);
    assert(!/^last error:/m.test(withBlocked), '被拦下不是错误，没有 last error 行', withBlocked);

    const withError = buildDiagnostics(base({ lastError: 'DSH 卸载失败（退出码 1）' }));
    check('错误原样保留', field(withError, 'last error'), 'DSH 卸载失败（退出码 1）');
    assert(!/^blocked:/m.test(withError), '没有 blocked 行', withError);

    const withSteps = buildDiagnostics(base({ lastSteps: ['staged → /a', 'installed → desktop'] }));
    check('步骤串成一行', field(withSteps, 'steps'), 'staged → /a → installed → desktop');
}

console.log('\n\x1b[1m▸ 手填路径优先于探测结果\x1b[0m');
{
    const manual = buildDiagnostics(base({ appPath: '  E:/my/DeepSeek Harness.exe  ' }));
    check('手填时标 (manual)', field(manual, 'executable'),
        'E:/my/DeepSeek Harness.exe (manual) · verified');
}

summary('DSH 诊断信息');
