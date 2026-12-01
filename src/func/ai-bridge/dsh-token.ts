/**
 * 读取 DSH 侧落盘的「带 token 的 Web 地址」
 *
 * DSH 的 Web 端每个进程生成一个随机 launch token，只有 `GET /?token=<token>`
 * 才会下发签名 cookie；token 不落盘、`DSH_WEB_URL` 里也是干净地址。思源侧栏
 * 的 webview 是独立的 cookie 罐，因此拿不到那张 cookie。
 *
 * `siyuan-trex-dsh-bundle` 里的 `siyuan-web-url` 行会用官方
 * `connection.authenticatedUrl()` 把地址写到 `~/.dsh/siyuan-web-url.json`。
 * 这里只负责读它：不涉及任何密钥，文件是 0600，值随进程退出即失效。
 *
 * 只在 Electron 桌面端可用（需要 `window.require`）；其它环境返回 null，
 * 调用方继续用配置里的地址。
 */
export interface DshWebUrl {
    /** 形如 http://127.0.0.1:13872/?token=... */
    url: string;
    base: string;
    updatedAt: string;
}

const CACHE_MS = 30_000;

let cache: { at: number; value: DshWebUrl | null } = { at: 0, value: null };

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

/**
 * @param refresh 跳过缓存，重新读盘（用于「刚发现认证失败、想再试一次」）
 */
export function readDshWebUrl(refresh = false): DshWebUrl | null {
    const now = Date.now();
    if (!refresh && now - cache.at < CACHE_MS) return cache.value;

    const fs = nodeRequire('fs');
    const file = recordPath();
    let value: DshWebUrl | null = null;

    if (fs && file) {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (parsed && typeof parsed.url === 'string' && /[?&]token=/.test(parsed.url)) {
                value = {
                    url: parsed.url,
                    base: String(parsed.base ?? ''),
                    updatedAt: String(parsed.updatedAt ?? ''),
                };
            }
        } catch {
            // 文件不存在或格式不对：当作没有，不报错
        }
    }

    cache = { at: now, value };
    return value;
}

/** 让下一次读取绕过缓存 */
export function invalidateDshWebUrl(): void {
    cache = { at: 0, value: null };
}

/**
 * 把配置条目解析成「更可能可用」的地址。
 *
 * 桌面端的 Web 端口每次启动都会变（13872、4246……），所以：
 *   1. 明确命名为 DSH 的条目，直接采用落盘地址（端口以落盘为准）；
 *   2. 其它条目只有在同源时才替换，避免劫持 CodeBuddy 之类的本地入口。
 */
export function resolveEffectiveUrl(
    entry: { name?: string; url: string },
    refresh = false,
): string {
    const configured = entry?.url ?? '';
    if (!configured) return configured;
    if (/[?&]token=/.test(configured)) return configured;

    const record = readDshWebUrl(refresh);
    if (!record) return configured;

    if ((entry.name ?? '').trim().toLowerCase() === 'dsh') return record.url;

    try {
        const target = new URL(configured);
        const withToken = new URL(record.url);
        return target.host === withToken.host ? record.url : configured;
    } catch {
        return configured;
    }
}
