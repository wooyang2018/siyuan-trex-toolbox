/**
 * 在 DeepSeek Harness 自己的 Electron 运行时里执行插件安装。
 *
 * 为什么需要独立进程：桌面 profile 的 `package.json` 在 `app.asar` 里，只有
 * DSH 的 Electron 二进制能读；普通 Node 打开该路径会失败。所以由思源插件
 * spawn 本文件，环境设 `ELECTRON_RUN_AS_NODE=1`。
 *
 * 为什么不自己写 package.json：`dsh` 的 CLI 对 `desktop` profile 有守卫
 * （`rejectElectronProfile`），但守卫只由 `parseDshArgs(argv, version,
 * manageDesktopProfile)` 的第三个参数开启，而 `lib/bin.js` 导出 `runCli`
 * （`bin.ts` 里 `const { manageDesktopProfile, ... } = options`）。直接调用它
 * 就是 Host 自己的安装代码：取 `package.json.lock`、跑兼容性预检、`pnpm add`、
 * 建链接，并把新依赖写进 `dsh.profile.bundles`。
 *
 * **结论为什么写文件**：`runCli` 的 `plugin` 分支是
 * `process.exit(await runPlugin(...))` —— 它后面的代码（包括「打印结果」）
 * 永远不会执行，stdout 里只有 pnpm 自己的输出。所以调用方传入 `resultFile`，
 * 本脚本在 `process.on('exit')` 里同步落盘 `{ok, exitCode}`；stdout 只作为
 * 老调用方的兼容通道。
 *
 * 用法：
 *   ELECTRON_RUN_AS_NODE=1 "<DSH 可执行文件>" dsh-install-helper.mjs '<json>'
 *
 * json: { op: 'add' | 'remove', profile: string, target: string,
 *         packageName?: string, resultFile?: string }
 *
 * remove 用 packageName，add 用 target：`pnpm add` 收目录路径，`pnpm remove`
 * 只收包名，把路径交给它只会得到 exit 1。
 */

import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SPEC_ARG = process.argv[2]

/** 输出一行 JSON 结果，保持 stdout 只承载结果（兼容老调用方） */
function report(payload) {
    process.stdout.write(`${JSON.stringify(payload)}\n`)
}

if (!SPEC_ARG) {
    report({ ok: false, error: 'missing-spec', message: '需要一个 JSON 参数' })
    process.exit(2)
}

let spec
try {
    spec = JSON.parse(SPEC_ARG)
} catch (error) {
    report({ ok: false, error: 'bad-spec', message: String(error) })
    process.exit(2)
}

const { op, profile, target, packageName, resultFile } = spec ?? {}
if ((op !== 'add' && op !== 'remove') || typeof profile !== 'string' || !profile || typeof target !== 'string' || !target) {
    report({ ok: false, error: 'bad-spec', message: '需要 { op: add|remove, profile, target }' })
    process.exit(2)
}
// pnpm add 收路径，pnpm remove 只收包名 —— 传路径会得到 exit 1（"Command failed"）。
const removeTarget = typeof packageName === 'string' && packageName ? packageName : null
if (op === 'remove' && !removeTarget) {
    report({ ok: false, error: 'bad-spec', message: 'remove 需要 packageName（pnpm remove 只认包名）' })
    process.exit(2)
}

/** 结论落盘：`process.exit` 之后仍会触发 exit 事件，这里必须是同步写 */
function writeResult(payload) {
    if (typeof resultFile !== 'string' || !resultFile) return
    try {
        writeFileSync(resultFile, `${JSON.stringify(payload)}\n`, 'utf8')
    } catch {
        // 结果文件写不了：调用方会退回 stdout 约定，不额外打扰用户
    }
}

process.on('exit', (code) => {
    writeResult({ ok: code === 0, exitCode: code, op, profile })
})

/** 依据当前可执行文件推出 asar 里的 CLI 入口 */
function asarEntry() {
    return join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules',
        '@deepseek-ai', 'dsh', 'lib', 'bin.js')
}

async function main() {
    const entry = asarEntry()
    // 裸 Windows 路径 import 会报 ERR_UNSUPPORTED_ESM_URL_SCHEME；
    // pathToFileURL 又会把 asar 段编码成 loader 不认识的转义，所以直接拼。
    const url = `file:///${entry.replace(/\\/gu, '/')}`

    let module
    try {
        module = await import(url)
    } catch (error) {
        report({ ok: false, error: 'cli-unavailable', message: `${entry}: ${error}` })
        process.exit(1)
    }
    if (typeof module.runCli !== 'function') {
        report({ ok: false, error: 'cli-unsupported', message: `${entry} 未导出 runCli，此 DSH 版本不支持` })
        process.exit(1)
    }

    // runCli 自己解析 process.argv，所以按 launcher 的形态摆好。
    // add 用暂存目录路径；remove 必须用包名，pnpm 不接受路径。
    const argument = op === 'remove' ? removeTarget : target
    process.argv = [process.execPath, 'dsh', 'plugin', '--profile', profile, op, argument]
    try {
        await module.runCli({ manageDesktopProfile: true })
    } catch (error) {
        report({ ok: false, error: 'install-failed', message: String(error?.message ?? error) })
        process.exit(1)
    }
    // runCli 的 plugin 分支以 process.exit 收尾，正常走不到这里；
    // 保留一行兜底输出，防止未来版本改成正常返回时调用方拿不到任何信号。
    report({ ok: true, op, profile, target })
}

await main()
