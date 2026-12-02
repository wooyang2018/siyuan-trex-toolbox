/**
 * 撤销接入：确认框、包名、以及撤销后状态的回落。
 *
 * 断言的重点都在「真的发生了什么」而不是「提示文字对不对」：
 * helper 收到的 spec 里 `op` 与 `packageName` 是否正确、profile 里的注册有没有被摘掉。
 */
import { assert, check, sleep } from '../assert.mjs';
import { BUNDLE, bundled, readManifest } from '../fixtures.mjs';
import { clickInConfirm, closeMenu, panelSnapshot, pickMenuItem } from '../page.mjs';
import { resetSpawnLog, spawnLog } from '../rpc/handlers.mjs';
import { scenarioMenu } from './menu.mjs';

export async function scenarioRevoke(cdp, home) {
    console.log('\n\x1b[1m▸ 「撤销接入…」走确认框并交给 pnpm 包名\x1b[0m');

    // 自己把菜单打开，不依赖上一个场景的遗留状态
    resetSpawnLog();
    assert(await pickMenuItem(cdp, '撤销接入'), '点到「撤销接入…」');
    await sleep(700);

    const dialog = await cdp.eval(`
        const d = Array.from(document.querySelectorAll('.b3-dialog--open'))
            .find((x) => (x.textContent || '').includes('撤销接入 DSH'));
        return {
            shown: !!d,
            text: d ? (d.querySelector('.b3-dialog__content')?.textContent || '').slice(0, 120) : null,
        };
    `);
    assert(dialog.shown, '弹出二次确认框（不是直接执行）', JSON.stringify(dialog));
    assert(/checkout/.test(dialog.text ?? ''), '确认框说明了不会动用户自己的 checkout',
        dialog.text);

    check('确认框里能点确认', await clickInConfirm(cdp, /确定|确认/), 'ok');
    await sleep(1500);

    const spec = spawnLog.at(-1)?.spec ?? null;
    assert(spec, '撤销时调用了 DSH helper', JSON.stringify(spawnLog.map((c) => c.spec?.op)));
    check('撤销用 op=remove', spec?.op, 'remove');
    check('交给 pnpm 的是包名而不是路径', spec?.packageName, BUNDLE);

    const manifest = readManifest(home);
    assert(!bundled(manifest).includes(BUNDLE), 'profile 里已经注销这个 bundle',
        bundled(manifest).join(', '));
}

/** 撤销之后再看一次：状态应回到「未接入」，撤销项应变灰 */
export async function scenarioAfterRevoke(cdp) {
    console.log('\n\x1b[1m▸ 撤销之后状态确实变了\x1b[0m');
    await closeMenu(cdp);
    const finalPanel = await panelSnapshot(cdp);
    assert(finalPanel.rows[0]?.desc.includes('尚未接入') || finalPanel.rows[0]?.badge.includes('未接入'),
        '状态行变成「未接入」',
        `${finalPanel.rows[0]?.badge} / ${finalPanel.rows[0]?.desc}`);
    const finalMenu = await scenarioMenu(cdp, { expectUndoDisabled: true });
    assert(finalMenu.items.some((item) => item.label.startsWith('撤销接入') && item.disabled),
        '未接入时撤销项是灰的');
}

/** 「重新检测」与「复制诊断信息」点了不出事 */
export async function scenarioRefresh(cdp) {
    console.log('\n\x1b[1m▸「重新检测」与「复制诊断信息」点了不出事\x1b[0m');
    assert(await pickMenuItem(cdp, '重新检测'), '点到「重新检测」');
    await sleep(800);

    const afterRefresh = await panelSnapshot(cdp);
    assert(afterRefresh.rows.length > 0, '重新检测后面板仍在正常渲染',
        `${afterRefresh.rows.length} 行`);
    assert((afterRefresh.rows[0]?.desc ?? '').length > 0, '状态行仍有说明文字',
        afterRefresh.rows[0]?.desc);

    assert(await pickMenuItem(cdp, '复制诊断信息'), '点到「复制诊断信息」');
    await sleep(600);
    assert((await panelSnapshot(cdp)).rows.length > 0, '复制诊断信息后面板仍可交互');
}
