/**
 * 引用方言的读法约定。
 *
 * 思源把块拖进会话时只插一行 `<siyuan-block …/>`，正文留在库里 —— 与 DSH
 * 自己的 `@file` 引用同构：引用是地址，不是内容。区别在于 `@file` 自带
 * `FILE_REFERENCE_PROMPT` 告诉模型「读之前不许声称看过」，块引用此前没有。
 * 于是模型要么凭 ID 猜正文，要么反过来要用户粘贴整段笔记，两条都偏离设计。
 *
 * 这个插件只贡献一个系统提示段：不注册变量、不监听事件、不读写文件。
 * `order: 60` 把这段放在 DSH 自己的工具说明之后、技能之前。
 * `interpolate: false` 是必需的：正文里含 `<…>` 与 `"…"`，插值器会把 `{{…}}`
 * 当变量引用，一旦模板演化出括号就会把一个格式错误的提示送进模型。
 */

/** 没有系统提示服务就不启动：配置里删掉 dsh-system-prompt 时整行安静地不激活 */
export const inject = ['systemPrompt']

export function apply(ctx) {
    ctx.effect(() => ctx.systemPrompt.section({
        name: 'siyuan-reference',
        order: 60,
        interpolate: false,
        text: `A line of the form <siyuan-block id="..." type="..." /> inside a conversation is a reference to a SiYuan block, not the content of that block. The line carries the block id and a few locating attributes; it carries no body text. Nothing may be quoted, summarized or described from such a line alone.

Before you say anything about a block that a line points at, read it with the mcp__siyuan__block tool using the get_kramdown action and the id from the line. Asserting what a block contains without having read it in this session is an error, even when the id, the type or the anchor text looks familiar.

Get the body yourself instead of asking the user to paste it. One get_kramdown call returns the block, and that call is the source of truth; a retyped or remembered version of the text is not.

The remaining attributes locate the block and nothing else. selection="a-b" marks a range inside the block, counted in Unicode code points from the start of the block's text content; it is not an offset into the anchor summary, which is whitespace-collapsed and truncated. It narrows the fragment you should focus on and never changes the block id. doc="..." is the id of the document that owns the block. root="..." is the id of that document's root block. hpath="..." is the human readable notebook path. anchor="..." is a short summary of the block's opening text, present only to tell similar blocks apart. None of these values is content, and none of them replaces reading the block.`,
    }))
}
