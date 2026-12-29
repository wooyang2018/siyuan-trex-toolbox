/**
 * 「DSH 接入」一行摘要的验收测试
 *
 * 接入区被压成一行：状态点 + 一句话 + 主按钮。每条断言对应一个会让用户
 * 「看不懂现在该干嘛」的具体错误：摘要堆了无关事实、比对不了却说「已是最新」、
 * 被拦下却没给继续按钮、把整段 pnpm 日志糊到界面上。
 */
import { check, assert, summary } from './fake-dom.ts';

const { summarizeBootstrap, shortenError, SUMMARY_SEPARATOR } =
    await import('../../src/func/dsh-bridge/bootstrap-summary.ts');

const target = { profile: 'desktop', profileDir: 'C:/u/.dsh/profiles/desktop', staged: 'C:/u/.dsh/local-bundles/x' };
const status = { registered: true, specifier: 'link:E:/x/dsh-bundle', resolvedDir: 'C:/u/node_modules/x' };
const exe = { path: 'D:/dsh/DeepSeek Harness.exe', verified: true, candidates: ['D:/dsh/DeepSeek Harness.exe'] };
const same = { available: true, changed: false, sourceVersion: '1.0.0', installedVersion: '1.0.0', files: 25 };

const base = (over: Record<string, unknown> = {}) => ({
    state: { kind: 'installed', target, status },
    alive: { running: true, reason: 'http://127.0.0.1:2449 仍在响应' },
    drift: same,
    exe,
    appPath: '',
    running: false,
    blocked: null,
    lastError: '',
    ...over,
}) as any;

const segments = (text: string) => text.split(SUMMARY_SEPARATOR);

console.log('\n\x1b[1m▸ 已接入且最新\x1b[0m');
{
    const v = summarizeBootstrap(base());
    check('状态点', v.badge, { label: '已接入', tone: 'ok' });
    check('摘要', v.summary, ['已接入 profile「desktop」', 'bundle 1.0.0', 'DSH 运行中'].join(SUMMARY_SEPARATOR));
    check('主按钮不可做事', v.primary.mode, 'none');
    check('无提示', v.alert, null);
    check('有程序时不报缺程序', v.missingExecutable, false);
    assert(!/link:|node_modules|25/.test(v.summary), '摘要不带依赖串 / 路径 / 文件数');

    const stopped = summarizeBootstrap(base({ alive: { running: false, reason: '已无响应' } }));
    assert(stopped.summary.endsWith('DSH 未运行'), 'DSH 退出后摘要随之变化');
    const probing = summarizeBootstrap(base({ alive: null }));
    check('存活未知时只有两段', segments(probing.summary).length, 2);
}

console.log('\n\x1b[1m▸ 有更新 / 比对不了\x1b[0m');
{
    const v = summarizeBootstrap(base({ drift: { ...same, changed: true, sourceVersion: '1.0.1' } }));
    check('状态点', v.badge.tone, 'warn');
    check('主按钮', v.primary, { label: '更新 bundle', mode: 'update', assumeClosed: false });
    assert(v.summary.includes('1.0.0 → 内置 1.0.1'), '摘要写出版本变化');

    const blind = summarizeBootstrap(base({ drift: { ...same, available: false, reason: 'x' } }));
    check('比对不了不说「已是最新」', blind.primary.mode, 'retry');
    const none = summarizeBootstrap(base({ drift: null }));
    check('没有比对结果也是重新检测', none.primary.label, '重新检测');
}

