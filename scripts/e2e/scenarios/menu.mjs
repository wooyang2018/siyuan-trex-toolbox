/**
 * ⋯ 菜单：必须真的弹出来。
 *
 * 这是本仓历史上最贵的一个 bug：状态检测全对，按钮也有反馈，但菜单从不出现。
 * 根因是那次点击继续冒泡到思源 document 层的「点外部关菜单」处理器，
 * 在同一个 tick 里把刚建好的菜单 remove 了。
 *
 * 所以这里的断言不能只看「调用了 open」，必须看菜单在页面上**可见且有尺寸**。
 */
import { assert, check, sleep } from '../assert.mjs';
import { closeMenu, menuSnapshot, panelSnapshot, pickMenuItem } from '../page.mjs';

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
    // 路径行已展开时这一项会变成「收起程序路径」，两种文案都算正确
    assert(labels.some((label) => /^(指定 DSH 程序|收起程序路径)/.test(label)),
        '菜单里有指定/收起程序路径', labels.join(' | '));

    const undo = menu.items.find((item) => item.label.startsWith('撤销接入'));
    check('撤销项可用性随接入状态变化', undo?.disabled, expectUndoDisabled);
    return menu;
}

/**
 * 「指定 DSH 程序…」真的会展开路径行。
 *
 * 每个场景自己负责把菜单打开 —— 不依赖上一个场景遗留下来的菜单状态
 * （旧实现靠「切换顺序」隐式保证，重排一次就全红）。
 */
export async function scenarioPathRow(cdp) {
    console.log('\n\x1b[1m▸ 「指定 DSH 程序…」真的会展开路径行\x1b[0m');
    const before = await panelSnapshot(cdp);

    // 已经展开时先收起，才能验证「点了会展开」这个方向
    if (before.hasPathInput) {
        assert(await pickMenuItem(cdp, '收起程序路径'), '点到「收起程序路径」');
        await panelSnapshot(cdp);
    }
    const collapsed = await panelSnapshot(cdp);
    assert(!collapsed.hasPathInput, '先收起路径行（为验证展开做准备）');

    assert(await pickMenuItem(cdp, '指定 DSH 程序'), '点到「指定 DSH 程序…」');
    const after = await panelSnapshot(cdp);
    assert(!collapsed.hasPathInput && after.hasPathInput, '路径输入行由隐藏变为可见',
        `before=${collapsed.hasPathInput} after=${after.hasPathInput}`);
    assert(after.rows.some((row) => row.title === 'DSH 程序'), '出现「DSH 程序」行',
        after.rows.map((r) => r.title).join(' | '));
}
