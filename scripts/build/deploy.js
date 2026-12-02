#!/usr/bin/env node
/**
 * 一条命令把改动送到正在运行的思源里
 *
 * 串起原先断开的最后一步：
 *   1. pnpm run build       —— 产出 dist/
 *   2. make_install.js      —— 复制 dist/ 到思源的插件目录
 *   3. POST /api/ui/reloadUI —— 让思源重新加载插件
 *
 * 用法：pnpm run deploy
 *
 * 复制逻辑不在本文件实现，全部复用 scripts/make_install.js，避免两处漂移。
 */
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const log = (message) => console.log(`\x1B[36m%s\x1B[0m`, message);
const error = (message) => console.log(`\x1B[31m%s\x1B[0m`, message);

/** 走 shell 的单条命令：避免 DEP0190（shell + args 拼接） */
function step(label, commandLine) {
    log(`\n>>> ${label}`);
    const result = spawnSync(commandLine, {
        cwd: repoRoot,
        stdio: 'inherit',
        shell: true,
    });
    if (result.error) {
        error(`>>> ${label} 无法启动: ${result.error.message}`);
        process.exit(1);
    }
    if (result.status !== 0) {
        error(`>>> ${label} 失败 (exit ${result.status})`);
        process.exit(result.status ?? 1);
    }
}

step('构建', 'pnpm run build');

// 透传额外参数，例如 --target "<workspace>\data\plugins"
const forwarded = process.argv.slice(2).map((arg) => `"${arg}"`).join(' ');
step('部署到思源并重载',
    `"${process.execPath}" "${join(repoRoot, 'scripts', 'build', 'make_install.js')}" --reload ${forwarded}`.trim());

log('\n>>> deploy 完成');
