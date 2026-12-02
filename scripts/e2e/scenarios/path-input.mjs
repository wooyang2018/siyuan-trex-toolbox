/**
 * 手输 DSH 程序路径。
 *
 * 之前每敲一个键就 `refresh()` 一次，实测一次输入打出 **6000+ 次同步 XHR/IPC**
 * （探测要读 profile、比指纹），输入明显发卡。现在改成停手 350ms 后探测一次。
 *
 * 注意：受控的 `value` 写回在真实按键下没有问题（A→AB→ABC 正常）。
 * 曾经怀疑它打断输入，实测证伪 —— 那是探针自身的 bug，别照着这条去改组件。
 */
import { join } from 'node:path';

import { assert, check, sleep } from '../assert.mjs';
import { makeDshHome } from '../fixtures.mjs';
import { panelSnapshot, pickMenuItem, switchHomeAndReopen } from '../page.mjs';
import { setCurrentHome } from '../rpc/handlers.mjs';

export async function scenarioProgramPathInput(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ 手输程序路径：不逐键重跑探测\x1b[0m');

    const pathHome = join(work, '.dsh-path');
    makeDshHome(pathHome, { state: 'installed', bundleSource, recordUrl: null });

    setCurrentHome(pathHome);
    const panel = await switchHomeAndReopen(cdp, pathHome, { expectText: 'DSH 未运行' });
    assert(panel, '面板已渲染', 'null');

    if (!panel.hasPathInput) {
        assert(await pickMenuItem(cdp, '指定 DSH 程序'), '点到「指定 DSH 程序…」');
        await sleep(500);
    }

    const selector = 'input[placeholder*="DeepSeek Harness.exe"]';
    check('页面里只有一个路径输入框',
        await cdp.eval(`return document.querySelectorAll('${selector}').length;`), 1);

    // 数同步调用：面板的探测最终都落到 window.require 上
    await cdp.eval(`
        window.__rpcCalls = 0;
        const original = window.require;
        window.require = (id) => {
            const mod = original(id);
            if (!mod) return mod;
            const wrapped = {};
            for (const key of Object.keys(mod)) {
                wrapped[key] = (...args) => { window.__rpcCalls++; return mod[key](...args); };
            }
            return wrapped;
        };
        return true;
    `);

    const box = await cdp.eval(`
        const el = document.querySelector('${selector}');
        const rect = el.getBoundingClientRect();
        return { x: rect.left + 20, y: rect.top + rect.height / 2 };
    `);
    await cdp.clickAt(box.x, box.y);
    await sleep(150);
    await cdp.send('Input.dispatchKeyEvent',
        { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    await cdp.send('Input.dispatchKeyEvent',
        { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });

    // 逐字符输入，每键间隔远小于 350ms 的防抖窗口
    const typed = 'D:\\deepseek-harness\\DeepSeek Harness.exe';
    for (const ch of typed) {
        await cdp.send('Input.dispatchKeyEvent', { type: 'char', text: ch });
        await sleep(20);
    }

    const duringTyping = await cdp.eval(`return window.__rpcCalls;`);
    assert(duringTyping < 300, '输入过程中没有逐键跑探测',
        `${typed.length} 个字符期间共 ${duringTyping} 次同步调用`);

    // 停手后应该补一次
    await sleep(1800);
    const afterSettle = await cdp.eval(`return window.__rpcCalls;`);
    assert(afterSettle > duringTyping, '停手后确实补做了一次探测',
        `输入中 ${duringTyping} → 停手后 ${afterSettle}`);

    const finalValue = await cdp.eval(`
        const el = document.querySelector('${selector}');
        return { value: el.value, focused: document.activeElement === el };
    `);
    check('输入的内容完整保留', finalValue.value, typed);
    assert(finalValue.focused, '输入后输入框仍然聚焦', JSON.stringify(finalValue));

    check('面板重新探测之后值仍然是输入的内容',
        await cdp.eval(`return document.querySelector('${selector}').value;`), typed);

    assert(await panelSnapshot(cdp), '改完路径后面板仍然可读');
}
