/**
 * 「DSH 正在运行」场景。
 *
 * 走的是真实交互顺序，而不是先替用户想好：
 *   1. 起一个真在监听的 HTTP server，把 origin 写进 DSH 地址记录 →
 *      存活探测真的发一次 GET 得到 alive；
 *   2. 状态行必须说「DSH 运行中」（否则用户不知道有东西在拦他）；
 *   3. 点主按钮 → 被拦下，按钮就地变成「我已退出，继续」，且不多出一行；
 *   4. 点「我已退出，继续」→ 真的更新（assumeClosed 生效）。
 */
import { join } from 'node:path';

import { assert, check, sleep } from '../assert.mjs';
import { makeDshHome, startFakeDsh } from '../fixtures.mjs';
import { clickPrimary, closeMenu, panelSnapshot, switchHomeAndReopen } from '../page.mjs';
import { resetSpawnLog, setCurrentHome, spawnLog } from '../rpc/handlers.mjs';
import { readFileSync } from 'node:fs';

/** profile 里实际能解析到的那份 bundle 的版本号 */
function readInstalledVersion(home) {
    try {
        const file = join(home, 'profiles', 'desktop', 'node_modules',
            'siyuan-trex-dsh-bundle', 'package.json');
        return JSON.parse(readFileSync(file, 'utf8')).version ?? null;
    } catch {
        return null;
    }
}

/**
 * 插件实际内置的 bundle 版本号（面板的「内置」一栏读的是部署目录的 dsh-bundle）。
 * 不能写死：dsh-bundle 升级（如 1.1.0 → 1.2.0）时断言要跟着走。
 * 由 `settings-ui.mjs` 通过环境变量 `E2E_PLUGIN_DIR` 传入部署目录；缺省为仓库 dsh-bundle。
 */
function readBuiltInVersion() {
    const dir = process.env.E2E_PLUGIN_DIR || join(process.cwd(), 'dsh-bundle');
    try {
        return JSON.parse(readFileSync(join(dir, 'dsh-bundle', 'package.json'), 'utf8')).version ?? null;
    } catch {
        try {
            return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version ?? null;
        } catch {
            return null;
        }
    }
}

export async function scenarioRunning(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ DSH 正在运行：被拦、就地换按钮、点继续才执行\x1b[0m');

    const fake = await startFakeDsh();
    const runningHome = join(work, '.dsh-running');
    makeDshHome(runningHome, {
        state: 'drift',
        bundleSource,
        // 显式造一个「插件已升级、profile 还是旧版」的状态，
        // 这样主按钮是「更新 bundle」，才测得到「更新也会被存活判定拦住」
        installedVersion: '0.9.0',
        recordUrl: `${fake.origin}/?token=e2e-fake-token`,
    });

    try {
        setCurrentHome(runningHome);
        const panel = await switchHomeAndReopen(cdp, runningHome);
        const status = panel.rows[0];

        assert((status?.desc ?? '').includes('DSH 运行中'),
            '状态行点明 DSH 正在运行', status?.desc);
        const builtInVersion = readBuiltInVersion();
        assert(Boolean(builtInVersion), '能读到插件内置的 bundle 版本', builtInVersion);
        check('摘要同时给出 bundle 版本差异',
            (status?.desc ?? '').includes(`0.9.0 → 内置 ${builtInVersion}`), true);
        assert(panel.rows.length <= 3, '没有因为「在运行」多出一行',
            `${panel.rows.length} 行：${panel.rows.map((r) => r.title).join(' | ')}`);

        // 点主按钮：这本该被存活判定拦下（先关菜单，别让它盖住按钮）
        await closeMenu(cdp);
        await sleep(200);
        resetSpawnLog();
        const primaryLabel = status.buttons.find((b) => !b.disabled && b.label !== '⋯')?.label;
        assert(Boolean(primaryLabel), '主按钮可点', JSON.stringify(status.buttons));
        assert(await clickPrimary(cdp, primaryLabel), `点到主按钮「${primaryLabel}」`);
        await sleep(2500);

        assert(spawnLog.length === 0, '第一次点击被拦下，没有真的动 profile',
            JSON.stringify(spawnLog.map((c) => c.spec?.op)));

        const blockedPanel = await panelSnapshot(cdp);
        const statusAfterBlock = blockedPanel.rows[0];
        const blockedButton = statusAfterBlock.buttons.find((b) => !b.disabled && b.label !== '⋯');
        check('按钮就地换成「我已退出，继续」', blockedButton?.label, '我已退出，继续');
        assert(/请先退出|正在运行/.test(statusAfterBlock?.desc ?? ''), '状态行给出被拦的原因',
            statusAfterBlock?.desc);
        assert(blockedPanel.rows.length <= 3, '被拦下也没有多出一行',
            `${blockedPanel.rows.length} 行：${blockedPanel.rows.map((r) => r.title).join(' | ')}`);

        // 点「我已退出，继续」→ assumeClosed 生效，真的执行
        const beforeVersion = readInstalledVersion(runningHome);
        resetSpawnLog();
        assert(await clickPrimary(cdp, '我已退出，继续'), '点到「我已退出，继续」');
        await sleep(3000);

        // update 不经过 helper（它只覆盖暂存副本里的文件），所以断言「文件真的换了」
        check('执行前 profile 里是旧版', beforeVersion, '0.9.0');
        check('点继续之后 bundle 被真的更新了', readInstalledVersion(runningHome), builtInVersion);

        assert((await panelSnapshot(cdp)).rows.length > 0, '执行完面板仍在正常渲染');
    } finally {
        await fake.close();
    }
}
