/**
 * 复习（riff）工具行的入口。
 *
 * 三个工具按「资源」分组而不是按端点，理由与 DSH 的 `user-actions.md` 一致：
 * 牌组、卡片、作答是三件不同的事，各带一个 `action`；端点全部 1:1 透出，
 * 不在这里做业务化裁剪 —— 模型要的是「思源有什么」，不是我们的取舍。
 *
 * 每个工具一个文件（`deck.js` / `cards.js` / `review.js`），入口只负责把
 * 共享的内核客户端注入进去并登记。这样三组工具可以并行开发、单独卸载。
 */
import { createKernelClient, resolveKernelConfig } from '../siyuan-api.js'
import { deckTool } from './deck.js'
import { cardsTool } from './cards.js'
import { reviewTool } from './review.js'

/** 没有工具服务就不启动：配置里删掉 dsh-tools 时整行安静地不激活 */
export const inject = ['tools']

/** 行配置：地址/超时之外不放 token（token 走环境变量，避免落进 profile 的 patch） */
export const Config = {
    apiUrl: { type: 'string' },
    timeoutMs: { type: 'number' },
}

export function apply(ctx, config = {}) {
    const { base, token, timeoutMs } = resolveKernelConfig(process.env, config)
    const client = createKernelClient({ base, token, timeoutMs })

    for (const tool of [deckTool(client), cardsTool(client), reviewTool(client)]) {
        // 每个登记都是 effect 拥有的：插件卸载或行被禁用时自动撤销
        ctx.effect(() => ctx.tools.register(tool))
    }

    ctx.logger?.info?.(`siyuan-review: ${client.describe().base} (token: ${client.describe().hasToken ? 'yes' : 'no'})`)
}
