/**
 * Publishes this process's tokenized web URL so other local apps can open the
 * DeepSeek Harness web GUI.
 *
 * Two obstacles make that non-trivial, and both are solved here:
 *
 * 1. **The port rotates.** The Desktop app binds a loopback listener on a
 *    port chosen at startup (13872 one launch, 4246 the next). The authoritative
 *    origin is `ctx.webServer.getOrigin()`, which throws until the listener has
 *    bound — hence the short retry ladder below. Environment and a hardcoded
 *    default are only fallbacks.
 *
 * 2. **Every request needs a signed cookie.** `@deepseek-ai/dsh-client-connection`
 *    only issues that cookie in response to `GET /?token=<launchToken>`, and the
 *    launch token is per-process and never written to disk. `authenticatedUrl()`
 *    is the public service method that appends it, so no credential is read,
 *    copied or stored here — just the same URL the CLI prints, which stops being
 *    useful when this process exits.
 */
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The connection service must exist before this plugin can run. */
export const inject = ['connection']


/** How soon and how often to retry while the listener binds. */
const RETRY_DELAYS_MS = [0, 500, 2000, 6000, 15000]
/** Slow refresh, so a re-created connection service is picked up. */
const REFRESH_MS = 5 * 60 * 1000

/**
 * @param {object} ctx Cordis plugin context
 * @param {{ baseUrl?: string, outputFile?: string }} [config]
 */
export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const outputFile = config.outputFile || join(home, 'siyuan-web-url.json')

  const readOrigin = () => {
    if (config.baseUrl) return config.baseUrl
    try {
      const web = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
      if (web && typeof web.getOrigin === 'function') {
        const origin = web.getOrigin()
        if (typeof origin === 'string' && /^https?:\/\//.test(origin)) return origin
      }
    } catch {
      // 监听器还没绑定端口：交给下一次重试
    }
    const advertised = process.env.DSH_WEB_URL
    return typeof advertised === 'string' && advertised !== '' ? advertised : null
  }

  const publish = async () => {
    try {
      const base = readOrigin()
      // 拿不到真实端口就不写：写一个猜的端口只会让侧栏连错地方。
      // 思源侧会得到 missing 并给出指引，比伪装成「加载中」诚实。
      if (base === null) return
      const url = ctx.connection.authenticatedUrl(base)
      if (typeof url !== 'string' || !url.includes('token=')) return
      await mkdir(dirname(outputFile), { recursive: true })
      await writeFile(outputFile, JSON.stringify({
        url,
        base,
        updatedAt: new Date().toISOString(),
        // 进程号让读者能判断「写这行记录的进程还在不在」；思源侧拿它做存活探测的兜底
        pid: process.pid,
      }, null, 2), { mode: 0o600 })
    } catch (error) {
      ctx.logger?.warn?.(`siyuan-trex: could not publish web url: ${error}`)
    }
  }

  const timers = RETRY_DELAYS_MS.map((delay) => setTimeout(() => { void publish() }, delay))
  const refresh = setInterval(() => { void publish() }, REFRESH_MS)

  ctx.effect(() => () => {
    for (const timer of timers) clearTimeout(timer)
    clearInterval(refresh)
    // 进程正常卸载时把记录删掉：它是「我还活着」的广告，不是缓存。
    // 思源侧据此把「文件存在」当成「在运行」，残留文件会让接入流程永远以为 DSH 还开着。
    // 崩溃留下的残留由思源侧的地址探测兜底（端口没人听 = 已退出）。
    void unlink(outputFile).catch(() => {})
  })
}
