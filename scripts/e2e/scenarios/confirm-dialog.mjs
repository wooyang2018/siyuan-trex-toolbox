/**
 * 确认框挡住重复操作。
 *
 * 撤销是不可逆动作，这里关心两件事：
 *   1. 连点 ⋯ 不会在页面上堆出两个菜单（宿主是同一个单例）；
 *   2. 确认框打开时，任何「再点一次」都不能让它悄悄变成两次执行。
 *
 * 实测到的宿主行为（记录下来，免得以后误以为是本插件的 bug）：
 *   - 再点一次 ⋯ 是开/关切换：第二次会把已打开的菜单关掉，不是再开一个；
 *   - 确认框开着时点别处，宿主的 confirm 会把确认框关掉（等于取消），
 *     所以这不可能是「误确认」，只会是「白点一次」——安全但丢意图。
 */
import { join } from 'node:path';

import { assert, check, sleep } from '../assert.mjs';
import { makeDshHome, writeBundleSource } from '../fixtures.mjs';
import {
    clickInConfirm, closeMenu, confirmDialogs, menuSnapshot,
    panelSnapshot, pickMenuItem, switchHomeAndReopen,
} from '../page.mjs';
import { resetSpawnLog, setCurrentHome, spawnLog } from '../rpc/handlers.mjs';

export async function scenarioConfirmDialogSafety(cdp, { work }) {
    console.log('\n\x1b[1m▸ 确认框挡住重复操作\x1b[0m');

    // DSH 已退出 + 已安装，撤销才是可执行的。
    // 用一份全新的 bundle 源，避免前面场景改过的内容让它显示「有更新」。
    const freshSource = writeBundleSource(join(work, 'bundle-for-confirm'), { version: '2.0.0' });
    const closedHome = join(work, '.dsh-closed');
    makeDshHome(closedHome, { state: 'installed', bundleSource: freshSource, recordUrl: null });

    setCurrentHome(closedHome);
    const panel = await switchHomeAndReopen(cdp, closedHome, { expectText: 'DSH 未运行' });
    assert(/已接入|bundle/.test(panel?.rows[0]?.desc ?? ''),
        '环境是「已安装 + DSH 未运行」', panel?.rows[0]?.desc);

    // 连点两次 ⋯：宿主的菜单单例同一时刻只能有一个
    await closeMenu(cdp);
    const more = panel.more;
    await cdp.clickAt(more.x, more.y);
    await sleep(400);
    const firstOpen = await menuSnapshot(cdp);
    assert(firstOpen.visible, '第一次点 ⋯ 打开菜单', JSON.stringify(firstOpen));

    await cdp.clickAt(more.x, more.y);
    await sleep(400);
    const secondOpen = await menuSnapshot(cdp);
    const menusOnPage = await cdp.eval(`
        return Array.from(document.querySelectorAll('.b3-menu'))
            .filter((m) => !m.classList.contains('fn__none')).length;
    `);
    // 第二次是开/关切换：要么还开着、要么被关掉，但绝不能变成两个
    assert(menusOnPage <= 1, '页面上不会同时出现两个菜单', `实到 ${menusOnPage} 个`);
    check('第二次点击不会让菜单变成「可见但空」',
        secondOpen.visible ? secondOpen.items.length > 0 : true, true);

    // 打开撤销确认框
    resetSpawnLog();
    assert(await pickMenuItem(cdp, '撤销接入'), '点到「撤销接入…」');
    await sleep(700);

    check('确认框只出现一个', await confirmDialogs(cdp), 1);
    assert(spawnLog.length === 0, '确认之前一次都没有真的执行',
        JSON.stringify(spawnLog.map((c) => c.spec?.op)));

    // 确认框开着时去点 ⋯：不管宿主管不管，都不能变成「执行了两次」
    await cdp.clickAt(more.x, more.y);
    await sleep(600);
    assert(spawnLog.length === 0, '点别处不会导致撤销被执行',
        JSON.stringify(spawnLog.map((c) => c.spec?.op)));

    // 把可能残留的对话框收干净，再走一遍完整确认
    await cdp.eval(`
        window.siyuan.menus.menu.remove();
        if (Array.isArray(window.siyuan.dialogs)) {
            window.siyuan.dialogs.slice().forEach((d) => {
                if ((d.element?.textContent || '').includes('撤销接入 DSH')) {
                    try { d.destroy(); } catch { /* 已关闭 */ }
                }
            });
        }
        return true;
    `);
    await sleep(500);

    // 先取消：不应执行
    resetSpawnLog();
    assert(await pickMenuItem(cdp, '撤销接入'), '再次打开撤销确认');
    await sleep(600);
    const buttons = await cdp.eval(`
        const d = Array.from(document.querySelectorAll('.b3-dialog--open'))
            .find((x) => (x.textContent || '').includes('撤销接入 DSH'));
        return d ? Array.from(d.querySelectorAll('button')).map((b) => b.textContent.trim()) : [];
    `);
    assert(buttons.length >= 2, '确认框里同时有确认与取消', buttons.join(' | '));

    check('点「取消」', await clickInConfirm(cdp, /取消/), 'ok');
    await sleep(900);
    assert(spawnLog.length === 0, '点「取消」后没有执行任何动作',
        JSON.stringify(spawnLog.map((c) => c.spec?.op)));

    // 再确认：只执行一次
    assert(await pickMenuItem(cdp, '撤销接入'), '第三次打开撤销确认');
    await sleep(600);
    await clickInConfirm(cdp, /确定|确认/);
    await sleep(2500);
    const removeCalls = spawnLog.filter((c) => c.spec?.op === 'remove').length;
    check('确认之后只执行了一次撤销', removeCalls, 1);
}
