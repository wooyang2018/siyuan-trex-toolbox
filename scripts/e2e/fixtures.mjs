/**
 * 临时 DSH 环境：给夹具造一个和真机同构、但完全隔离的 `~/.dsh`。
 *
 * 面板判断「接入 / 未接入 / 有更新」全靠读这个目录，所以每种状态都由真实的文件
 * 布局表达，而不是给面板喂假数据 —— 这样修的 bug 不会只在夹具里「好」。
 *
 * 造的东西（与 DSH 实际落盘结构一致）：
 *   <home>/profiles/<name>/package.json      dependencies + dsh.profile.bundles
 *   <home>/profiles/<name>/node_modules/<包>  实际能解析到的包
 *   <home>/local-bundles/<包>                插件的暂存副本
 *   <home>/siyuan-web-url.json               地址记录（存活探测的输入）
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

export const BUNDLE = 'siyuan-trex-dsh-bundle';
export const PROFILE = 'desktop';
export const RECORD_FILE = 'siyuan-web-url.json';

/** 造一个「插件自带的 bundle 源码」目录，版本号可控 */
export function writeBundleSource(dir, { version = '1.0.0', extra = null } = {}) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
        name: BUNDLE,
        version,
        type: 'module',
        main: 'index.js',
    }, null, 2)}\n`, 'utf8');
    writeFileSync(join(dir, 'index.js'), `export const version = ${JSON.stringify(version)};\n`, 'utf8');
    writeFileSync(join(dir, 'README.md'), `# ${BUNDLE}\n`, 'utf8');
    if (extra) writeFileSync(join(dir, extra.name), extra.content, 'utf8');
    return dir;
}

/** 复制一份 bundle 当「profile 里装好的那份」 */
function copyBundleInto(target, source) {
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    cpSync(source, target, { recursive: true });
}

/**
 * 建一个 DSH home。
 *
 * @param {string} home
 * @param {object} options
 * @param {'installed'|'registered-only'|'not-installed'|'drift'} options.state
 * @param {string} options.bundleSource 插件自带 bundle 的目录
 * @param {string|null} options.recordUrl 写进地址记录的 URL；null = 不写（视为已退出）
 * @param {string|null} options.installedVersion profile 里那份的版本（造 drift 用）
 */
export function makeDshHome(home, options) {
    const { state, bundleSource, recordUrl = null, installedVersion = '0.9.0' } = options;
    rmSync(home, { recursive: true, force: true });

    const profileDir = join(home, 'profiles', PROFILE);
    mkdirSync(profileDir, { recursive: true });

    const manifest = {
        name: `profile-${PROFILE}`,
        version: '1.0.0',
        dependencies: { '@deepseek-ai/dsh-base': '0.2.2' },
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
    };

    if (state !== 'not-installed') {
        manifest.dependencies[BUNDLE] = `link:${join(home, 'local-bundles', BUNDLE)}`;
        manifest.dsh.profile.bundles.push(BUNDLE);
    }

    writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    // 只有真正「能解析到包」时才有 node_modules，这是 installed 与 registered-only 的分界
    if (state === 'installed' || state === 'drift') {
        const stagedDir = join(home, 'local-bundles', BUNDLE);
        const installedDir = join(profileDir, 'node_modules', BUNDLE);
        // 先做暂存副本，再按 pnpm 的真实行为把 node_modules/<包> 链过去。
        // 用链接而不是两份拷贝：`updateInstalledBundle` 会 realpath 比对两者，
        // 拷贝会让它以为「依赖指向的不是暂存副本」而拒绝更新。
        copyBundleInto(stagedDir, bundleSource);
        if (state === 'drift') {
            // 版本号 + 内容都要改：只改内容会出现「1.0.0 → 内置 1.0.0」这种
            // 看着像 bug、其实是夹具自相矛盾的摘要
            const file = join(stagedDir, 'package.json');
            const pkg = JSON.parse(readFileSync(file, 'utf8'));
            pkg.version = installedVersion;
            writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
            writeFileSync(join(stagedDir, 'drifted.js'), 'export const drifted = true;\n', 'utf8');
        }
        mkdirSync(join(profileDir, 'node_modules'), { recursive: true });
        rmSync(installedDir, { recursive: true, force: true });
        symlinkSync(stagedDir, installedDir, 'junction');
    } else if (state === 'registered-only') {
        // 登记了但 node_modules 里没有 → 面板应报「接入不完整」
        rmSync(join(profileDir, 'node_modules'), { recursive: true, force: true });
    }

    if (recordUrl) {
        writeFileSync(join(home, RECORD_FILE), `${JSON.stringify({
            base: recordUrl,
            url: recordUrl,
            writtenAt: new Date().toISOString(),
        }, null, 2)}\n`, 'utf8');
    }

    return { home, profileDir, manifest };
}

export function readManifest(home) {
    const file = join(home, 'profiles', PROFILE, 'package.json');
    if (!existsSync(file)) return null;
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * 起一个假装成 DSH 的 HTTP server。
 * 「DSH 在跑」这件事对面板来说就是「记录里的 origin 还在响应」，所以这里真的
 * 监听一个端口，让存活探测发出去的真 GET 能拿到响应（200 即可）。用真端口而不是
 * 喂一个假 verdict，是为了让 `detectLiveness` 的整条路径都被执行。
 */
export async function startFakeDsh(port = 0) {
    const server = createServer((req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end('<!doctype html><title>DeepSeek Harness</title>');
    });
    await new Promise((done) => server.listen(port, '127.0.0.1', done));
    const actual = server.address().port;
    return {
        port: actual,
        origin: `http://127.0.0.1:${actual}`,
        close: () => new Promise((done) => server.close(done)),
    };
}

/** profile 里注册的 bundle 列表 */
export const bundled = (manifest) => manifest?.dsh?.profile?.bundles ?? [];
