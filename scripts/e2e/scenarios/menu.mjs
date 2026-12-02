/**
 * ⋯ 菜单：必须真的弹出来。
 *
 * 这是本仓历史上最贵的一个 bug：状态检测全对，按钮也有反馈，但菜单从不出现。
 * 根因是那次点击继续冒泡到思源 document 层的「点外部关菜单」处理器，
 * 在同一个 tick 里把刚建好的菜单 remove 了。
 *
 * 所以这里的断言不能只看「调用了 open」，必须看菜单在页面上**可见且有尺寸**。
 *
 * 菜单里只放动作：程序路径已经在「DSH 程序」行常驻（见 `executable.mjs`），
 * 不再藏在这一层菜单里。
 */
import { assert, check, sleep } from '../assert.mjs';
import { closeMenu, menuSnapshot, panelSnapshot } from '../page.mjs';

export async function scenarioMenu(cdp, { expectUndoDisabled }) {
    console.log('\n\x1b[1m▸ 点 ⋯：菜单必须真的出现\x1b[0m');
    await closeMenu(cdp);
    const panel = await panelSnapshot(cdp);
    await cdp.clickAt(panel.more.x, panel.more.y);
    await sleep(650);

    const menu = await menuSnapshot(cdp);
    assert(menu.visible, '点 ⋯ 之后菜单是可见的（这是本次修的 bug）', JSON.stringify(menu));
    assert(menu.width > 0 && menu.height > 0, '菜单有实际尺寸',
        `${menu.width}x${menu.height}`);
    check('菜单 data-name', menu.dataName, 'dsh-bootstrap-more');

    const labels = menu.items.filter((item) => !item.separator).map((item) => item.label);
    for (const wanted of ['重新检测', '复制诊断信息', '撤销接入…']) {
        assert(labels.includes(wanted), `菜单里有「${wanted}」`, labels.join(' | '));
    }
    assert(!labels.some((label) => /程序路径|指定 DSH/.test(label)),
        '菜单里不再有程序路径项（它已经常驻在面板上）', labels.join(' | '));

    const undo = menu.items.find((item) => item.label.startsWith('撤销接入'));
    check('撤销项可用性随接入状态变化', undo?.disabled, expectUndoDisabled);
    return menu;
}
