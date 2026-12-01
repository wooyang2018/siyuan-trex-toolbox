/*
 * Copyright (c) 2024 by frostime. All Rights Reserved.
 * @Author       : frostime
 * @Date         : 2024-03-28 20:03:59
 * @FilePath     : /scripts/make_install.js
 * @LastEditTime : 2024-09-06 18:08:19
 * @Description  : 
 */
// make_install.js
import fs from 'fs';
import { log, error, getSiYuanDir, chooseTarget, copyDirectory, getThisPluginName, reloadSiYuanUI } from './utils.js';

/*
 * 1. Get the directory that holds the plugin folders.
 *
 * Explicit sources win over auto-detection: `--target <dir>` first, then
 * SIYUAN_PLUGIN_DIR. Auto-detection asks the kernel for its workspace list,
 * which fails when SiYuan was launched straight at a workspace (no
 * `workspace.json` under the config home). Both explicit forms take the
 * `data/plugins` directory, same as chooseTarget() returns.
 */
let targetDir = '';
const targetFlag = process.argv.indexOf('--target');
if (targetFlag !== -1 && process.argv[targetFlag + 1]) {
    targetDir = process.argv[targetFlag + 1];
}
if (targetDir === '' && process.env.SIYUAN_PLUGIN_DIR) {
    targetDir = process.env.SIYUAN_PLUGIN_DIR;
    log(`>>> Using SIYUAN_PLUGIN_DIR: ${targetDir}`);
}

if (targetDir === '') {
    log('>>> Try to visit constant "targetDir" in make_install.js...');
    let res = await getSiYuanDir();

    if (res === null || res === undefined || res.length === 0) {
        error('>>> Can not get SiYuan directory automatically');
        error('>>> SiYuan may have been launched directly at a workspace.');
        error('>>> Retry with --target "<workspace>\\data\\plugins" or set SIYUAN_PLUGIN_DIR.');
        process.exit(1);
    } else {
        targetDir = await chooseTarget(res);
    }
    log(`>>> Successfully got target directory: ${targetDir}`);
}
if (!fs.existsSync(targetDir)) {
    error(`Failed! Plugin directory not exists: "${targetDir}"`);
    error('Please set the plugin directory in scripts/make_install.js');
    process.exit(1);
}

/**
 * 2. The dist directory, which contains the compiled plugin code
 */
const distDir = `${process.cwd()}/dist`;
if (!fs.existsSync(distDir)) {
    fs.mkdirSync(distDir);
}

/**
 * 3. The target directory to install the plugin
 */
const name = getThisPluginName();
if (name === null) {
    process.exit(1);
}
const targetPath = `${targetDir}/${name}`;

/**
 * 4. Copy the compiled plugin code to the target directory
 */
copyDirectory(distDir, targetPath);

/**
 * 5. Optional: ask SiYuan to reload its UI so the new code takes effect.
 *
 * Opt-in only — `pnpm run make-install` keeps its original behavior.
 * Pass `--reload` (or set SIYUAN_RELOAD=1) to enable it; `pnpm run deploy`
 * is the wrapper that always does build + copy + reload.
 */
const wantReload = process.argv.includes('--reload') || process.env.SIYUAN_RELOAD === '1';
if (wantReload) {
    log('>>> Requesting SiYuan UI reload...');
    const reloaded = await reloadSiYuanUI();
    if (!reloaded) {
        error('>>> Copied the plugin but could not reload SiYuan — reopen it manually.');
        process.exitCode = 1;
    } else {
        log('>>> Done. SiYuan should reload the plugin now.');
    }
}
