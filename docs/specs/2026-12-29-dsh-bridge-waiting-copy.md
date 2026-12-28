# DSH 侧栏等待占位重排为状态化占位（方案 C，已批准待实施）

## 背景与目标

- 思源插件「霸王龙工具箱」的 AI 侧边栏（`src/func/dsh-bridge/`）把 DeepSeek Harness（DSH）嵌进右侧 dock。DSH 未就绪时 dock 显示占位层。
- 现状占位文案长达三段，且是历史残留：
  - 等待层（`dock-layout.ts:60-68`）：「请先启动 AI Agent Web」+「等待服务启动中...」+ 淡色 `.ai-url` 全文 + 一段讲 `dsh web` 启动输出、复制带 `?token=` 的 URL、cookie 30 天有效期的说明。
  - 无地址说明面板（`dock-controller.ts:230-234`）：教用户确认加载 `siyuan-web-url` 行、去「插件设置 → AI 侧边栏 → 接入 DeepSeek Harness」。
  - 认证说明面板（`dock-controller.ts:224-229`）：「DeepSeek Harness 还没接上」+ 去设置页接入的指引。
- 地址现在由 `dsh-bundle` 的 `siyuan-web-url` 行写入 `~/.dsh/siyuan-web-url.json`、思源侧自动读取（`dsh-token.ts`），用户无需、也无法在设置页手工填地址；旧文案里的「填到设置里」「30 天后」等指引已过时，而且 `.ai-url` 把带 `token=` 的完整地址明文铺在界面上。
- 目标：用最简且正式的方式重排——**一个状态化占位**（图标 + 单行标题 + 单行提示），去掉等待层的长段落与地址显示，技术细节只留在设置页与诊断信息。
- 成功信号：三种未就绪状态各自只有一句标题与一句提示；侧栏 DOM 不再含 token、URL、`dsh web`、`cookie`、`siyuan-web-url` 等字样；加载成功与认证/重试/拖拽注入等既有行为不变。

## 范围与非目标

修改：
- [`src/func/dsh-bridge/dock-layout.ts`](../../src/func/dsh-bridge/dock-layout.ts)：把 `waitingEl` 与 `authEl` 两套 DOM 合并为一个共享占位（图标 + 标题 + 提示 + 可选按钮），删除长段落与 `.ai-url`。
- [`src/func/dsh-bridge/dock-controller.ts`](../../src/func/dsh-bridge/dock-controller.ts)：`setOverlay` 改为由状态驱动同一占位的标题、提示、按钮显隐；三态文案见「设计」。
- 必要时新增纯函数模块（如 `src/func/dsh-bridge/dock-copy.ts`）承载三态文案，供单测直接加载；以及 [`scripts/tests/`](../../scripts/tests/) 下新增/更新测试。
- 如实现需要，更新 [`README.md`](../../README.md) 中「拿不到地址就明说」等描述以与新行为一致。

非目标：
- 不改地址解析（`dsh-token.ts`）、记录格式、bundle 发布（`dsh-bundle/`）、免登录/认证流程与「用浏览器打开」的实际动作（`openExternally`）。
- 不改设置页布局与 `bootstrap-summary.ts` 的状态摘要；设置页继续保留接入入口与诊断细节。
- 不改拖拽/注入/发送、触发条件、重试间隔与超时、dock 尺寸与定位。
- 不引入新依赖、新图标资源或动画。

## 需求与验收

三个状态共享同一占位（图标 + 标题 + 提示）；按钮仅 `auth` 显示；`media` 时占位隐藏。

