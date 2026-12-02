/**
 * 页面侧操作：观察面板、点按钮、开菜单。
 *
 * 这些函数都通过 CDP 在**真实页面**里求值，所以选择器必须对应思源真实的 DOM，
 * 而不是我们臆想的结构。两处容易踩的：
 *
 *   1. 设置对话框可能叠好几层（前面的场景没关干净），取「最后一个」会读到旧 DOM，
 *      得出自相矛盾的结论（描述是 A、按钮是 B）——统一用 `topDialog` 只取可见的。
 *   2. 宿主的菜单是单例，切场景前要显式 `remove()`，否则会读到上一个场景留下的项。
 */
import { check } from './assert.mjs';
import { sleep } from './assert.mjs';

/** 取最上层「可见」的对话框；都不可见时退回最后一个 */
const TOP_DIALOG_BODY = `
    const all = Array.from(document.querySelectorAll('.b3-dialog'));
    const visible = all.filter((d) => d.offsetParent !== null && !d.classList.contains('fn__none'));
    const dialog = visible[visible.length - 1] ?? all[all.length - 1];
`;

/** 轮询直到页面里出现插件实例 */
export async function waitForSiyuan(cdp) {
    for (let attempt = 0; attempt < 160; attempt++) {
        const ready = await cdp.eval(`
            const app = window.siyuan && window.siyuan.ws && window.siyuan.ws.app;
            return !!(app && Array.isArray(app.plugins) && document.querySelector('.layout__center'));
        `);
        if (ready) {
            const names = await cdp.eval(`
                return (window.siyuan.ws.app.plugins || []).map((p) => p.name);
            `);
            check('思源里已加载霸王龙工具箱', names.includes('siyuan-trex-toolbox'), true,
                `已加载：${names.join(', ')}`);
            return;
        }
        await sleep(250);
    }
    throw new Error('思源前端 40 秒内没就绪（端口对吗？是否已打开工作空间？）');
}

/**
 * 让插件的配置读写落在内存里，绝不碰用户的真实配置。
 *
 * 面板的 `saveConfig` 由插件实例持有，和 `DSH_HOME` 无关 —— 不隔离的话，
 * 夹具改完路径就会写进真实的
 * `data/storage/petal/siyuan-trex-toolbox/dsh-bridge-config.json`。
 * 早期版本漏了这一步，真的把用户的 `dshAppPath` 写坏过。
 *
 * **会在每次 `openPanel` 后重新确认**：思源的 UI 重载（例如刚刚 `pnpm run deploy`
 * 过）会把插件实例换掉，沙箱随之失效 —— 那次就是这样把配置写回去的。
 */
export async function sandboxPluginStorage(cdp) {
    const result = await cdp.eval(`
        const plugin = window.siyuan.ws.app.plugins.find((p) => p.name === 'siyuan-trex-toolbox');
        if (!plugin) return 'no-plugin';

        // 无条件重新装：UI 重载后是全新的插件实例，之前打的标记留在废弃对象上，
        // 查标记会误判成「已经隔离过了」。
        const memory = new Map();
        const saveData = async (name, data) => {
            memory.set(name, JSON.parse(JSON.stringify(data ?? null)));
        };
        const loadData = async (name) => (memory.has(name) ? memory.get(name) : null);
        saveData.__sandboxed = true;
        loadData.__sandboxed = true;
        plugin.saveData = saveData;
        plugin.loadData = loadData;
        plugin.__storageSandboxed = true;
        return 'ok';
    `);
    check('插件配置读写已限制在内存里', result === 'ok', true, `result=${result}`);
}

/** 还原被换掉的存储方法；夹具结束时调用 */
export async function restorePluginStorage(cdp) {
    await cdp.eval(`
        const plugin = window.siyuan.ws.app.plugins.find((p) => p.name === 'siyuan-trex-toolbox');
        if (!plugin || !plugin.__storageSandboxed) return true;
        if (plugin.__originalSaveData) plugin.saveData = plugin.__originalSaveData;
        if (plugin.__originalLoadData) plugin.loadData = plugin.__originalLoadData;
        plugin.__storageSandboxed = false;
        return true;
    `);
}

/**
 * 把面板的运行环境换到夹具上。
 *
 * 三个坑（都在真机上验过）：
 *   - 页面在思源的 origin 上，RPC 在另一个端口 → 同步 XHR 必须走「简单请求」；
 *   - `openSetting()` 会重拉配置，把 `siyuan.config.system.dataDir` 冲成空串，
 *     所以必须在**打开面板之后**再写 dataDir；
 *   - 浏览器模式下 `process` 不存在，要补一个带 `DSH_HOME` 的。
 */
