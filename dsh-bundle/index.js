/**
 * Publishes this process's tokenized web URL so other local apps can open the
 * DeepSeek Harness web GUI.
 *
 * DeepSeek Harness announces its web entries through the official
 * `webserver/entry-url` event. The token authentication plugin contributes the
 * launch-token URL by appending to the entries the host passes to that event.
 * This row never reads credentials or builds a URL itself: it only collects
 * entries contributed by others and accepts a same-origin, same-path entry
 * carrying exactly one non-empty `token` query parameter. No acceptable entry
 * means no record; the sidebar then reports that no address is known instead
 * of guessing a port.
 *
 * The host dispatches the event synchronously, and WebApp dispatches it on
 * startup only. A row loaded later (by HMR after install, enable or update)
 * therefore misses that startup dispatch. On activation this row collects the
 * entries once more through the same official event, using the advertised
 * base from the official `webApp` service. Dispatching on the `webServer`
 * subject is the same call WebApp makes; the row never calls
 * `webServer.getOrigin()` or reads `DSH_WEB_URL`. It still subscribes to the
 * event, so a late startup dispatch and an acquisition both land.
 *
 * The row defers reading the entries by a microtask so it sees contributions
 * from listeners registered after it, regardless of plugin discovery order.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Pick the entry URL for `base` from the entries contributed to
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
 * Collect the current entry URL through the official `webserver/entry-url`
 * event. Returns null when the host has no advertised base (WebApp not
 * mounted or listener not yet bound), no WebServer, or no acceptable entry.
 *
 * @param {object} ctx Cordis plugin context
 * @returns {{ url: string, base: string } | null}
 */
export function collectCurrentEntry(ctx) {
  let base
  try {
    // 只通过 ctx.get() 可选访问：未声明 inject 时直接读属性会抛错。
    const webApp = typeof ctx.get === 'function' ? ctx.get('webApp') : undefined
    if (!webApp || typeof webApp.getAdvertisedUrl !== 'function') return null
    base = webApp.getAdvertisedUrl()
  } catch {
    return null
  }
  if (typeof base !== 'string' || base === '') return null
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (!webServer || typeof ctx.emit !== 'function') return null
  const entries = []
  try {
    ctx.emit(webServer, 'webserver/entry-url', base, entries)
  } catch {
    return null
  }
  const url = selectEntryUrl(entries, base)
  return url === null ? null : { url, base }
}

/**
 * Ask DSH's own HMR service to notice an in-place update of this package.
 *
 * Profile changes (install, enable, disable) are already watched by HMR. An
 * update of the staged package files is not — desktop profiles run with
 * `root: []`, so nothing watches the package directory. This bridge watches
 * only our `package.json`, which the updater commits last after every other
 * file is in place, through the public `hmr.watchConfig()` API. That API owns
 * the watcher and runs its refresh inside `runExclusive`, so the callback is
 * outside our plugin's activation transaction and reconcile never nests.
 * Reconcile evicts our changed module and starts the row again from the new
 * files; the new activation then re-collects the current entry URL.
 *
 * Optional: without HMR (no profile, startup-only host) there is nothing to
 * trigger and the bundle simply waits for the next DSH start.
 *
 * @param {object} ctx Cordis plugin context
 * @param {string} packageDir directory containing this package's package.json
 * @param {{ debounceMs?: number, logger?: { warn?: Function } }} [options]
 * @returns {(() => void) | null} disposer, or null when HMR is unavailable
 */
export function watchPackageUpdates(ctx, packageDir, options = {}) {
  // 只通过 ctx.get() 可选访问：未声明 inject 时直接读属性会抛错。
  let hmr = options.hmr
  try {
    if (hmr === undefined) hmr = typeof ctx.get === 'function' ? ctx.get('hmr') : undefined
  } catch {
    hmr = undefined
  }
  if (!hmr || typeof hmr.watchConfig !== 'function' || typeof hmr.reconcileProfile !== 'function') return null
  const logger = options.logger ?? ctx.logger
  const file = join(packageDir, 'package.json')
  let closed = false
  let running = false
  let dispose = null

  try {
    Promise.resolve(hmr.watchConfig(file, async () => {
      if (closed || running) return
      running = true
      try {
        // watchConfig already runs this callback inside runExclusive; call
        // reconcileProfile directly instead of nesting another transaction.
        await hmr.reconcileProfile()
      } catch {
        logger?.warn?.('siyuan-trex: hot reload failed')
      } finally {
        running = false
      }
    })).then((off) => {
      if (closed) {
        Promise.resolve()
          .then(() => off?.())
          .catch(() => {})
      } else {
        dispose = off
      }
    }).catch(() => {
      logger?.warn?.('siyuan-trex: could not watch package updates')
    })
  } catch {
    return null
  }

  return () => {
    if (closed) return
    closed = true
    if (typeof dispose === 'function') {
      return Promise.resolve().then(() => dispose()).catch(() => {})
    }
  }
}

/**
 * @param {object} ctx Cordis plugin context
 * @param {{ outputFile?: string }} [config]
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

  const publishOnce = async (url, base) => {
    if (disposed) return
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

  const publish = (url, base) => {
    // Serialize overlapping `webserver/entry-url` events. A failure in one
    // publish stays inside this chain and never becomes an unhandled rejection.
    writeChain = writeChain.then(() => publishOnce(url, base)).catch(warn)
    return writeChain
  }

  const onEntryUrl = (base, entries) => {
    // The host dispatches entry-url synchronously and every contributor
    // appends to `entries` in listener order. Read after the dispatch ends so
    // contributions from listeners registered later are included too.
    Promise.resolve().then(() => {
      if (disposed) return
      const url = selectEntryUrl(entries, base)
      if (url === null) return
      void publish(url, base)
    })
  }

  const acquire = () => {
    if (disposed) return
    const current = collectCurrentEntry(ctx)
    if (current === null) return
    void publish(current.url, current.base)
  }

  const cleanup = async () => {
    await writeChain
    try {
      const raw = JSON.parse(await readFile(outputFile, 'utf8'))
      // 只删除自己写下的记录：另一个 DSH 进程可能已经用同一路径写了新记录。
      if (raw && raw.instanceId === instanceId) await unlink(outputFile)
    } catch {
      // 记录不存在或不可读：没有可清理的东西
    }
  }

  ctx.effect(() => {
    const off = ctx.on('webserver/entry-url', onEntryUrl)
    const stopWatching = watchPackageUpdates(ctx, dirname(fileURLToPath(import.meta.url)))
    // HMR reloads this row after install/enable/update while the host keeps
    // running. Collect the current URL now, since the startup dispatch is
    // already past; a startup dispatch that arrives later still applies.
    const activation = Promise.resolve().then(acquire).catch(() => {
      ctx.logger?.warn?.('siyuan-trex: could not collect current web url')
    })
    return () => {
      if (typeof off === 'function') off()
      if (typeof stopWatching === 'function') stopWatching()
      // Stop new publishes synchronously, before any queued microtask runs.
      disposed = true
      return Promise.resolve(activation).then(cleanup)
    }
    // 记录是「我还活着」的广告，不是缓存。正常卸载时只有本实例写下的那份
    // 才删除；崩溃留下的残留由思源侧的地址探测兜底。
  })
}
