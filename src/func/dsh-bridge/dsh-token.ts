/**
 * 读取 DSH 侧落盘的「带 token 的 Web 地址」
 *
 * DSH 的 Web 端每个进程生成一个随机 launch token，只有 `GET /?token=<token>`
 * 才会下发签名 cookie；token 不落盘、`DSH_WEB_URL` 里也是干净地址。思源侧栏
 * 的 webview 是独立的 cookie 罐，因此拿不到那张 cookie。
 *
 * `dsh-bundle` 里的 `siyuan-web-url` 行订阅 DSH 的官方入口 URL 事件，并在
 * 每次激活时用 webApp.getAdvertisedUrl() 再通过同一官方事件收集一次，把带
 * token 的地址写到 `~/.dsh/siyuan-web-url.json`（DSH 0.4 起）。宿主用了 HMR
 * 时，后装、启用或更新 bundle 都会热重载并重建记录；无 HMR 时下次启动生效。
 * 它与本文件的读取端之间只有这一个文件契约。
 * 这里只负责读它：记录只有 0600 权限，值随进程退出即失效。
 *
 * 这个文件是「我还活着」的广告（带 pid、instanceId，正常卸载时由写入它的
 * 进程删除自己的那份），不是缓存：接入流程用它声明的地址判断 DSH 在不在跑，
 * 所以读不到就等于没启动 / 已退出。DSH 以自定义 `DSH_HOME` 启动时思源这里读不到
 * （已知限制）。
 *
 * **没有兜底。** 端口是 DSH 启动时动态选的（实测出现过 13872 / 4246 / 2653 /
 * 4173），cookie 又绑定 host:port，所以：
 *   - 猜一个固定端口 → 要么连不上，要么连到别的进程；
 *   - 只有端口没有 token 的地址 → 实测 401（换不到新 cookie）。
 * 拿不到就如实报告 missing，由界面给指引，而不是伪装成「加载中」。
 */
export interface DshWebUrl {
    /** 形如 http://127.0.0.1:2653/?token=... */
    url: string;
    base: string;
    updatedAt: string;
}

export type DshEndpoint =
    | { kind: 'ready'; url: string; writtenAt: string }
    | { kind: 'missing'; reason: 'no-record' | 'bad-record' };

const CACHE_MS = 30_000;

type RecordResult = { value: DshWebUrl } | { reason: 'no-record' | 'bad-record' };

let cache: { at: number; result: RecordResult } | null = null;

function nodeRequire(name: string): any {
    try {
        return (window as any)?.require?.(name) ?? null;
    } catch {
        return null;
    }
}

function recordPath(): string | null {
    const os = nodeRequire('os');
    const path = nodeRequire('path');
    if (!os || !path) return null;
    try {
        return path.join(os.homedir(), '.dsh', 'siyuan-web-url.json');
    } catch {
        return null;
    }
}

function readRecord(refresh: boolean): RecordResult {
    const now = Date.now();
    if (!refresh && cache && now - cache.at < CACHE_MS) return cache.result;

    let result: RecordResult = { reason: 'no-record' };
    const fs = nodeRequire('fs');
    const file = recordPath();

    if (fs && file) {
        let raw: string | null = null;
        try {
            raw = fs.readFileSync(file, 'utf8');
        } catch {
            // 文件不存在或不可读：就是没有记录
        }
        if (raw !== null) {
            let parsed: any = null;
            try {
                parsed = JSON.parse(raw);
            } catch {
                parsed = null;
            }
            if (!parsed || typeof parsed.url !== 'string' || !isUsableDshUrl(parsed.url)) {
                result = { reason: 'bad-record' };
            } else {
                result = {
                    value: {
                        url: parsed.url,
                        base: String(parsed.base ?? ''),
                        updatedAt: String(parsed.updatedAt ?? ''),
                    },
                };
            }
        }
    }

    cache = { at: now, result };
    return result;
}

/** 只认 http(s)、无用户信息、恰好一个非空 token 参数的地址。 */
function isUsableDshUrl(value: string): boolean {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username !== '' || url.password !== '') return false;
    const tokens = url.searchParams.getAll('token');
    return tokens.length === 1 && tokens[0] !== '';
}

/** 让下一次读取绕过缓存 */
export function invalidateDshWebUrl(): void {
    cache = null;
}

/** 解析当前可用的 DSH 地址；没有就是没有，不打折扣 */
export function resolveDshEndpoint(refresh = false): DshEndpoint {
    const result = readRecord(refresh);
    if ('reason' in result) return { kind: 'missing', reason: result.reason };
    return { kind: 'ready', url: result.value.url, writtenAt: result.value.updatedAt };
}

/** 记录原文（含 base），供诊断与测试使用 */
export function readDshWebUrl(refresh = false): DshWebUrl | null {
    const result = readRecord(refresh);
    return 'reason' in result ? null : result.value;
}
