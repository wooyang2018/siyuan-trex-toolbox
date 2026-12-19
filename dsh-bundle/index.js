/**
 * Publishes this process's tokenized web URL so other local apps can open the
 * DeepSeek Harness web GUI.
 *
 * DeepSeek Harness 0.3 moved the launch-token URL behind its own
 * `webserver/entry-url` event. `connection` no longer exposes
 * `authenticatedUrl()`: the token authentication plugin appends the launch token
 * to the entries it appends to that event's list. This row is a collector, not a
 * credential reader: it asks the host for the entries for the advertised base
 * URL and accepts only a same-origin, same-path entry carrying exactly one
 * non-empty `token` query parameter. No entry means no record; the sidebar then
 * reports that no address is known instead of guessing a port or minting a URL.
 *
 * The base URL itself comes from the running web listener when it is bound.
 * `getOrigin()` throws until then, hence the retry ladder. `DSH_WEB_URL` is only
 * a fallback for hosts where the listener origin is not directly readable.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The web listener must exist before this plugin can run. */
export const inject = ['webServer']

/** How soon and how often to retry while the listener binds. */
const RETRY_DELAYS_MS = [0, 500, 2000, 6000, 15000]
/** Slow refresh, so a re-created web listener or entry list is picked up. */
const REFRESH_MS = 5 * 60 * 1000

/**
 * Pick the entry URL for `base` from the entries collected through
 * `webserver/entry-url`. A DSH token entry is complete and self-identifying:
 * same origin and path as the advertised base, no userinfo, and exactly one
 * non-empty `token` query parameter. Anything else is ignored.
 *
 * @param {unknown} entries
 * @param {unknown} base
 * @returns {string | null}
 */
export function selectEntryUrl(entries, base) {
  if (!Array.isArray(entries) || typeof base !== 'string' || base === '') return null
  let root
  try {
    root = new URL(base)
  } catch {
    return null
  }
  if (root.protocol !== 'http:' && root.protocol !== 'https:') return null
  if (root.username !== '' || root.password !== '') return null

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || typeof entry.url !== 'string') continue
    let candidate
    try {
      candidate = new URL(entry.url)
    } catch {
      continue
    }
    if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') continue
    if (candidate.username !== '' || candidate.password !== '') continue
    if (candidate.origin !== root.origin || candidate.pathname !== root.pathname) continue
    const tokens = candidate.searchParams.getAll('token')
    if (tokens.length !== 1 || tokens[0] === '') continue
    return candidate.href
  }
  return null
}

/**
 * @param {object} ctx Cordis plugin context
 * @param {{ baseUrl?: string, outputFile?: string }} [config]
 */
export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const outputFile = config.outputFile || join(home, 'siyuan-web-url.json')
  const instanceId = randomUUID()
  let disposed = false
  let writeChain = Promise.resolve()

  const warn = () => {
    ctx.logger?.warn?.('siyuan-trex: could not publish web url')
  }

  const readOrigin = () => {
    if (config.baseUrl) return config.baseUrl
    try {
      const web = ctx.webServer ?? (typeof ctx.get === 'function' ? ctx.get('webServer') : undefined)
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

  const collectEntryUrl = (base) => {
    const entries = []
    // DSH's own web-app and remote-connection collect entries this way: emit on
    // the webServer object with the advertised base and a fresh mutable list.
    ctx.emit(ctx.webServer, 'webserver/entry-url', base, entries)
    return selectEntryUrl(entries, base)
  }

  const publishOnce = async () => {
    if (disposed) return
    const base = readOrigin()
    // 拿不到真实端口就不写：写一个猜的端口只会让侧栏连错地方。
    if (base === null) return
    const url = collectEntryUrl(base)
    if (url === null || disposed) return
    const record = {
      url,
      base,
      updatedAt: new Date().toISOString(),
      // 进程号让读者能判断「写这行记录的进程还在不在」；思源侧拿它做存活探测的兜底
      pid: process.pid,
      instanceId,
    }
    const temp = `${outputFile}.${process.pid}.${instanceId}.tmp`
    await mkdir(dirname(outputFile), { recursive: true })
    try {
      await writeFile(temp, JSON.stringify(record, null, 2), { mode: 0o600 })
      if (disposed) {
        await unlink(temp).catch(() => {})
        return
      }
      await rename(temp, outputFile)
    } catch {
      await unlink(temp).catch(() => {})
      warn()
    }
  }

  const publish = () => {
    // Serialize overlapping refreshes. A failure in one publish stays inside
    // this chain and never becomes an unhandled rejection.
    writeChain = writeChain.then(() => publishOnce().catch(warn))
    return writeChain
  }

  const cleanup = async () => {
    if (disposed) return
    disposed = true
    await writeChain
    try {
      const raw = JSON.parse(await readFile(outputFile, 'utf8'))
      // 只删除自己写下的记录：另一个 DSH 进程可能已经用同一路径写了新记录。
      if (raw && raw.instanceId === instanceId) await unlink(outputFile)
    } catch {
      // 记录不存在或不可读：没有可清理的东西
    }
  }

  const timers = RETRY_DELAYS_MS.map((delay) => setTimeout(() => { void publish() }, delay))
  const refresh = setInterval(() => { void publish() }, REFRESH_MS)

  ctx.effect(() => () => {
    for (const timer of timers) clearTimeout(timer)
    clearInterval(refresh)
    // 记录是「我还活着」的广告，不是缓存。正常卸载时只有本实例写下的那份
    // 才删除；崩溃留下的残留由思源侧的地址探测兜底。
    return cleanup()
  })
}
