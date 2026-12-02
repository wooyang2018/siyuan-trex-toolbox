/**
 * 「AI 侧边栏」设置页的端到端验收。
 *
 * 为什么不在浏览器里点着测：面板靠 `window.require('fs'…)` 判断接入状态，普通
 * 浏览器标签页没有 Node，只会显示「无法检测」，测不出真问题。而只套一层 DOM 替身，
 * 又会漏掉 SiYuan 前端真实的菜单生命周期 —— 「状态都对、⋯ 点了没反应」正是这样漏出去的。
 *
 * 做法：本机 Chrome 的 headless 模式（CDP）加载**正在运行的思源**，拿到真实的插件实例与
 * 真实的 SiYuan 前端（含它自己的菜单单例与「点外部关菜单」逻辑）；同时把
 * `window.require` 接到一个隔离的**临时 DSH_HOME** 上，所以接入状态是真读文件得出的，
 * 而 `~/.dsh` 与真机 profile 一个字节都不会动。
 *
 * 不弹可见窗口、不抢焦点、不用 computer use。
 *
 * 用法：
 *   pnpm run e2e:ui                     默认连 127.0.0.1:6806
 *   pnpm run e2e:ui -- --keep           保留截图与临时目录
 *   pnpm run e2e:ui -- --port 6807
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Cdp, pickPageTarget } from './cdp.mjs';
import { makeDshHome, readManifest, bundled, writeBundleSource, startFakeDsh, BUNDLE } from './fixtures.mjs';
import { startRpcServer, spawnLog, resetSpawnLog, setCurrentHome } from './rpc-server.mjs';

// =====================================================================
// 参数
// =====================================================================

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};
const SY_PORT = flag('port', '6806');
const DEBUG_PORT = Number(flag('debug-port', '0'));
const KEEP = argv.includes('--keep');
const OUT_DIR = join(process.cwd(), 'tmp', 'e2e');
/** 部署目录的上一级；浏览器模式下 siyuan.config.system.dataDir 为空，夹具用它兜底 */
const PLUGIN_PARENT = flag('data-dir', 'E:\\Document\\SiYuan\\data');

/**
 * 用 Chrome 而不是 Edge：这台机器上 Edge 是日常在用的浏览器，绝不能因为夹具
 * 去结束它（按进程名 kill 会连用户开着的窗口一起关掉）。Chrome 只由夹具使用。
 */
const CHROME_CANDIDATES = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
];

// =====================================================================
// 断言
// =====================================================================

let checks = 0;
let failures = 0;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function check(label, actual, expected) {
    checks++;
    if (JSON.stringify(actual) === JSON.stringify(expected)) {
        console.log(`  \x1b[32m✓\x1b[0m ${label}`);
        return true;
    }
    failures++;
    console.log(`  \x1b[31m✗ ${label}\x1b[0m`);
    console.log(`      期望: ${JSON.stringify(expected)}`);
    console.log(`      实际: ${JSON.stringify(actual)}`);
    return false;
}

function assert(condition, label, detail) {
    checks++;
    if (condition) {
        console.log(`  \x1b[32m✓\x1b[0m ${label}`);
        return true;
    }
    failures++;
    console.log(`  \x1b[31m✗ ${label}\x1b[0m`);
    if (detail !== undefined) console.log(`      ${detail}`);
    return false;
}

// =====================================================================
// 页面侧操作
// =====================================================================

