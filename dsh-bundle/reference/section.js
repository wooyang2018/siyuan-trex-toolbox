/**
 * 块引用的读法约定 —— 一段系统提示的纯数据。
 *
 * 单独放一文件而不是塞进 `index.js`：它是 `{name, order, text}` 常量，没有副作用，
 * 单测可以直接 import 断言，不用起假 ctx。
 *
 * 为什么需要它：思源拖进会话的 `<siyuan-block …/>` 只是一行引用，正文留在库里。
 * DSH 自己的 `@file` 引用同样只插路径、不读内容，但它配了 `FILE_REFERENCE_PROMPT`
 * 要求模型「读之前不许声称看过」；块引用此前没有这段，于是模型要么凭 ID 猜正文，
 * 要么反过来要用户粘贴整段笔记。下面四段就是照 `@file` 的契约写的。
 *
 * `interpolate: false` 是必须的：文本里有尖括号与引号，插值器会把 `{{…}}` 当变量。
 */
export const REFERENCE_SECTION = {
    name: 'siyuan-reference',
    order: 60,
    interpolate: false,
    text: `A line of the form <siyuan-block id="..." type="..." /> inside a conversation is a reference to a SiYuan block, not the content of that block. The line carries the block id and a few locating attributes; it carries no body text. Nothing may be quoted, summarized or described from such a line alone.

Before you say anything about a block that a line points at, read it with the mcp__siyuan__block tool using the get_kramdown action and the id from the line. Asserting what a block contains without having read it in this session is an error, even when the id, the type or the anchor text looks familiar.

Get the body yourself instead of asking the user to paste it. One get_kramdown call returns the block, and that call is the source of truth; a retyped or remembered version of the text is not.

The remaining attributes locate the block and nothing else. selection="a-b" marks a range inside the block, counted in Unicode code points from the start of the block's text content; it is not an offset into the anchor summary, which is whitespace-collapsed and truncated. It narrows the fragment you should focus on and never changes the block id. doc="..." is the id of the document that owns the block. root="..." is the id of that document's root block. hpath="..." is the human readable notebook path. anchor="..." is a short summary of the block's opening text, present only to tell similar blocks apart. None of these values is content, and none of them replaces reading the block.`,
}
