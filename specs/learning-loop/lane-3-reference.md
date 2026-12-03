# Lane 3：思源侧引用补上下文

仓库根目录：`E:\Workspace\Developing\siyuan-trex-toolbox`。先读 `specs/learning-loop/SPEC.md` 第 4 节。

## 背景（为什么改）

现在拖块进 DSH 只得到 `<siyuan-block id=… type=… doc=… anchor=… />`；拖选区则**只发纯文本**，连「这是哪一块」都没有。DSH 自己的 `@file` 引用虽然也只是一行文本，但它给了模型明确的读法约定（见 SPEC 第 4 节），而我们连定位信息都不全。

目标：让 DSH 拿到「哪一块、哪篇文档、选的是第几个到第几个字符」，从而不必反问。

## 交付

1. `src/func/dsh-bridge/block-payload.ts`
   - `BlockMeta` 增加可选 `selection?: string`（形如 `12-48`）。
   - 默认模板改为：
     ```
     <siyuan-block id="{id}" type="{type}" doc="{doc}" anchor="{anchor}"{selection} />
     ```
   - `formatBlockReference` 支持 `{selection}` 占位：有值时渲染为 ` selection="12-48"`，无值渲染为空串；随后沿用既有的「空属性整段删掉」逻辑（注意不能把 `{selection}` 留下的双空格带进结果，已有 `collapse` 兜底，但要写用例证明）。
   - **兼容**：用户自定义模板里没有 `{selection}` 时行为不变。

2. `src/func/dsh-bridge/drag-payload.ts`
   - 新增 `selectionOffsets(selection, blockEl): string`：仅当选区**完整落在同一个块内**时，返回 `起-止`（以块文本为基准的字符偏移，按码点算）；跨块或取不到返回 `''`。
   - 纯函数、不碰网络；用 `range.cloneRange()` + `setStart(blockEl, 0)` 量「选择起点之前的字符数」。

3. `src/func/dsh-bridge/dock-controller.ts`
   - `onDragStart` 记录选区偏移（复用 `activeDragMeta`）。
   - drop 时：若发的是选中文本且 `cfg.selectionRef !== false`，插入内容改为 `文本 + '\n\n' + 引用行`（引用行带 `selection`）；关掉则保持旧行为（只发文本）。
   - 发整块引用时把 `selection` 一并带上（若有）。

4. `src/func/dsh-bridge/index.tsx` + `src/func/dsh-bridge/settings/drag-payload-section.tsx`
   - `DockConfig` 增加 `selectionRef: boolean`（默认 `true`），持久化到 `dsh-bridge-config.json`（沿用现有 `saveConfig`）。
   - 设置面板加一个开关：「拖选区时附带块定位」。

5. 测试
   - `scripts/tests/test-dsh-bridge-drag.ts` 增加用例：偏移计算（单块内、跨块、无选区）、模板渲染（有/无 selection、自定义模板兼容）。
   - `scripts/e2e/scenarios/drag.mjs`（若已存在则改，不存在则新建并注册到 `scripts/e2e/settings-ui.mjs`）：真实拖一次块，断言插进输入框的文本含 `id=` 与 `doc=`；有选区时含 `selection=`。

## 硬约束

- **不许**让拖拽路径新增网络请求（`dragstart` 里只读 DOM）。拿不到就省略字段。
- **不许**改变 `blockDragPayload: 'markdown'` 的既有行为。
- 旧的用户模板必须继续可用（未知占位符不报错、不残留空属性）。
- 只改上述文件；`cordis.patch.yml`、`package.json`、`dsh-bundle/**` 不归你。
- 注释用中文、写「为什么」；类型检查 `npx tsc --noEmit -p .` 只要求你改的文件无新增报错。

## 完成标准

`pnpm test` 全绿；`pnpm run e2e:ui` 全绿（先 `pnpm build` + `pnpm run deploy`，等 UI 重载完成再跑）；回复：改了哪些文件、测试结论、以及任何需要我改 spec 的偏差。