/** 轮询直到页面里出现插件实例 */
async function waitForSiyuan(cdp) {
    for (let attempt = 0; attempt < 160; attempt++) {
        const ready = await cdp.eval(`
            const app = window.siyuan && window.siyuan.ws && window.siyuan.ws.app;
            return !!(app && Array.isArray(app.plugins) && document.querySelector('.layout__center'));
        `);
        if (ready) {
            const names = await cdp.eval(`
                return (window.siyuan.ws.app.plugins || []).map((p) => p.name);
            `);
            assert(names.includes('siyuan-trex-toolbox'), '思源里已加载霸王龙工具箱',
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
 * 为什么必须做：面板的 `saveConfig` 是插件实例持有的，和 `DSH_HOME` 无关 ——
 * 夹具改完路径就会写进真实的
 * `data/storage/petal/siyuan-trex-toolbox/dsh-bridge-config.json`。
 * 早期版本漏了这一步，真的把用户的 `dshAppPath` 写坏过。
 */
async function sandboxPluginStorage(cdp) {
    const result = await cdp.eval(`
        const plugin = window.siyuan.ws.app.plugins.find((p) => p.name === 'siyuan-trex-toolbox');
        if (!plugin) return 'no-plugin';
        if (plugin.__storageSandboxed) return 'already';

        // 先把现有的写法记下来，退出时还原（同一次会话里不该留下痕迹）
        plugin.__originalSaveData = plugin.saveData;
        plugin.__originalLoadData = plugin.loadData;

        const memory = new Map();
        plugin.saveData = async (name, data) => {
            memory.set(name, JSON.parse(JSON.stringify(data ?? null)));
        };
        plugin.loadData = async (name) => (memory.has(name) ? memory.get(name) : null);
        plugin.__storageSandboxed = true;
        return 'ok';
    `);
    check('插件配置读写已限制在内存里', result, 'ok');
}

/** 把插件被换掉的存储方法还原（夹具结束时调用，避免影响同一页面里的其它插件行为） */
async function restorePluginStorage(cdp) {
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
 * 两个坑（都在真机上验过）：
 *   - 页面在思源的 origin 上，RPC 在另一个端口 → 同步 XHR 必须走「简单请求」；
 *   - `openSetting()` 会重新拉一次配置，把 `siyuan.config.system.dataDir` 冲成空串。
 *     所以必须在**打开面板之后**再写 dataDir，否则面板拿到的还是空值。
 */
async function installFixtureEnv(cdp, rpc, home, pluginDir) {
    // requireFactorySource 是一段立即执行的函数表达式，本身不返回值；
    // eval 会把它包进函数体，所以这里补一个 return 才有结果可断言。
    const installed = await cdp.eval(`
        ${rpc.requireFactorySource}
        return typeof window.__e2eRequire === 'function';
    `);
    assert(installed, '注入 RPC 版 window.require');

    const wired = await cdp.eval(`
        window.__realRequire = window.require;
        window.require = window.__e2eRequire;
        if (!window.process) window.process = { platform: 'win32', env: {} };
        if (!window.process.env) window.process.env = {};
        window.process.env.DSH_HOME = ${JSON.stringify(home)};
        window.siyuan.config.system.dataDir = ${JSON.stringify(PLUGIN_PARENT)};
        const fs = window.require('fs');
        const path = window.require('path');
        const dir = path.join(window.siyuan.config.system.dataDir, 'plugins', 'siyuan-trex-toolbox');
        return { dir, hasBundle: fs.existsSync(path.join(dir, 'dsh-bundle')) };
    `);
    if (wired?.dir !== pluginDir) {
        throw new Error(`夹具没能把 dataDir 指到部署目录：${JSON.stringify(wired)}`);
    }
    assert(wired.hasBundle, '插件目录里有自带的 dsh-bundle', JSON.stringify(wired));
    check('window.require 与 dataDir 已换成夹具环境', true, true);
}

/** 打开设置并切到「AI 侧边栏」，再把面板重新挂一次以读到新环境 */
async function openPanel(cdp) {
    const opened = await cdp.eval(`
        const plugin = window.siyuan.ws.app.plugins.find((p) => p.name === 'siyuan-trex-toolbox');
        if (!plugin || typeof plugin.openSetting !== 'function') return 'no-openSetting';
        plugin.openSetting();
        return 'ok';
    `);
    check('调用插件的 openSetting 打开设置', opened, 'ok');
    await sleep(1400);

    const switched = await cdp.eval(`
        const dialog = (() => {
                            const all = Array.from(document.querySelectorAll('.b3-dialog'));
                            const visible = all.filter((d) => d.offsetParent !== null && !d.classList.contains('fn__none'));
                            return visible[visible.length - 1] ?? all[all.length - 1];
                        })();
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

const panelSnapshot = (cdp) => cdp.eval(`
    // 设置对话框可能因为前面的场景叠了好几层：只取最上面那个「可见」的，
    // 否则会读到旧对话框的 DOM，得出自相矛盾的结论（描述是 A、按钮是 B）。
    const dialogs = Array.from(document.querySelectorAll('.b3-dialog'));
    const dialog = dialogs.filter((d) => d.offsetParent !== null && !d.classList.contains('fn__none')).pop()
        ?? dialogs.pop();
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
        hasPathInput: !!dialog.querySelector('input[placeholder*="DeepSeek Harness.exe"]'),
    };
`);

const menuSnapshot = (cdp) => cdp.eval(`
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

// =====================================================================
// 场景
// =====================================================================

async function scenarioBasics(cdp) {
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

async function scenarioMenu(cdp, { expectUndoDisabled }) {
    console.log('\n\x1b[1m▸ 点 ⋯：菜单必须真的出现\x1b[0m');
    await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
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

async function clickMenuItem(cdp, keyword) {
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

async function scenarioPathRow(cdp) {
    console.log('\n\x1b[1m▸ 「指定 DSH 程序…」真的会展开路径行\x1b[0m');
    const before = await panelSnapshot(cdp);
    // 已经展开时先收起，才能验证「点了会展开」这个方向
    if (before.hasPathInput) {
        await clickMenuItem(cdp, '收起程序路径');
        await panelSnapshot(cdp);
    }
    const collapsed = await panelSnapshot(cdp);
    assert(!collapsed.hasPathInput, '先收起路径行（为验证展开做准备）');

    const clicked = await clickMenuItem(cdp, '指定 DSH 程序');
    assert(clicked, '点到「指定 DSH 程序…」');
    const after = await panelSnapshot(cdp);
    assert(!collapsed.hasPathInput && after.hasPathInput, '路径输入行由隐藏变为可见',
        `before=${collapsed.hasPathInput} after=${after.hasPathInput}`);
    assert(after.rows.some((row) => row.title === 'DSH 程序'), '出现「DSH 程序」行',
        after.rows.map((r) => r.title).join(' | '));
}

async function scenarioRevoke(cdp, home) {
    console.log('\n\x1b[1m▸ 「撤销接入…」走确认框并交给 pnpm 包名\x1b[0m');
    await cdp.eval(`
        window.siyuan.menus.menu.remove();
        // 统计 confirm 是否被调用（宿主的 confirm 是自定义对话框）
        window.__dialogBefore = document.querySelectorAll('.b3-dialog--open').length;
        return true;
    `);

    const panel = await panelSnapshot(cdp);
    await cdp.clickAt(panel.more.x, panel.more.y);
    await sleep(600);
    resetSpawnLog();
    const clicked = await clickMenuItem(cdp, '撤销接入');
    assert(clicked, '点到「撤销接入…」');
    await sleep(700);

    const dialog = await cdp.eval(`
        const dialogs = Array.from(document.querySelectorAll('.b3-dialog--open'));
        const confirmDialog = dialogs.find((d) => (d.textContent || '').includes('撤销接入 DSH'));
        return {
            shown: !!confirmDialog,
            text: confirmDialog ? (confirmDialog.querySelector('.b3-dialog__content')?.textContent || '').slice(0, 120) : null,
        };
    `);
    assert(dialog.shown, '弹出二次确认框（不是直接执行）', JSON.stringify(dialog));
    assert(/checkout/.test(dialog.text ?? ''), '确认框说明了不会动用户自己的 checkout',
        dialog.text);

    // 确认执行
    const confirmed = await cdp.eval(`
        const dialogs = Array.from(document.querySelectorAll('.b3-dialog--open'));
        const confirmDialog = dialogs.find((d) => (d.textContent || '').includes('撤销接入 DSH'));
        if (!confirmDialog) return 'no-dialog';
        const button = Array.from(confirmDialog.querySelectorAll('button'))
            .find((b) => /确定|确认/.test(b.textContent));
        if (!button) return 'no-button';
        button.click();
        return 'ok';
    `);
    check('确认框里能点确认', confirmed, 'ok');
    await sleep(1500);

    const spec = spawnLog.at(-1)?.spec ?? null;
    assert(spec, '撤销时调用了 DSH helper', JSON.stringify(spawnLog.map((c) => c.spec?.op)));
    check('撤销用 op=remove', spec?.op, 'remove');
    check('交给 pnpm 的是包名而不是路径', spec?.packageName, BUNDLE);

    const manifest = readManifest(home);
    assert(!bundled(manifest).includes(BUNDLE), 'profile 里已经注销这个 bundle',
        bundled(manifest).join(', '));

    return { manifest };
}

/** profile 里实际能解析到的那份 bundle 的版本号 */
function readInstalledVersion(home) {
    try {
        const file = join(home, 'profiles', 'desktop', 'node_modules', BUNDLE, 'package.json');
        return JSON.parse(readFileSync(file, 'utf8')).version ?? null;
    } catch {
        return null;
    }
}

/**
 * 换到另一个临时 DSH 环境并重开设置面板。
 *
 * 重开而不是点「重新检测」：面板 mount 时必定重新探测一遍，
 * 不会读到上一个场景残留的 state（切 tab 不会触发探测）。
 */
async function switchHomeAndReopen(cdp, home, { expectText = 'DSH 运行中', attempts = 14 } = {}) {
    // Node 侧的假 pnpm 也要跟着换 home，否则 add/remove 会作用在上一个环境上
    setCurrentHome(home);
    await cdp.eval(`
        window.process.env.DSH_HOME = ${JSON.stringify(home)};
        if (Array.isArray(window.siyuan.dialogs)) {
            window.siyuan.dialogs.slice().forEach((d) => {
                try { d.destroy(); } catch { /* 已经关掉 */ }
            });
        }
        return true;
    `);
    await sleep(700);
    await openPanel(cdp);

    // 探测分两拍：同步的 state/drift 先出，异步存活探测后到
    let panel = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
        await sleep(400);
        panel = await panelSnapshot(cdp);
        if ((panel?.rows[0]?.desc ?? '').includes(expectText)) break;
    }
    return panel;
}

/** 点面板里的主按钮（不是 ⋯），返回是否点到 */
async function clickPrimary(cdp, label) {
    return cdp.eval(`
        const dialog = (() => {
                        const all = Array.from(document.querySelectorAll('.b3-dialog'));
                        const visible = all.filter((d) => d.offsetParent !== null && !d.classList.contains('fn__none'));
                        return visible[visible.length - 1] ?? all[all.length - 1];
                    })();
        const target = ${JSON.stringify(label)};
        const button = Array.from(dialog.querySelectorAll('button'))
            .find((b) => b.textContent.trim() === target && b.textContent.trim() !== '⋯');
        if (!button) return false;
        button.click();
        return true;
    `);
}

/**
 * registered-only + DSH 正在运行。
 *
 * 这一档之前没覆盖：状态行要报「接入不完整」，主按钮是「修复接入」，
 * 而修复同样是写 profile 的动作，DSH 在跑时必须被拦。
 */
async function scenarioRegisteredOnlyRunning(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ 接入不完整 + DSH 正在运行：修复也要被拦住\x1b[0m');

    const fake = await startFakeDsh();
    const halfHome = join(work, '.dsh-half');
    makeDshHome(halfHome, {
        state: 'registered-only',
        bundleSource,
        recordUrl: `${fake.origin}/?token=e2e-fake-token`,
    });

    try {
        const panel = await switchHomeAndReopen(cdp, halfHome, { expectText: '需先退出' });
        const status = panel.rows[0];

        assert(/需先退出|DSH 运行中/.test(status?.desc ?? ''),
            '状态行点明 DSH 正在运行、要先退出', status?.desc);
        assert(/登记|找不到包|不完整/.test(status?.desc ?? ''),
            '状态行同时说清「接入不完整」', status?.desc);
        check('徽标是「接入不完整」', status?.badge.includes('接入不完整'), true);

        const label = status.buttons.find((b) => !b.disabled && b.label !== '⋯')?.label;
        check('主按钮是「修复接入」', label, '修复接入');

        await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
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

/**
 * 确认框打开时重复操作。
 *
 * 撤销是不可逆动作，这里关心两件事：
 *   1. 连点 ⋯ 不会在页面上堆出两个菜单（宿主是同一个单例）；
 *   2. 确认框打开时，任何「再点一次」都不能让它悄悄变成两次执行。
 *
 * 实测到的宿主行为（记录下来，免得以后误以为是自己写的 bug）：
 *   - 再点一次 ⋯ 是开/关切换：第二次会把已打开的菜单关掉，不是再开一个；
 *   - 确认框开着时点别处，宿主的 confirm 会把确认框关掉（等于取消），
 *     所以这不可能是「误确认」，只会是「白点一次」——安全但丢意图。
 */
async function scenarioConfirmDialogSafety(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ 确认框挡住重复操作\x1b[0m');

    // DSH 已退出 + 已安装，撤销才是可执行的。
    // 用一份全新的 bundle 源，避免前面场景改过的内容让它显示「有更新」。
    const freshSource = writeBundleSource(join(work, 'bundle-for-confirm'), { version: '2.0.0' });
    const closedHome = join(work, '.dsh-closed');
    makeDshHome(closedHome, { state: 'installed', bundleSource: freshSource, recordUrl: null });

    const panel = await switchHomeAndReopen(cdp, closedHome, { expectText: 'DSH 未运行' });
    assert(/已接入|bundle/.test(panel?.rows[0]?.desc ?? ''),
        '环境是「已安装 + DSH 未运行」', panel?.rows[0]?.desc);

    // 连点两次 ⋯：宿主的菜单单例同一时刻只能有一个
    await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
    const more = panel.more;
    await cdp.clickAt(more.x, more.y);
    await sleep(400);
    const firstOpen = await menuSnapshot(cdp);
    assert(firstOpen.visible, '第一次点 ⋯ 打开菜单', JSON.stringify(firstOpen));

    await cdp.clickAt(more.x, more.y);
    await sleep(400);
    const secondOpen = await menuSnapshot(cdp);
    const menusOnPage = await cdp.eval(`
        return Array.from(document.querySelectorAll('.b3-menu')).filter((m) => !m.classList.contains('fn__none')).length;
    `);
    // 第二次是开/关切换：要么还开着、要么被关掉，但绝不能变成两个
    assert(menusOnPage <= 1, '页面上不会同时出现两个菜单', `实到 ${menusOnPage} 个`);
    check('第二次点击不会让菜单变成「可见但空」', secondOpen.visible ? secondOpen.items.length > 0 : true, true);

    // 打开撤销确认框
    resetSpawnLog();
    await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
    await sleep(200);
    await cdp.clickAt(more.x, more.y);
    await sleep(400);
    assert(await clickMenuItem(cdp, '撤销接入'), '点到「撤销接入…」');
    await sleep(700);

    const confirmDialogs = () => cdp.eval(`
        return Array.from(document.querySelectorAll('.b3-dialog--open'))
            .filter((d) => (d.textContent || '').includes('撤销接入 DSH')).length;
    `);
    check('确认框只出现一个', await confirmDialogs(), 1);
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

    resetSpawnLog();
    await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
    await cdp.clickAt(more.x, more.y);
    await sleep(400);
    assert(await clickMenuItem(cdp, '撤销接入'), '再次打开撤销确认');
    await sleep(600);
    const buttons = await cdp.eval(`
        const d = Array.from(document.querySelectorAll('.b3-dialog--open'))
            .find((x) => (x.textContent || '').includes('撤销接入 DSH'));
        return d ? Array.from(d.querySelectorAll('button')).map((b) => b.textContent.trim()) : [];
    `);
    assert(buttons.length >= 2, '确认框里同时有确认与取消', buttons.join(' | '));

    // 先取消：不应执行
    await cdp.eval(`
        const d = Array.from(document.querySelectorAll('.b3-dialog--open'))
            .find((x) => (x.textContent || '').includes('撤销接入 DSH'));
        const button = d && Array.from(d.querySelectorAll('button')).find((b) => /取消/.test(b.textContent));
        if (button) button.click();
        return true;
    `);
    await sleep(900);
    assert(spawnLog.length === 0, '点「取消」后没有执行任何动作',
        JSON.stringify(spawnLog.map((c) => c.spec?.op)));

    // 再确认：只执行一次
    await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
    await cdp.clickAt(more.x, more.y);
    await sleep(400);
    assert(await clickMenuItem(cdp, '撤销接入'), '第三次打开撤销确认');
    await sleep(600);
    await cdp.eval(`
        const d = Array.from(document.querySelectorAll('.b3-dialog--open'))
            .find((x) => (x.textContent || '').includes('撤销接入 DSH'));
        const button = d && Array.from(d.querySelectorAll('button')).find((b) => /确定|确认/.test(b.textContent));
        if (button) button.click();
        return true;
    `);
    await sleep(2500);
    const removeCalls = spawnLog.filter((c) => c.spec?.op === 'remove').length;
    check('确认之后只执行了一次撤销', removeCalls, 1);
}

/**
 * 手输 DSH 程序路径。
 *
 * 之前每敲一个键就 `refresh()` 一次，实测一次输入打出 **6040 次同步 XHR/IPC**
 * （探测要读 profile、比指纹），输入明显发卡。现在改成停手 350ms 后探测一次。
 *
 * 注意：受控的 `value` 写回在真实按键下没有问题（A→AB→ABC 正常），
 * 曾经怀疑它打断输入，实测证伪 —— 那是探针自身的 bug，别照着这条去改组件。
 */
async function scenarioProgramPathInput(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ 手输程序路径：不逐键重跑探测\x1b[0m');

    const pathHome = join(work, '.dsh-path');
    makeDshHome(pathHome, { state: 'installed', bundleSource, recordUrl: null });

    const panel = await switchHomeAndReopen(cdp, pathHome, { expectText: 'DSH 未运行' });
    assert(panel, '面板已渲染', 'null');

    if (!panel.hasPathInput) {
        await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
        await cdp.clickAt(panel.more.x, panel.more.y);
        await sleep(400);
        assert(await clickMenuItem(cdp, '指定 DSH 程序'), '点到「指定 DSH 程序…」');
        await sleep(500);
    }

    const selector = 'input[placeholder*="DeepSeek Harness.exe"]';
    check('页面里只有一个路径输入框',
        await cdp.eval(`return document.querySelectorAll('${selector}').length;`), 1);

    // 数 RPC 次数：面板的探测最终都落到 window.require 的同步调用上
    const probeCount = await cdp.eval(`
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
    assert(probeCount, '装好同步调用计数器');

    const box = await cdp.eval(`
        const el = document.querySelector('${selector}');
        const rect = el.getBoundingClientRect();
        return { x: rect.left + 20, y: rect.top + rect.height / 2 };
    `);
    await cdp.clickAt(box.x, box.y);
    await sleep(150);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });

    // 逐字符输入，每键间隔 < 350ms 的防抖窗口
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

/**
 * 「DSH 正在运行」场景。
 *
 * 走的是真实交互顺序，而不是先替用户想好：
 *   1. 起一个真在监听的 HTTP server，把 origin 写进 DSH 地址记录 →
 *      存活探测真的发一次 GET 得到 alive；
 *   2. 状态行必须说「DSH 运行中」（否则用户不知道有东西在拦他）；
 *   3. 点主按钮 → 被拦下，按钮就地变成「我已退出，继续」，且不多出一行；
 *   4. 点「我已退出，继续」→ 真的跑到 helper（assumeClosed 生效）。
 */
async function scenarioRunning(cdp, { bundleSource, work }) {
    console.log('\n\x1b[1m▸ DSH 正在运行：被拦、就地换按钮、点继续才执行\x1b[0m');

    const fake = await startFakeDsh();
    const runningHome = join(work, '.dsh-running');
    makeDshHome(runningHome, {
        state: 'drift',
        bundleSource,
        // 显式造一个「插件已升级、profile 还是旧版」的状态，
        // 这样主按钮是「更新 bundle」，才测得到「更新也会被存活判定拦住」
        installedVersion: '0.9.0',
        recordUrl: `${fake.origin}/?token=e2e-fake-token`,
    });

    try {
        const panel = await switchHomeAndReopen(cdp, runningHome);

        const status = panel.rows[0];
        assert((status?.desc ?? '').includes('DSH 运行中'),
            '状态行点明 DSH 正在运行', status?.desc);
        check('摘要同时给出 bundle 版本差异', status?.desc.includes('0.9.0 → 内置 1.0.0'), true);
        assert(panel.rows.length <= 3, '没有因为「在运行」多出一行',
            `${panel.rows.length} 行：${panel.rows.map((r) => r.title).join(' | ')}`);

        // 点主按钮：这本该被存活判定拦下（先关掉 ⋯ 菜单，别让它盖住按钮）
        await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
        await sleep(200);
        resetSpawnLog();
        const primaryLabel = status.buttons.find((b) => !b.disabled && b.label !== '⋯')?.label;
        assert(Boolean(primaryLabel), '主按钮可点', JSON.stringify(status.buttons));
        assert(await clickPrimary(cdp, primaryLabel), `点到主按钮「${primaryLabel}」`);
        await sleep(2500);

        assert(spawnLog.length === 0, '第一次点击被拦下，没有真的动 profile',
            JSON.stringify(spawnLog.map((c) => c.spec?.op)));

        const blockedPanel = await panelSnapshot(cdp);
        const statusAfterBlock = blockedPanel.rows[0];
        const blockedButton = statusAfterBlock.buttons.find((b) => !b.disabled && b.label !== '⋯');
        check('按钮就地换成「我已退出，继续」', blockedButton?.label, '我已退出，继续');
        assert(/请先退出|正在运行/.test(statusAfterBlock?.desc ?? ''), '状态行给出被拦的原因',
            statusAfterBlock?.desc);
        assert(blockedPanel.rows.length <= 3, '被拦下也没有多出一行',
            `${blockedPanel.rows.length} 行：${blockedPanel.rows.map((r) => r.title).join(' | ')}`);

        // 点「我已退出，继续」→ assumeClosed 生效，真的执行
        const beforeVersion = readManifest(runningHome) && readInstalledVersion(runningHome);
        resetSpawnLog();
        assert(await clickPrimary(cdp, '我已退出，继续'), '点到「我已退出，继续」');
        await sleep(3000);

        // update 不经过 helper（它只覆盖暂存副本里的文件），所以断言「文件真的换了」
        const afterVersion = readInstalledVersion(runningHome);
        check('执行前 profile 里是旧版', beforeVersion, '0.9.0');
        check('点继续之后 bundle 被真的更新了', afterVersion, '1.0.0');

        const after = await panelSnapshot(cdp);
        assert(after.rows.length > 0, '执行完面板仍在正常渲染');
    } finally {
        await fake.close();
    }
}

async function scenarioRefresh(cdp) {
    console.log('\n\x1b[1m▸「重新检测」与「复制诊断信息」点了不出事\x1b[0m');
    await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
    const panel = await panelSnapshot(cdp);
    await cdp.clickAt(panel.more.x, panel.more.y);
    await sleep(600);
    const refreshed = await clickMenuItem(cdp, '重新检测');
    assert(refreshed, '点到「重新检测」');
    await sleep(800);

    const afterRefresh = await panelSnapshot(cdp);
    assert(afterRefresh.rows.length > 0, '重新检测后面板仍在正常渲染',
        `${afterRefresh.rows.length} 行`);
    assert((afterRefresh.rows[0]?.desc ?? '').length > 0, '状态行仍有说明文字',
        afterRefresh.rows[0]?.desc);

    await cdp.clickAt(afterRefresh.more.x, afterRefresh.more.y);
    await sleep(600);
    const copied = await clickMenuItem(cdp, '复制诊断信息');
    assert(copied, '点到「复制诊断信息」');
    await sleep(600);
    const alive = await panelSnapshot(cdp);
    assert(alive.rows.length > 0, '复制诊断信息后面板仍可交互');
}

// =====================================================================
// 主流程
// =====================================================================

function findChrome() {
    const found = CHROME_CANDIDATES.find((file) => file && existsSync(file));
    if (!found) throw new Error(`找不到 Chrome（试过：${CHROME_CANDIDATES.join(' | ')}）`);
    return found;
}

/** 取一个空闲端口，避免和其它 CDP 实例撞车 */
async function freePort() {
    const { createServer } = await import('node:net');
    const server = createServer();
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address();
    await new Promise((done) => server.close(done));
    return port;
}

async function main() {
    mkdirSync(OUT_DIR, { recursive: true });
    // 每次运行都要一个全新的 profile 目录：Chrome 会复用同 user-data-dir 的既有实例，
    // 那样新进程不会再开调试端口（上一次没清干净的残留就会导致这里连不上）。
    const browserProfile = mkdtempSync(join(OUT_DIR, 'browser-'));

    // 用户真实配置的守卫：夹具全程只能呆在临时目录里，收尾时比对这几个文件
    const realConfig = join(PLUGIN_PARENT, 'storage', 'petal', 'siyuan-trex-toolbox', 'dsh-bridge-config.json');
    const before = snapshotFile(realConfig);

    const work = mkdtempSync(join(tmpdir(), 'dsh-ui-e2e-'));
    const home = join(work, '.dsh');
    const bundleSource = writeBundleSource(join(work, 'plugin-bundle'), { version: '1.0.0' });

    console.log(`\n\x1b[1m▸ 临时 DSH 环境\x1b[0m`);
    console.log(`  ${home}`);
    makeDshHome(home, { state: 'installed', bundleSource, recordUrl: null });

    const rpc = await startRpcServer({
        hostDir: home,
        pageBuilder: () => '<!doctype html><title>e2e</title>',
    });
    console.log(`  RPC ${rpc.port}`);

    const chrome = findChrome();
    const debugPort = DEBUG_PORT || await freePort();
    console.log(`\n\x1b[1m▸ 启动 headless Chrome（CDP ${debugPort}）\x1b[0m`);
    const browser = spawn(chrome, [
        '--headless=new',
        '--disable-gpu',
        '--disable-extensions',
        '--no-first-run',
        '--no-default-browser-check',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${browserProfile}`,
        '--window-size=1500,1000',
        `http://127.0.0.1:${SY_PORT}/`,
    ], { stdio: 'ignore' });

    let cdp = null;
    try {
        const target = await pickPageTarget(debugPort, { timeoutMs: 45000 });
        cdp = await Cdp.connect(target.webSocketDebuggerUrl);
        const pageErrors = [];
        cdp.onConsole = (type, text) => {
            if (type === 'error') pageErrors.push(text.split('\n')[0].slice(0, 160));
        };

        await waitForSiyuan(cdp);
        // 先隔离插件的配置读写：面板的 saveConfig 与 DSH_HOME 无关，
        // 不隔离的话夹具会真的改写用户的 dsh-bridge-config.json
        await sandboxPluginStorage(cdp);
        // openSetting 会重拉配置并冲掉 dataDir，所以顺序必须是：先打开面板，再接管环境
        await openPanel(cdp);
        await installFixtureEnv(cdp, rpc, home, join(PLUGIN_PARENT, 'plugins', 'siyuan-trex-toolbox'));
        // 环境换完后让面板重新探测一次
        await cdp.eval(`
            const dialog = (() => {
                            const all = Array.from(document.querySelectorAll('.b3-dialog'));
                            const visible = all.filter((d) => d.offsetParent !== null && !d.classList.contains('fn__none'));
                            return visible[visible.length - 1] ?? all[all.length - 1];
                        })();
            const button = Array.from(dialog.querySelectorAll('button'))
                .find((b) => b.textContent.trim() === '重新检测');
            if (button) button.click();
            return true;
        `);
        await sleep(900);

        await scenarioBasics(cdp);
        await scenarioMenu(cdp, { expectUndoDisabled: false });
        await scenarioPathRow(cdp);
        await scenarioRevoke(cdp, home);
        await scenarioRefresh(cdp);

        // 撤掉之后再看一次：状态应回到「未接入」，撤销项应变灰
        console.log('\n\x1b[1m▸ 撤销之后状态确实变了\x1b[0m');
        await cdp.eval('window.siyuan.menus.menu.remove(); return true;');
        const finalPanel = await panelSnapshot(cdp);
        assert(finalPanel.rows[0]?.desc.includes('尚未接入') || finalPanel.rows[0]?.badge.includes('未接入'),
            '状态行变成「未接入」',
            `${finalPanel.rows[0]?.badge} / ${finalPanel.rows[0]?.desc}`);
        const finalMenu = await scenarioMenu(cdp, { expectUndoDisabled: true });
        assert(finalMenu.items.some((item) => item.label.startsWith('撤销接入') && item.disabled),
            '未接入时撤销项是灰的');

        // 后面的场景都要重造 home（前面的场景已经把 bundle 撤掉），所以放在截图前
        await scenarioProgramPathInput(cdp, { bundleSource, work });
        await scenarioConfirmDialogSafety(cdp, { bundleSource, work });
        await scenarioRunning(cdp, { bundleSource, work });
        await scenarioRegisteredOnlyRunning(cdp, { bundleSource, work });

        const shot = join(OUT_DIR, 'panel.png');
        await cdp.screenshot(shot);
        console.log(`\n  截图: ${shot}`);

        if (pageErrors.length) {
            console.log('\n\x1b[33m页面错误（多为宿主其它插件，仅提示）:\x1b[0m');
            for (const line of [...new Set(pageErrors)].slice(0, 3)) console.log(`    ${line}`);
        }
    } finally {
        // 先把被换掉的存储方法还原，否则同一页面里后续操作会继续写内存
        if (cdp) await restorePluginStorage(cdp).catch(() => {});
        cdp?.close();
        // 只结束夹具自己启动的那棵树：绝不要按进程名去杀浏览器，
        // 那会把用户正在用的窗口一起关掉。
        await killTree(browser);
        await rpc.close();
        if (KEEP) {
            console.log(`\n  临时目录保留: ${work}`);
        } else {
            await sleep(400);
            rmSync(work, { recursive: true, force: true });
            // Chrome 的 profile 目录在进程刚被杀时常有句柄未释放，删不掉不算失败
            try {
                rmSync(browserProfile, { recursive: true, force: true, maxRetries: 5 });
            } catch {
                console.log(`  （浏览器 profile 暂留，可手动删：${browserProfile}）`);
            }
        }
    }

    console.log(`\n\x1b[1mAI 侧边栏设置页: ${checks - failures}/${checks} 通过\x1b[0m`);

    // 无论如何都要告诉用户：他的真实配置有没有被动过
    const after = snapshotFile(realConfig);
    if (before !== after) {
        failures++;
        checks++;
        console.log(`\n\x1b[31m✗ 用户的真实配置被夹具改动了：${realConfig}\x1b[0m`);
        console.log(`      之前: ${before}`);
        console.log(`      之后: ${after}`);
    } else {
        checks++;
        console.log(`  \x1b[32m✓\x1b[0m 用户的真实配置未被触碰`);
    }

    if (failures > 0) process.exitCode = 1;
}

/** 读文件做快照；文件不存在时返回固定标记 */
function snapshotFile(file) {
    try {
        return readFileSync(file, 'utf8');
    } catch {
        return '(missing)';
    }
}

/** 结束某个子进程及其全部子孙（Chrome 会派生一堆渲染进程） */
async function killTree(child) {
    if (!child || child.exitCode !== null) return;
    try {
        if (process.platform === 'win32') {
            spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
            child.kill('SIGKILL');
        }
    } catch { /* 已经退出 */ }
    await new Promise((done) => setTimeout(done, 500));
}

await main();
