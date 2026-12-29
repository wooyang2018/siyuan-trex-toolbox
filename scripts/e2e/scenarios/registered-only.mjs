/**
 * `registered-only` + DSH 正在运行。
 *
 * 这一档单独测，是因为「修复接入」和「接入」是两条不同的代码路径。
 * 运行中的宿主会热启用新加入的 bundle，修复直接执行。
 */
import { join } from 'node:path';

import { assert, check, sleep } from '../assert.mjs';
import { makeDshHome, startFakeDsh } from '../fixtures.mjs';
import { clickPrimary, closeMenu, panelSnapshot, switchHomeAndReopen } from '../page.mjs';
import { resetSpawnLog, setCurrentHome, spawnLog } from '../rpc/handlers.mjs';

export async function scenarioRegisteredOnlyRunning(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ 接入不完整 + DSH 正在运行：修复直接执行\x1b[0m');

    const fake = await startFakeDsh();
    const halfHome = join(work, '.dsh-half');
    makeDshHome(halfHome, {
        state: 'registered-only',
        bundleSource,
        recordUrl: `${fake.origin}/?token=e2e-fake-token`,
    });

    try {
        setCurrentHome(halfHome);
        const panel = await switchHomeAndReopen(cdp, halfHome, { expectText: '自动生效' });
        const status = panel.rows[0];

        assert(/DSH 运行中/.test(status?.desc ?? ''),
            '状态行点明 DSH 正在运行', status?.desc);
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

        check('修复直接调用 helper 装包', spawnLog.at(-1)?.spec?.op, 'add');
        const after = await panelSnapshot(cdp);
        assert(after.rows.length > 0, '修复后面板仍在正常渲染');
    } finally {
        await fake.close();
    }
}
