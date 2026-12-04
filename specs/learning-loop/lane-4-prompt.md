> 归档说明：本条轨道已并入 `siyuan-agent` 行（`dsh-bundle/agent/`），原文保留作为当时的任务书。`siyuan-reference` 现在是该行内部的提示段常量（`agent/reference.js`），不再单独成行。

# Lane 4：DSH 侧的引用读法约定

仓库根目录：`E:\Workspace\Developing\siyuan-trex-toolbox`。先读 `specs/learning-loop/SPEC.md` 第 4 节。

## 背景

DSH 的 `@file` 引用同样只是**一行文本**，但它配了一段提示词（`FILE_REFERENCE_PROMPT`）告诉模型：引用不等于内容，**读之前不许声称看过**。我们的 `<siyuan-block …/>` 没有这段约定，所以模型可能凭 ID 猜内容，或者反过来要求用户粘贴正文。

## 交付

1. `dsh-bundle/reference/index.js`（新建）

```js
export const inject = ['systemPrompt']

export function apply(ctx) {
    ctx.effect(() => ctx.systemPrompt.section({
        name: 'siyuan-reference',
        order: 60,
        interpolate: false,        // 文本里有 <…> 与「{」，不需要变量插值
        text: `…`,
    }))
}
```

段文本（英语，进模型提示词，直接写进文件，不要模板化）：

- 会话里出现 `<siyuan-block …/>` 表示**思源块引用**，不是内容；
- 引用任何块之前，先用 `mcp__siyuan__block` 的 `get_kramdown` 读取它；未读就断言内容属于错误；
- 块正文由你自己取，不要让用户粘贴；`selection="a-b"` 是块内字符偏移（按码点），只影响你聚焦的片段，不改变块 ID；
- `doc=` 是文档 ID，`anchor=` 是块首段摘要，两者都只用于定位。

2. `dsh-bundle/docs/DETAIL.md` 新增一节「SiYuan block references」：说明引用行长什么样、上面四条规则、以及它由哪一行插件注入。

3. 只改这两个文件。**不要**碰 `cordis.patch.yml`（主线的 Lane 0 已经加好了 `siyuan-reference` 行）。

## 约束

- `text` 必须是纯 ASCII 英文句子，不要中文，不要 markdown 语法糖（会被拼进系统提示）。
- 不要注册变量、不要监听事件、不要读文件/网络。
- `order: 60` 固定（在 DSH 自己的工具说明之后、技能之前）。

## 完成标准

- `node -e "import('./dsh-bundle/reference/index.js').then(m=>{ if(typeof m.apply!=='function') process.exit(1) })"` 通过（说明模块可加载、导出 apply）。
- 自己写一个 20 行内的自检：用一个假 ctx（`{ systemPrompt: { section: (s)=>{ captured = s } }, effect: (fn)=>fn() }`）调用 `apply`，断言 `captured.name === 'siyuan-reference'`、`order === 60`、`interpolate === false`、文本包含 `siyuan-block`、`get_kramdown`、`mcp__siyuan__block`。把自检放进 `scripts/tests/test-reference-prompt.mjs`（这是允许你新建的第三个文件）。

回复：文件清单、自检输出、与 spec 的偏差。
