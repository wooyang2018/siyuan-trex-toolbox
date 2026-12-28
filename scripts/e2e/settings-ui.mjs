/**
 * 「AI 侧边栏」设置页的端到端验收。
 *
 * 为什么不用 DOM 替身：面板靠 `window.require('fs'…)` 判断接入状态，纯浏览器里
 * 只会显示「无法检测」；而只套一层假 DOM，又会漏掉思源前端真实的菜单生命周期 ——
 * 「状态都对、⋯ 点了没反应」正是这样漏出去的。
 *
 * 做法：本机 Chrome 的 headless 模式（CDP）加载**正在运行的思源**，拿到真实插件
 * 实例与真实前端；把 `window.require` 接到一个隔离的**临时 DSH_HOME** 上，所以
 * 接入状态是真读文件得出的，而 `~/.dsh` 与真机 profile 一个字节都不会动。
 *
 * 不弹可见窗口、不抢焦点、不用 computer use。
 *
 * 用法：
 *   pnpm run e2e:ui                     默认连 127.0.0.1:6806
 *   pnpm run e2e:ui -- --keep           保留截图与临时目录
 *   pnpm run e2e:ui -- --port 6807
 *   pnpm run e2e:ui -- --data-dir <dir> 插件部署目录的上一级（默认 E:\Document\SiYuan\data）
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Cdp, pickPageTarget } from './cdp.mjs';
import { recordFailure, recordPass, sleep, summary } from './assert.mjs';
import { freePort, killTree, launchChrome } from './browser.mjs';
import { writeBundleSource, makeDshHome } from './fixtures.mjs';
import {
    installFixtureEnv, openPanel, reopenPanel, restorePluginStorage,
    sandboxPluginStorage, waitForSiyuan,
} from './page.mjs';
import { startRpcServer } from './rpc/server.mjs';
import { scenarioBasics } from './scenarios/basics.mjs';
import { scenarioMenu } from './scenarios/menu.mjs';
import {
    scenarioAfterRevoke, scenarioRefresh, scenarioRevoke,
} from './scenarios/revoke.mjs';
import { scenarioExecutableRow } from './scenarios/executable.mjs';
import { scenarioConfirmDialogSafety } from './scenarios/confirm-dialog.mjs';
import { scenarioRunning } from './scenarios/running.mjs';
import { scenarioRegisteredOnlyRunning } from './scenarios/registered-only.mjs';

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
/** 部署目录的上一级；浏览器模式下 siyuan.config.system.dataDir 为空，夹具用它兜底 */
const PLUGIN_PARENT = flag('data-dir', 'E:\\Document\\SiYuan\\data');
const OUT_DIR = join(process.cwd(), 'tmp', 'e2e');
// 让场景能读到「插件实际内置的 bundle」版本（面板的「内置」一栏读部署目录的 dsh-bundle）
process.env.E2E_PLUGIN_DIR = join(PLUGIN_PARENT, 'plugins', 'siyuan-trex-toolbox');

/** 读文件做快照；文件不存在时返回固定标记 */
function snapshotFile(file) {
    try {
        return readFileSync(file, 'utf8');
    } catch {
        return '(missing)';
    }
}

/**
 * 收尾守卫：夹具跑完之后，用户的真实配置必须一个字节都没变。
 *
 * 为什么必须有：存储沙箱可能因思源的 UI 重载而失效（换掉了插件实例），
 * 那时写入会真的落到用户文件上，而套件本身仍然全绿 —— 这是唯一能报警的地方。
 * 放在 `finally` 里，中途抛错时也会跑。
 */
function checkRealConfig(file, before) {
    const after = snapshotFile(file);
    if (before === after) {
        recordPass('用户的真实配置未被触碰');
        return;
    }
    recordFailure();
    console.log(`\n\x1b[31m✗ 用户的真实配置被夹具改动了：${file}\x1b[0m`);
    console.log(`      之前: ${before}`);
    console.log(`      之后: ${after}`);
    console.log('      回滚方法见 AGENTS.md「隔离会失效」一节。');
}

// =====================================================================
// 主流程
// =====================================================================

async function main() {
    mkdirSync(OUT_DIR, { recursive: true });
    // 每次运行都要一个全新的 profile 目录：Chrome 会复用同 user-data-dir 的既有实例，
    // 那样新进程不会再开调试端口（上一次没清干净的残留就会导致这里连不上）。
    const browserProfile = mkdtempSync(join(OUT_DIR, 'browser-'));

    // 用户真实配置的守卫：夹具全程只能呆在临时目录里，收尾时比对
    const realConfig = join(PLUGIN_PARENT, 'storage', 'petal', 'siyuan-trex-toolbox',
        'dsh-bridge-config.json');
    const before = snapshotFile(realConfig);

    const work = mkdtempSync(join(tmpdir(), 'dsh-ui-e2e-'));
    const home = join(work, '.dsh');
    const bundleSource = writeBundleSource(join(work, 'plugin-bundle'), { version: '1.0.0' });

    console.log('\n\x1b[1m▸ 临时 DSH 环境\x1b[0m');
    console.log(`  ${home}`);
    makeDshHome(home, { state: 'installed', bundleSource, recordUrl: null });

    const rpc = await startRpcServer({
        hostDir: home,
        pageBuilder: () => '<!doctype html><title>e2e</title>',
    });
    console.log(`  RPC ${rpc.port}`);

    const debugPort = DEBUG_PORT || await freePort();
    console.log(`\n\x1b[1m▸ 启动 headless Chrome（CDP ${debugPort}）\x1b[0m`);
    const browser = launchChrome({
        profileDir: browserProfile,
        debugPort,
        appUrl: `http://127.0.0.1:${SY_PORT}/`,
    });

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
        // 顺序有讲究，三步都不能换：
        //   1. 打开面板 —— openSetting 会重拉配置并把 dataDir 冲成空串；
        //   2. 接管环境 —— 装 RPC 版 require、写 dataDir 与 DSH_HOME；
        //   3. 重开面板 —— 让它在**已经接管好的**环境里重新探测一遍。
        // 少了第 3 步，面板还停在步骤 1 读到的旧状态上（表现为「明明造了已接入，
        // 撤销项却是灰的」）。
        await openPanel(cdp);
        await installFixtureEnv(cdp, rpc, home,
            join(PLUGIN_PARENT, 'plugins', 'siyuan-trex-toolbox'), PLUGIN_PARENT);
        // 重开面板会再走一遍 openSetting（重拉配置），所以隔离要在它之后再补一次
        await reopenPanel(cdp);
        await scenarioBasics(cdp);
        await scenarioMenu(cdp, { expectUndoDisabled: false });
        await scenarioRevoke(cdp, home);
        await scenarioRefresh(cdp);
        await scenarioAfterRevoke(cdp);

        // 后面的场景都要重造 home（前面的场景已经把 bundle 撤掉），所以放在截图前
        await scenarioExecutableRow(cdp, { bundleSource, work });
        await scenarioConfirmDialogSafety(cdp, { work });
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
        // 守卫放进 finally：中途抛错时更要报告「配置有没有被改」，
        // 那正是沙箱可能已经失效的时刻。
        checkRealConfig(realConfig, before);
    }

    const failures = summary('AI 侧边栏设置页');
    if (failures > 0) process.exitCode = 1;
}

await main();
