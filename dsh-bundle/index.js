/**
 * Publishes this process's tokenized web URL so other local apps can open the
 * DeepSeek Harness web GUI.
 *
 * DeepSeek Harness announces its web entries through the official
 * `webserver/entry-url` event once, after startup settles. The token
 * authentication plugin contributes the launch-token URL by appending to the
 * entries the host passes to that event. This row only subscribes to the
 * event; it never asks the host for a URL, reads credentials, or builds one.
 * It accepts only a same-origin, same-path entry carrying exactly one non-empty
 * `token` query parameter. No acceptable entry means no record; the sidebar
 * then reports that no address is known instead of guessing a port.
 *
 * The host dispatches the event synchronously. This row defers reading the
 * entries by a microtask so it sees contributions from listeners registered
 * after it, regardless of plugin discovery order.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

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

  ctx.effect(() => {
    const off = ctx.on('webserver/entry-url', onEntryUrl)
    return () => {
      if (typeof off === 'function') off()
      return cleanup()
    }
    // 记录是「我还活着」的广告，不是缓存。正常卸载时只有本实例写下的那份
    // 才删除；崩溃留下的残留由思源侧的地址探测兜底。
  })
}
