/**
 * 「DSH 正在运行」场景。
 *
 * 走的是真实交互顺序，而不是先替用户想好：
 *   1. 起一个真在监听的 HTTP server，把 origin 写进 DSH 地址记录 →
 *      存活探测真的发一次 GET 得到 alive；
 *   2. 状态行必须说「DSH 运行中」并给出 bundle 版本差异；
 *   3. 点「更新 bundle」→ 运行中直接原子更新，不要求退出；
 *   4. 更新后状态行回到已接入、版本变为内置版本。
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
 * 插件实际内置的 bundle 版本号（面板的版本差异读的是部署目录的 dsh-bundle）。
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
    console.log('\n\x1b[1m▸ DSH 正在运行：直接原子更新，不要求退出\x1b[0m');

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
            (status?.desc ?? '').includes(`0.9.0 → ${builtInVersion}`), true);
        assert(panel.rows.length <= 3, '没有因为「在运行」多出一行',
            `${panel.rows.length} 行：${panel.rows.map((r) => r.title).join(' | ')}`);

        // 点主按钮：运行中也允许更新（先关菜单，别让它盖住按钮）
        await closeMenu(cdp);
        await sleep(200);
        resetSpawnLog();
        const primaryLabel = status.buttons.find((b) => !b.disabled && b.label !== '⋯')?.label;
        assert(Boolean(primaryLabel), '主按钮可点', JSON.stringify(status.buttons));
        assert(await clickPrimary(cdp, primaryLabel), `点到主按钮「${primaryLabel}」`);
        await sleep(2500);

        assert(spawnLog.length === 0, '更新不经过 helper',
            JSON.stringify(spawnLog.map((c) => c.spec?.op)));

        // update 不经过 helper（它只覆盖暂存副本里的文件），所以断言「文件真的换了」
        check('运行中 bundle 被直接更新', readInstalledVersion(runningHome), builtInVersion);

        const after = await panelSnapshot(cdp);
        assert(after.rows.length <= 3, '更新后没有多出一行',
            `${after.rows.length} 行：${after.rows.map((r) => r.title).join(' | ')}`);
        assert((after.rows[0]?.desc ?? '').includes('已接入'), '更新后状态行回到已接入',
            after.rows[0]?.desc);
    } finally {
        await fake.close();
    }
}
