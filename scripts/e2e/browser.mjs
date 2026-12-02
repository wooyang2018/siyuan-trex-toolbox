/**
 * 启动/收尾 headless 浏览器。
 *
 * 用 Chrome 而不是 Edge：这台机器上 Edge 是日常在用的浏览器，夹具曾经按进程名
 * `Stop-Process msedge` 一次关掉用户 66 个窗口。这里只结束**自己启动的那棵树**，
 * 绝不按名字匹配进程。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { sleep } from './assert.mjs';

const CHROME_CANDIDATES = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
];

export function findChrome() {
    const found = CHROME_CANDIDATES.find((file) => file && existsSync(file));
    if (!found) throw new Error(`找不到 Chrome（试过：${CHROME_CANDIDATES.join(' | ')}）`);
    return found;
}

/** 取一个空闲端口，避免和其它 CDP 实例撞车 */
export async function freePort() {
    const server = createServer();
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address();
    await new Promise((done) => server.close(done));
    return port;
}

/**
 * 启动 headless Chrome 并返回子进程。
 *
 * `user-data-dir` 每次必须唯一：Chrome 会复用同目录的既有实例，新进程就不再开
 * 调试端口 —— 上一次没清干净的残留会让这里连不上，且报错看起来像「端口不对」。
 */
export function launchChrome({ profileDir, debugPort, appUrl }) {
    return spawn(findChrome(), [
        '--headless=new',
        '--disable-gpu',
        '--disable-extensions',
        '--no-first-run',
        '--no-default-browser-check',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profileDir}`,
        '--window-size=1500,1000',
        appUrl,
    ], { stdio: 'ignore' });
}

/** 结束某个子进程及其全部子孙（Chrome 会派生一堆渲染进程） */
export async function killTree(child) {
    if (!child || child.exitCode !== null) return;
    try {
        if (process.platform === 'win32') {
            spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
            child.kill('SIGKILL');
        }
    } catch { /* 已经退出 */ }
    await sleep(500);
}