console.log('\n\x1b[1m▸ 未接入 / 不完整 / 无法检测\x1b[0m');
{
    const fresh = summarizeBootstrap(base({ state: { kind: 'not-installed', target, status: { registered: false, specifier: null, resolvedDir: null } } }));
    check('未接入主按钮', fresh.primary.mode, 'install');
    check('未接入状态点', fresh.badge.tone, 'muted');
    assert(fresh.summary.includes('自动热启用'), 'DSH 在跑时提前告知会自动热启用', fresh.summary);

    const freshIdle = summarizeBootstrap(base({
        alive: { running: false, reason: '已无响应' },
        state: { kind: 'not-installed', target, status: { registered: false, specifier: null, resolvedDir: null } },
    }));
    assert(freshIdle.summary.includes('下次启动生效'), 'DSH 没跑时说下次启动生效',
        freshIdle.summary);
    assert(!freshIdle.summary.includes('先退出'), '不会在没有阻碍时喊「先退出」',
        freshIdle.summary);

    const half = summarizeBootstrap(base({ state: { kind: 'registered-only', target, status: { ...status, resolvedDir: null } } }));
    check('不完整主按钮', half.primary.label, '修复接入');
    assert(half.summary.includes('自动热启用'), '修复接入也会说明会自动热启用', half.summary);
    assert(!half.summary.includes('点「修复接入」重装'), '不再用一句空话占用摘要额度',
        half.summary);

    const lost = summarizeBootstrap(base({ state: { kind: 'unknown', reason: '读不了 package.json' } }));
    check('无法检测主按钮', lost.primary.mode, 'retry');
    check('无法检测摘要', lost.summary, '无法检测：读不了 package.json');
}

console.log('\n\x1b[1m▸ 没有 DSH 程序\x1b[0m');
{
    const v = summarizeBootstrap(base({ exe: { path: null, verified: false, candidates: ['a', 'b'] } }));
    check('缺程序时摘要点明', v.missingExecutable, true);
    assert(v.summary.includes('未找到 DSH 程序'), '摘要点明缺程序');
    assert(segments(v.summary).length <= 3, '摘要不超过三段');

    const manual = summarizeBootstrap(base({ exe: { path: null, verified: false, candidates: [] }, appPath: 'D:/x.exe' }));
    check('已选程序就不再要求', manual.missingExecutable, false);
}

console.log('\n\x1b[1m▸ 被拦下 / 失败 / 执行中\x1b[0m');
{
    const msg = '请先退出 DeepSeek Harness 再撤销接入（http://127.0.0.1:2449 仍在响应）。确认已退出可点「我已退出，继续」';
    const v = summarizeBootstrap(base({ blocked: { message: msg, mode: 'uninstall' } }));
    check('主按钮换成继续', v.primary, { label: '我已退出，继续', mode: 'uninstall', assumeClosed: true });
    check('提示带地址', v.alert, 'DSH 正在运行（127.0.0.1:2449），请先退出再撤销');

    // 回归：被拦下的动作要原样带回，不能被归成「非安装即撤销」。
    // 之前 update 被拦后点「继续」会去撤销接入。
    for (const mode of ['install', 'update', 'uninstall'] as const) {
        const kept = summarizeBootstrap(base({ blocked: { message: msg, mode } }));
        check(`被拦下的 ${mode} 会原样重跑`, kept.primary.mode, mode);
        check(`被拦下的 ${mode} 一律要求确认已退出`, kept.primary.assumeClosed, true);
    }

    const log = 'DSH 卸载失败：remove 失败（DSH 退出码 1）：xt, dsh-notify-me, dsh-redline Command failed with exit code 1: pnpm remove "C:\\Users\\x\\.dsh\\local-bundles\\b" diagnostics: C:\\Users\\x\\pnpm.log';
    const failed = summarizeBootstrap(base({ lastError: log }));
    check('失败提示只留第一句 + 退出码', failed.alert, 'DSH 卸载失败（退出码 1）');
    assert(!/pnpm\.log|Command failed/.test(failed.alert ?? ''), '不把日志糊到界面');

    const busy = summarizeBootstrap(base({ running: true, state: { kind: 'not-installed', target, status } }));
    check('执行中文案', busy.primary.label, '执行中…');
    check('执行中仍保留原 mode', busy.primary.mode, 'install');
}

console.log('\n\x1b[1m▸ shortenError 边界\x1b[0m');
{
    check('空串', shortenError(''), '');
    check('无分隔', shortenError('找不到 DeepSeek Harness 可执行文件'), '找不到 DeepSeek Harness 可执行文件');
    assert(shortenError('x'.repeat(200)).length <= 80, '超长截断');
}

summary('DSH 接入摘要');
