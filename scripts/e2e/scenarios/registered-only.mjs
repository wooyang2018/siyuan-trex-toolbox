/**
 * `registered-only` + DSH 正在运行。
 *
 * 这一档单独测，是因为「修复接入」和「接入」是两条不同的代码路径，
 * 而修复同样要写 profile —— DSH 在跑时必须被拦。
 *
 * 曾经这里漏了：摘要只说「点「修复接入」重装」，完全没提 DSH 在跑，
 * 用户点下去才被拦（见 56eab28）。
 */
import { join } from 'node:path';

import { assert, check, sleep } from '../assert.mjs';
import { makeDshHome, startFakeDsh } from '../fixtures.mjs';
import { clickPrimary, closeMenu, panelSnapshot, switchHomeAndReopen } from '../page.mjs';
import { resetSpawnLog, setCurrentHome, spawnLog } from '../rpc/handlers.mjs';

export async function scenarioRegisteredOnlyRunning(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ 接入不完整 + DSH 正在运行：修复也要被拦住\x1b[0m');

    const fake = await startFakeDsh();
    const halfHome = join(work, '.dsh-half');
    makeDshHome(halfHome, {
        state: 'registered-only',
        bundleSource,
        recordUrl: `${fake.origin}/?token=e2e-fake-token`,
    });

    try {
        setCurrentHome(halfHome);
        const panel = await switchHomeAndReopen(cdp, halfHome, { expectText: '需先退出' });
        const status = panel.rows[0];

        assert(/需先退出|DSH 运行中/.test(status?.desc ?? ''),
            '状态行点明 DSH 正在运行、要先退出', status?.desc);
        assert(/登记|找不到包|不完整/.test(status?.desc ?? ''),
            '状态行同时说清「接入不完整」', status?.desc);
        check('徽标是「接入不完整」', status?.badge.includes('接入不完整'), true);

        const label = status.buttons.find((b) => !b.disabled && b.label !== '⋯')?.label;
        check('主按钮是「修复接入」', label, '修复接入');

        await closeMenu(cdp);
        await sleep(200);
        resetSpawnLog();
        assert(await clickPrimary(cdp, '修复接入'), '点到「修复接入」');
        await sleep(2500);

        assert(spawnLog.length === 0, '被拦下：没有真的调 pnpm',
            JSON.stringify(spawnLog.map((c) => c.spec?.op)));

        const after = await panelSnapshot(cdp);
        const blockedLabel = after.rows[0].buttons.find((b) => !b.disabled && b.label !== '⋯')?.label;
        check('按钮就地换成「我已退出，继续」', blockedLabel, '我已退出，继续');

        // 点继续 → 应该真的去装（op=add）
        resetSpawnLog();
        assert(await clickPrimary(cdp, '我已退出，继续'), '点到「我已退出，继续」');
        await sleep(3000);
        check('继续之后真的调用 helper 装包', spawnLog.at(-1)?.spec?.op, 'add');
    } finally {
        await fake.close();
    }
}