| 状态 | 触发条件（现有代码） | 标题 | 提示 | 按钮 |
|---|---|---|---|---|
| waiting | 有可用地址、媒体正在加载或失败后自动重试（`createMedia`、`onFail`、`startRetry`，`dock-controller.ts:594/607`） | 正在连接 DeepSeek Harness… | 连接就绪后会自动打开。 | 无 |
| missing | 记录缺失或损坏（`resolveDshEndpoint` 返回 missing，`createMedia` 首次调用，`dock-controller.ts:586`） | 尚未获取 DeepSeek Harness 地址 | 请确认 DeepSeek Harness 正在运行并已接入本插件。 | 无 |
| auth | 加载后的页面正文匹配 `authentication required`（`settleLoaded`，`dock-controller.ts:277`） | 需要登录 DeepSeek Harness | 请先用浏览器打开完成登录，再回到这里。 | 「先用浏览器打开」 |
| media | 加载成功且非认证页 | 占位整体隐藏（不渲染、不可聚焦） | — | — |

验收（Given / When / Then）：
1. **waiting**：Given 记录为可用带 token 地址、`createMedia` 已执行但媒体尚未 `did-finish-load`（或 `did-fail-load` 后进入重试），When 渲染 dock，Then 只可见标题「正在连接 DeepSeek Harness…」与提示「连接就绪后会自动打开。」；按钮不可见；DOM 文本不含 `token`、`?token=`、地址、`dsh web`、`cookie`、`30 天`、`.ai-url`。
2. **missing**：Given `siyuan-web-url.json` 不存在或不是合法记录，When 渲染 dock，Then 只可见标题「尚未获取 DeepSeek Harness 地址」与提示「请确认 DeepSeek Harness 正在运行并已接入本插件。」；按钮不可见；不含 `siyuan-web-url`、`插件设置`、`接入 DeepSeek Harness` 字样；且仍按既有 3 秒轮询在记录出现后自动加载（行为不变）。
3. **auth**：Given 加载后的页面正文含 `authentication required`，When `settleLoaded` 结束且没有可自动重连的新地址，Then 标题为「需要登录 DeepSeek Harness」、提示为「请先用浏览器打开完成登录，再回到这里。」、按钮「先用浏览器打开」可见；点击仍走 `openExternally()`。
4. **media**：Given 加载成功且非认证页，When `settleLoaded` 结束，Then 占位隐藏；拖拽注入与 `sendText` 行为与现状一致（`authGated` 为真时 `sendText` 仍降级为剪贴板）。
5. **状态切换不残留**：waiting → auth/missing/media、auth → waiting 之间切换时，标题/提示/按钮显隐完全由当前状态决定，不出现上一状态的文字；dispose 后无遗留监听器/定时器。
6. **安全**：新实现写入标题/提示一律用 `textContent`（不再用 `innerHTML` 拼文案）；DOM 中不出现 token 或带 token 的 URL。

## 设计

- 把 `DockLayout` 从 `{ waitingEl, authEl, authTitleEl, authDetailEl, authOpenBtn }` 收敛为一个共享占位元素（实现命名：`placeholderEl`，含 `.dsh-placeholder-title`、`.dsh-placeholder-hint` 与 `browserOpenBtn`），保留 `dropHint` 与 `mediaContainer` 的层级关系不变（占位 z-index 仍低于拖拽提示）。
- 新增纯函数 `placeholderCopy(state)`（实现于 `dock-copy.ts`）返回 `{ title, hint, showBrowserButton }`，把文案从 DOM 构建与控制器里提出来，便于在现有 Node type-stripping 单测中直接断言；同一模块的 `applyPlaceholder` 负责把状态写到占位并控制按钮显隐。
- `setOverlay(state)` 变为：`media` 隐藏占位；其余状态写入 `placeholderCopy(state)` 并设置按钮显隐。不再读写 `.ai-url`，不再使用 `waitingEl`/`authEl` 两套元素。
- 三态共用现有 info 圆圈图标（可沿用 48px 或按实现微调，但不新增动画）；标题沿用现有 15–16px/500 字重、提示 12px/0.7 透明度，宽度上限沿用 `max-width: 340px` 以适配窄 dock。
- 触发点不变：`createMedia` 的 `missing`/`waiting`、`onFail`、`settleLoaded` 的 `auth`/`media`，以及 `rebuildMedia`；`bindAuthPanel` 仍只绑定一次按钮点击。

## 边界与失败

