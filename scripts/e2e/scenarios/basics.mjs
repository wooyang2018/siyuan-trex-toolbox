/**
 * 基础结构场景：面板长什么样、状态行有没有堆细节、⋯ 能不能点。
 *
 * 这一组不依赖具体接入状态，所以放在最前面跑。它守的是「界面别退化回
 * 一行一个事实」这条设计约束。
 */
import { assert, check } from '../assert.mjs';
import { panelSnapshot } from '../page.mjs';

export async function scenarioBasics(cdp) {
    console.log('\n\x1b[1m▸ 面板结构与状态行\x1b[0m');
    const panel = await panelSnapshot(cdp);
    assert(panel, '设置对话框已渲染');

    assert(panel.rows.length <= 3, '接入区没有回到「一行一个事实」',
        `实际 ${panel.rows.length} 行：${panel.rows.map((r) => r.title).join(' | ')}`);

    const status = panel.rows[0];
    assert(status?.title === 'DSH 接入', '首行是「DSH 接入」', status?.title);
    assert(!/link:|node_modules|个文件/.test(status?.desc ?? ''),
        '状态行不堆依赖串 / 路径 / 文件数', status?.desc);
    assert((status?.desc ?? '').split('·').length <= 4, '状态行不超过三段',
        status?.desc);

    assert(panel.more && panel.more.w > 0 && panel.more.h > 0,
        '⋯ 按钮有实际尺寸（菜单定位的前提）', JSON.stringify(panel.more));
    check('⋯ 带宿主豁免标记 data-menu', panel.more?.dataMenu, 'true');
    return panel;
}
