/**
 * 「DSH 程序」行：常驻、只读、路径只能来自系统文件选择器。
 *
 * 三条约束对应三次真实取舍：
 *   1. **行必须常驻**。它曾经折叠在 ⋯ 菜单里，用户找不到「指定 DSH 程序」；
 *   2. **不允许编辑**。手填要求用户自己拼绝对路径，macOS 上还得摸到
 *      `Contents/MacOS/` 下面 —— 所以输入框整个去掉，路径只能由对话框给出；
 *   3. **macOS 的对话框不能带 filters**。带了 `.app` 会被过滤成不可选，
 *      而那正是 mac 用户唯一会选的东西。
 *
 * 这里替掉的是原来的「手输不逐键探测」场景：输入框没了，那个 bug 的载体也就不存在了。
 * 现在守的是「选中之后真的用了对话框返回的路径、载荷参数对、取消不动、能退回自动探测」。
 */
import { join } from 'node:path';

import { assert, check, sleep } from '../assert.mjs';
import { makeDshHome } from '../fixtures.mjs';
import {
    answerDialog, clickRowButton, dialogCalls, panelSnapshot, readAppPath, switchHomeAndReopen,
} from '../page.mjs';
import { setCurrentHome } from '../rpc/handlers.mjs';

const WIN_PICK = 'D:\\fixtures\\DeepSeek Harness.exe';
const MAC_PICK = '/Applications/DeepSeek Harness.app';

/**
 * 等按钮回到可点状态再点。
 *
 * 「选择程序…」在执行期间文案会变成「选择中…」且被禁用；上一轮还没收尾时直接点
 * 会点空，表现成随机的红 —— 不是功能坏了，是测试抢跑。
 */
async function clickWhenReady(cdp, label, { attempts = 12 } = {}) {
    for (let attempt = 0; attempt < attempts; attempt++) {
        if (await clickRowButton(cdp, 'DSH 程序', label)) return true;
        await sleep(200);
    }
    return false;
}

/** 轮询到行内路径变成期望值（探测是异步的，等它落定再断言） */
async function waitForPath(cdp, expected, { attempts = 15 } = {}) {
    let last = '';
    for (let attempt = 0; attempt < attempts; attempt++) {
        last = await readAppPath(cdp);
        if (last === expected) return last;
        await sleep(200);
    }
    return last;
}

export async function scenarioExecutableRow(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ 「DSH 程序」行常驻，路径只来自系统文件选择器\x1b[0m');

    const pathHome = join(work, '.dsh-path');
    makeDshHome(pathHome, { state: 'installed', bundleSource, recordUrl: null });

    setCurrentHome(pathHome);
    const panel = await switchHomeAndReopen(cdp, pathHome, { expectText: 'DSH 未运行' });
    assert(panel, '面板已渲染', 'null');

    assert(panel.hasAppPath, '不点菜单就能看到「DSH 程序」行');
    check('页面里只有一个程序行',
        await cdp.eval(`return document.querySelectorAll('#dsh-app-path').length;`), 1);
    check('程序行是只读的（没有可编辑控件）', await cdp.eval(`
        const el = document.querySelector('#dsh-app-path');
        if (!el) return 'missing';
        return el.tagName + ':' + (el.closest('input,textarea,[contenteditable="true"]') ? 'editable' : 'readonly');
    `), 'CODE:readonly');

    // ── Windows：对话框返回 exe 绝对路径 ──
    await cdp.eval(`window.process.platform = 'win32'; return true;`);
    await answerDialog(cdp, { canceled: false, filePaths: [WIN_PICK] });
    assert(await clickWhenReady(cdp, '选择程序…'), '点到「选择程序…」');

    check('行内显示选中的路径', await waitForPath(cdp, WIN_PICK), WIN_PICK);
    const winCall = (await dialogCalls(cdp)).at(-1);
    check('走的是宿主的通用通道', winCall?.channel, 'siyuan-get');
    check('载荷要求打开对话框', winCall?.payload?.cmd, 'showOpenDialog');
    check('Windows 默认过滤 exe', winCall?.payload?.filters?.[0]?.extensions, ['exe']);
    check('只允许选文件', winCall?.payload?.properties?.includes('openFile'), true);

    // ── 取消：什么都不改 ──
    await answerDialog(cdp, { canceled: true, filePaths: [] });
    assert(await clickWhenReady(cdp, '选择程序…'), '再点一次「选择程序…」');
    await sleep(700);
    check('取消不改路径', await readAppPath(cdp), WIN_PICK);

    // ── macOS：.app 可选中，且不传 filters ──
    await cdp.eval(`window.process.platform = 'darwin'; return true;`);
    await answerDialog(cdp, { canceled: false, filePaths: [MAC_PICK] });
    assert(await clickWhenReady(cdp, '选择程序…'), 'macOS 下点「选择程序…」');

    check('mac 的 .app 原样显示（展开在探测侧）', await waitForPath(cdp, MAC_PICK), MAC_PICK);
    const macCall = (await dialogCalls(cdp)).at(-1);
    check('macOS 不传 filters（否则 .app 选不中）', macCall?.payload?.filters, undefined);

    // ── 退回自动探测 ──
    await cdp.eval(`window.process.platform = 'win32'; return true;`);
    assert(await clickWhenReady(cdp, '使用自动探测'), '点到「使用自动探测」');
    await sleep(900);
    const afterReset = await readAppPath(cdp);
    assert(!afterReset.includes('.app') && afterReset !== MAC_PICK,
        '手选的 .app 被清掉，回落到自动探测', afterReset);

    assert(await panelSnapshot(cdp), '改完程序之后面板仍然可读');
}