- 窄宽度下提示允许自然换行，但不主动拆成多段；超出宽度不出现横向滚动（沿用现有 `word-break`/居中布局能力）。
- 无地址时的轮询（`startEndpointWatch`，3 秒）与加载失败重试（`startRetry`，3 秒）保持原样；本改动不引入新的定时器。
- `auth` 下若记录已变更到新地址仍自动重连一次（`authRetryDone` 逻辑不变），重连期间回到 waiting 占位；重连失败仍显示 auth 占位。
- 非 webview（浏览器 iframe）载体：`detectAuthGate` 返回 false，不会进入 auth 状态；此路径行为不变。

## 质量属性

- 安全：占位不再渲染地址与 token；文案写入由 `innerHTML` 改为 `textContent`。
- 可访问性：占位为静态说明文本，不抢焦点、不拦截指针（保持 `pointer-events` 默认，不影响拖拽覆盖层与媒体交互）。
- 兼容性：不新增依赖；继续使用 SiYuan 主题变量 `--b3-theme-on-surface` / `--b3-theme-background`，适配浅色/深色主题。

## 依赖与假设

- 真实生效依赖本机思源客户端的插件部署（`pnpm build` 后由既有发布流程更新）；当前思源内核未运行（http://127.0.0.1:6806 拒绝连接），因此 `pnpm run e2e:ui` 本次不可执行，须在思源运行时补验。
- 假设「设置页继续保留接入入口与诊断细节」足够承载原长段落里的信息；若后续希望在侧栏提供「打开设置」入口，属于新的范围扩展，不在本次内。

## 方案决策

- 选定 **C：状态化占位重排**（用户确认）。理由：只剩图标 + 一句标题 + 一句提示，最规整正式，同时彻底消除把完整带 token 地址明文渲染的问题。
- 拒绝 A（状态化一句话但保留淡色地址/较长说明）：仍保留多余层级与敏感地址显示。
- 拒绝 B（只改文案、保留三段结构）：改动最小但不规整，等待层结构仍是多段长文。
- 与「使用现有 info 图标而不新增加载动画」的取舍：避免为等待态引入新视觉资产与样式复杂度；后续若要加载动画可单独立项。

## 测试与发布验证

| 入口 | 结果 | 说明 |
|---|---|---|
| `node --experimental-strip-types scripts/tests/test-dsh-bridge-placeholder.ts` | 通过（46/46） | 三态文案、按钮显隐、状态切换、`media` 隐藏与文案不含技术细节/敏感词 |
| `pnpm test` | 19/20 文件通过 | 唯一失败 `test-oembed-e2e.ts` 需本机思源内核运行（当前未启动），与本次改动无关 |
| `pnpm build` | 通过 | `dist/index.js` 含新三态文案；旧长文案（`请先启动 AI Agent Web`、`等待服务启动中`、`dsh web`、`30 天内`）已从产物消失 |
| `npx tsc --noEmit -p .` | 改动的 dock 文件 0 报错 | 仓库已有 100 条无关历史报错 |
| `pnpm run e2e:ui` | 未执行 | 需思源运行；当前内核未启动，作为证据缺口 |

真机待补验：在真实思源中确认三态占位的显示/切换，以及媒体加载成功后侧栏恢复可用并保留拖拽注入。部署新构建到本机思源插件目录属正常发布步骤（未在本次自动执行）。


## 实质性未决事项

0。

## 实施切片

1. 新增文案纯函数与单测（`dock-copy.ts` + `test-dsh-bridge-placeholder.ts`，按 `test-*.ts` 命名会被 `run-all.mjs` 自动发现），只断言文案与按钮显隐。
2. 改 `dock-layout.ts` + `dock-controller.ts` 合并占位并接入纯函数；跑 `pnpm test`（排除需思源的环境项）与 `pnpm build`。
3. 思源运行时跑 `pnpm run e2e:ui` 并在真机侧栏核对三种状态；部署新构建到本机思源插件目录（属正常发布步骤）。