export async function installFixtureEnv(cdp, rpc, home, pluginDir, pluginParent) {
    const installed = await cdp.eval(`
        ${rpc.requireFactorySource}
        return typeof window.__e2eRequire === 'function';
    `);
    check('注入 RPC 版 window.require', installed, true);

    const wired = await cdp.eval(`
        window.__realRequire = window.require;
        window.require = window.__e2eRequire;
        if (!window.process) window.process = { platform: 'win32', env: {} };
        if (!window.process.env) window.process.env = {};
        window.process.env.DSH_HOME = ${JSON.stringify(home)};
        window.siyuan.config.system.dataDir = ${JSON.stringify(pluginParent)};
        const fs = window.require('fs');
        const path = window.require('path');
        const dir = path.join(window.siyuan.config.system.dataDir, 'plugins', 'siyuan-trex-toolbox');
        return { dir, hasBundle: fs.existsSync(path.join(dir, 'dsh-bundle')) };
    `);
    if (wired?.dir !== pluginDir) {
        throw new Error(`夹具没能把 dataDir 指到部署目录：${JSON.stringify(wired)}`);
    }
    check('插件目录里有自带的 dsh-bundle', wired.hasBundle, true);
    check('window.require 与 dataDir 已换成夹具环境', true, true);
}

/** 用插件自己的 openSetting 打开设置，再切到「AI 侧边栏」 */
export async function openPanel(cdp) {
    const opened = await cdp.eval(`
        const plugin = window.siyuan.ws.app.plugins.find((p) => p.name === 'siyuan-trex-toolbox');
        if (!plugin || typeof plugin.openSetting !== 'function') return 'no-openSetting';
        plugin.openSetting();
        return 'ok';
    `);
    check('调用插件的 openSetting 打开设置', opened, 'ok');
    await sleep(1400);

    const switched = await cdp.eval(`
        ${TOP_DIALOG_BODY}
        if (!dialog) return 'no-dialog';
        const tab = Array.from(dialog.querySelectorAll('.config__tab-container button'))
            .find((b) => b.textContent.includes('AI 侧边栏'));
        if (!tab) return 'no-tab';
        tab.click();
        return 'ok';
    `);
    check('切到「AI 侧边栏」', switched, 'ok');
    await sleep(700);
}

/**
 * 关掉现有设置对话框再重开。
 *
 * 面板在 mount 时才探测一次，所以「换完环境后要重开」—— 只点「重新检测」
 * 不够全面（那个按钮在已接入状态下并不存在，它藏在 ⋯ 菜单里）。
 */
export async function reopenPanel(cdp) {
    await cdp.eval(`
        if (Array.isArray(window.siyuan.dialogs)) {
            window.siyuan.dialogs.slice().forEach((d) => {
                try { d.destroy(); } catch { /* 已经关掉 */ }
            });
        }
        return true;
    `);
    await sleep(600);
    await openPanel(cdp);
    // openSetting 会重拉配置；思源的 UI 重载也可能换掉插件实例。
    // 每次重开都补一遍隔离，保证面板接下来的写入不落到真实文件上。
    await sandboxPluginStorage(cdp);
}

/** 面板当前状态：行、徽标、按钮、⋯ 的位置 */
export const panelSnapshot = (cdp) => cdp.eval(`
    ${TOP_DIALOG_BODY}
    if (!dialog) return null;
    const rows = Array.from(dialog.querySelectorAll('.config__item'));
    const more = Array.from(dialog.querySelectorAll('button'))
        .filter((b) => !b.closest('.config__tab-container nav'))
        .find((b) => b.textContent.trim() === '⋯');
    const rect = more ? more.getBoundingClientRect() : null;
    return {
        rows: rows.map((row) => ({
            title: (row.querySelector('.b3-label__text')?.previousElementSibling?.textContent || '').trim(),
            desc: (row.querySelector('.b3-label__text')?.textContent || '').trim(),
            badge: (row.querySelector('span[style*="white-space"]')?.textContent || '').trim(),
            buttons: Array.from(row.querySelectorAll('button')).map((b) => ({
                label: b.textContent.trim(),
                disabled: b.hasAttribute('disabled'),
            })),
        })),
        more: rect ? {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            w: Math.round(rect.width),
            h: Math.round(rect.height),
            dataMenu: more.getAttribute('data-menu'),
        } : null,
        hasAppPath: !!dialog.querySelector('#dsh-app-path'),
    };
`);

/** 「DSH 程序」行显示的路径（只读文本） */
export const readAppPath = (cdp) => cdp.eval(`
    ${TOP_DIALOG_BODY}
    return dialog ? (dialog.querySelector('#dsh-app-path')?.textContent || '').trim() : '';
`);

/** 设定下一次「选择程序…」拿到的答案（`{ canceled, filePaths }`） */
export const answerDialog = (cdp, answer) => cdp.eval(`
    window.__e2eDialogAnswer = ${JSON.stringify(answer)};
    return true;
`);

/** 已经发生过的对话框调用，用来断言通道与载荷 */
export const dialogCalls = (cdp) => cdp.eval('return window.__e2eDialogCalls || [];');

