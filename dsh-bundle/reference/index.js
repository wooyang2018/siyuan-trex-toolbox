/**
 * 引用方言的读法约定（`siyuan-reference` 行）。
 *
 * 思源把块拖进会话时只插一行 `<siyuan-block …/>`，正文留在库里 —— 与 DSH
 * 自己的 `@file` 引用同构：引用是地址，不是内容。区别在于 `@file` 自带
 * `FILE_REFERENCE_PROMPT` 告诉模型「读之前不许声称看过」，块引用此前没有。
 * 于是模型要么凭 ID 猜正文，要么反过来要用户粘贴整段笔记，两条都偏离设计。
 *
 * 这一行只贡献系统提示，不注册工具、不监听事件、不读写文件：真正的数据访问
 * 全部走思源内核自己的 HTTP API（会话里由 `mcp__siyuan__*` 提供），
 * 这样同一份能力在 DSH 之外的 MCP 客户端上也能用。
 *
 * DSH 0.3 把提示段按 `order` 升序排列（相同 order 再按名字）。这里保留
 * `order: 60`，名字 `siyuan-reference` 保证排序稳定、不依赖注册顺序。
 */
import { REFERENCE_SECTION } from './section.js'

/** 没有系统提示服务就不启动：配置里删掉 dsh-system-prompt 时整行安静地不激活 */
export const inject = ['systemPrompt']

export function apply(ctx) {
    // 注册是 effect 拥有的：行被禁用或插件卸载时，这段话随之消失
    ctx.effect(() => ctx.systemPrompt.section(REFERENCE_SECTION))
}