/** 点某一行里的按钮；行内没有这个按钮（或被禁用）时返回 false */
export const clickRowButton = (cdp, rowTitle, label) => cdp.eval(`
    ${TOP_DIALOG_BODY}
    if (!dialog) return false;
    const title = ${JSON.stringify(rowTitle)};
    const row = Array.from(dialog.querySelectorAll('.config__item')).find((r) =>
        (((r.querySelector('.b3-label__text')?.previousElementSibling?.textContent) || '').trim()) === title);
    if (!row) return false;
    const button = Array.from(row.querySelectorAll('button'))
        .find((b) => b.textContent.trim() === ${JSON.stringify(label)});
    if (!button || button.hasAttribute('disabled')) return false;
    button.click();
    return true;
`);

/** 宿主菜单的当前状态 */
export const menuSnapshot = (cdp) => cdp.eval(`
    const menu = window.siyuan.menus.menu;
    const el = menu.element;
    const rect = el.getBoundingClientRect();
    return {
        visible: !el.classList.contains('fn__none'),
        dataName: el.getAttribute('data-name'),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        items: Array.from(el.querySelectorAll('.b3-menu__item'))
            .map((item) => ({
                label: (item.querySelector('.b3-menu__label')?.textContent || '').trim(),
                separator: item.classList.contains('b3-menu__separator'),
                disabled: item.hasAttribute('disabled'),
            }))
            .filter((item) => item.label || item.separator),
    };
`);

/** 关掉宿主的菜单单例（切场景、避免遮挡都要用） */
export async function closeMenu(cdp) {
    await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
}

/**
 * 打开 ⋯ 菜单。
 *
 * 每次都重新取按钮坐标并先关旧菜单：场景之间会改面板布局（展开/收起路径行），
 * 缓存坐标会点到空处 —— 症状是「点了菜单项却什么都没发生」，很容易误判成功能坏了。
 */
export async function openMoreMenu(cdp) {
    await closeMenu(cdp);
    const panel = await panelSnapshot(cdp);
    if (!panel?.more) return null;
    await cdp.clickAt(panel.more.x, panel.more.y);
    await sleep(500);
    return panel;
}

/** 打开 ⋯ 菜单并点某一项；返回是否点到 */
export async function pickMenuItem(cdp, keyword) {
    await openMoreMenu(cdp);
    return clickMenuItem(cdp, keyword);
}

/** 点菜单里文案含 `keyword` 的项 */
export async function clickMenuItem(cdp, keyword) {
    const clicked = await cdp.eval(`
        const items = Array.from(window.siyuan.menus.menu.element.querySelectorAll('.b3-menu__item'));
        const target = items.find((item) => (item.textContent || '').includes(${JSON.stringify(keyword)}));
        if (!target) return false;
        target.click();
        return true;
    `);
    await sleep(500);
    return clicked;
}

/** 点面板里的主按钮（不是 ⋯） */
export async function clickPrimary(cdp, label) {
    return cdp.eval(`
        ${TOP_DIALOG_BODY}
        const target = ${JSON.stringify(label)};
        const button = Array.from(dialog.querySelectorAll('button'))
            .find((b) => b.textContent.trim() === target && b.textContent.trim() !== '⋯');
        if (!button) return false;
        button.click();
        return true;
    `);
}

/**
 * 换到另一个临时 DSH 环境并重开设置面板。
 *
 * 重开而不是点「重新检测」：面板 mount 时必定重新探测一遍，
 * 不会读到上一个场景残留的 state（切 tab 不会触发探测）。
 */
export async function switchHomeAndReopen(cdp, home, { expectText = 'DSH 运行中', attempts = 14 } = {}) {
    await cdp.eval(`
        window.process.env.DSH_HOME = ${JSON.stringify(home)};
        return true;
    `);
    await reopenPanel(cdp);

    // 探测分两拍：同步的 state/drift 先出，异步存活探测后到
    let panel = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
        await sleep(400);
        panel = await panelSnapshot(cdp);
        if ((panel?.rows[0]?.desc ?? '').includes(expectText)) break;
    }
    return panel;
}

/** 确认框（宿主的 `.b3-dialog--open`）里含指定文案的实例 */
export const confirmDialogs = (cdp, marker = '撤销接入 DSH') => cdp.eval(`
    return Array.from(document.querySelectorAll('.b3-dialog--open'))
        .filter((d) => (d.textContent || '').includes(${JSON.stringify(marker)})).length;
`);

/** 点确认框里的某个按钮（按文案正则匹配） */
export const clickInConfirm = (cdp, pattern, marker = '撤销接入 DSH') => cdp.eval(`
    const dialog = Array.from(document.querySelectorAll('.b3-dialog--open'))
        .find((d) => (d.textContent || '').includes(${JSON.stringify(marker)}));
    if (!dialog) return 'no-dialog';
    const button = Array.from(dialog.querySelectorAll('button'))
        .find((b) => ${pattern}.test(b.textContent));
    if (!button) return 'no-button';
    button.click();
    return 'ok';
`);
