# 霸王龙工具箱 / Tyrannosaurus Toolbox

<p align="center">
  <img src="icon.png" alt="Tyrannosaurus Toolbox Icon" width="128" height="128">
</p>

<p align="center">
  <a href="https://github.com/wooyang2018/siyuan-trex-toolbox">
    <img src="https://img.shields.io/github/v/release/wooyang2018/siyuan-trex-toolbox?style=flat-square" alt="Release">
  </a>
  <a href="https://github.com/wooyang2018/siyuan-trex-toolbox/blob/main/LICENSE">
    <img src="https://img.shields.io/github/license/wooyang2018/siyuan-trex-toolbox?style=flat-square" alt="License">
  </a>
</p>

一个功能丰富的思源笔记插件，集成了多种实用工具，提升你的笔记体验。

A feature-rich SiYuan Note plugin that integrates various practical tools to enhance your note-taking experience.

## ✨ 功能特性 / Features

### 🖥️ 中键小窗 (Mini Window)
- 使用鼠标中键点击块元素，即可在新的独立小窗口中打开
- 支持居中显示，自动计算窗口位置
- 小窗模式下自动隐藏面包屑和操作按钮，提供更清爽的浏览体验

**适用场景**：快速查看引用内容、对比多个文档内容

### 📑 文档上下文 (Document Context)
- 快速查看和导航父文档、子文档和同级文档
- 支持快捷键快速跳转：
  - `Ctrl+↑`：跳转到父文档
  - `Ctrl+↓`：跳转到子文档
- 可视化展示文档层级关系
- 支持在当前标签页或新标签页打开

**适用场景**：在层级化的笔记结构中快速导航

### 🔗 链接图标 (Link Icon)
- 为外部链接自动添加网站图标
- 支持自定义图标映射
- 美化文档中的超链接显示

### 🔖 链接嵌入 / 书签卡片 (Oembed)
- 把链接转成 oEmbed 嵌入，或 Ghost 风格的书签卡片；再执行一次还原成普通链接
- 入口：斜杠命令（`/oembed`、`/card`）、块菜单、编辑器工具栏

### 🔊 文本朗读 (TTS)
- 桌面端在线朗读当前选中的块、从当前块读到文末，或整篇文档
- 入口：块菜单（朗读选块、朗读到文末）、文档标题菜单（朗读整篇）、顶栏按钮和快捷键 `⌥⌘W`
- 需要联网；可在顶栏切换声源和播放速率

### 🎴 闪卡复习 (SRS)
- 专为 `siyuan-flashcard` 的 L1–L4 卡片模板设计：填空遮词、问答翻面、单选/多选点击判分
- 按范围即时练：文档标题菜单「复习本篇闪卡」、块标菜单「复习此处闪卡」、命令面板「闪卡：复习当前文档」（`⌥R`）
- 今日到期队列 + 每日新卡/复习上限 + 本轮统计；按页/块即时练不占当日额度
- **只做复习**：牌组、卡片浏览与删除仍用思源原生闪卡，本模块不改写卡片内容

### 📌 固定图片 (Pin Image)
- 图片固定和预览功能
- 支持图片缩放和位置调整
- 改善图片浏览体验

### 💬 引用块标注 (Blockquote Callout)
- 为引用块添加特殊样式标注
- 支持多种标注类型（提示、警告、信息等）
- 增强文档的视觉层次

### 🤖 AI 侧边栏 (DSH Bridge)
- 在右侧栏直接嵌入 DeepSeek Harness 的 Web GUI；**只连 DSH**，不再支持其它 AI 网页
- **地址全自动**：DSH 的 Web 端口每次启动都变（13872 / 4246 / 2653 …），`dsh-bundle` 里的 `siyuan-web-url` 行会把当前带 token 的地址写到 `~/.dsh/siyuan-web-url.json`，侧栏直接用它，不需要任何手工填写；DSH 0.4 里安装、启用或更新 bundle 后由宿主热重载并自动重新取得地址，无需重启
- **拿不到地址就明说**：DSH 没启动、未接入、或记录缺失时，侧栏显示指引面板而不是猜一个端口去连
- **拖拽联动**：把选中的文字拖进侧栏只发这段文字；拖整块（块标、图片、表格）只发一行 meta 引用
  `<siyuan-block id="…" type="paragraph" doc="…" anchor="…" />`，由 DSH 自己按 ID 取内容，不搬运整块正文
  （格式是设置里的模板；想恢复整块 Markdown，把「拖块载荷」切成 Markdown）
- 与思源菜单联动，右击即可把上下文交给 DSH：
  - **块标菜单** → `DSH`：发送块的 Markdown 或块 ID
  - **文档标题 / 文档树菜单** → `DSH`：发送「文档 ID + 标题」或整篇 Markdown
  - **编辑器右键** → `DSH`：发送选中内容
- 侧边栏没打开时会自动展开；浏览器端跨域无法注入时降级为复制到剪贴板

**适用场景**：边看笔记边让 AI 润色、翻译、扩写、整理结构，不需要离开思源

### 🧩 DeepSeek Harness 接入 (DSH Bundle)
仓库自带 `dsh-bundle/`，一份 DSH 插件包把思源的三种能力同时装进 DeepSeek Harness：

| 内容 | 作用 |
|---|---|
| `siyuan-mcp` 行 | 接入思源内核内置 MCP 服务，会话获得 `mcp__siyuan__*` 工具（笔记本、文档、块、属性、SQL、搜索、资源） |
| `siyuan-trex-skills` 行 | 注册随包分发的 3 个思源技能，输入 `/` 即可加载 |
| `siyuan-reference` 行 | 向会话注入块引用 `<siyuan-block …/>` 的读法约定（只读提示，不碰数据） |
| `siyuan-web-url` 行 | 订阅 DSH 0.4 的 `webserver/entry-url` 官方入口事件，并在插件（重新）激活时通过官方 `webApp.getAdvertisedUrl()` 再收集一次，把带 launch token 的地址写到 `~/.dsh/siyuan-web-url.json` 供 AI 侧边栏登录；不猜端口、不读凭据；更新后由 HMR 热重载 |

技能全部来自上游 `siyuan-skills`（人工快照，见 [VENDOR.md](dsh-bundle/VENDOR.md)）：`siyuan-markup`、`siyuan-knowledge`、`siyuan-flashcard`。bundle 声明 `engines.dsh: "^0.4.0-rc.1"`，DSH 0.4 系列接受，0.3.x 及更早或 0.5+ 被版本门禁拒绝；`siyuan-mcp` 在思源未启动时不会拖垮整个 bundle，而会按显式的重连策略有限重试（默认 10 次，耗尽后需重载插件或重启 DSH）。`siyuan-web-url` 在 DSH 0.4 中由 HMR 热重载：安装、启用或更新 bundle 后无需重启（从 1.2.0 及更早首次升级到 1.3.0 仍需重启一次，旧版本没有 HMR 监听）；若宿主未启用 HMR，则下次启动生效。

安装后在 DSH 的「插件」页添加本仓库的 `dsh-bundle` 目录即可，HMR 热启用（无 HMR 时下次启动生效）。
全新机器上也可以反过来：装好本思源插件后，到「AI 侧边栏」设置里点「接入 DSH」（DSH 程序路径会自动探测；探测不到就点「选择程序…」用系统文件选择器选，Windows 选 `DeepSeek Harness.exe`、macOS 选 `DeepSeek Harness.app`），插件会自带 `dsh-bundle` 并调 DSH 自己的安装流程写入 profile（DSH 0.4 运行中也可接入，由宿主热启用）。
接入后 profile 依赖的是插件复制到 `~/.dsh/local-bundles/` 的副本，**不会随思源插件更新自动变**：插件升级后设置页会把主按钮换成「更新 bundle」，点一下刷新副本，DSH 0.4 会自动热重载生效（不需要重跑安装，也不会改动你自己 `link:` 的 checkout；无 HMR 时下次启动生效）。
详见 [dsh-bundle/docs/DETAIL.md](dsh-bundle/docs/DETAIL.md)。

### 🔌 WebSocket 集成
- 支持通过WebSocket与外部工具通信
- 可扩展集成第三方服务
- 实时数据同步

### ⚙️ 文档文件工具 (Doc File Tools)
- 文档级别的实用工具集合
- 文件操作辅助功能

### ⌨️ 快捷键管理 (Keymap)
- 自定义快捷键配置
- 状态栏快速访问

### 🍅 番茄钟 (Pomodoro)
- 状态栏按钮紧邻「快捷键」，空闲显示计划时长，运行时显示倒计时
- 点击按钮弹出浮层：环形进度、开始/暂停/跳过/放弃、内置任务切换、今日番茄数与专注时长
- 经典周期：25 分钟专注 + 5 分钟短休，每 4 个番茄后 20 分钟长休；时长与间隔可在设置中调整
- 「查看统计」打开弹窗：历史记录表（可筛选、导出 CSV）、近 7/30 天柱状图、按任务与按文档聚合
- 阶段结束用提示音 + 状态栏闪动 + 思源气泡提醒；记录只存本机设备存储，不写入文档

## 🚀 使用说明 / Usage

### 启用功能模块
1. 点击顶栏的工具箱图标 🔧
2. 选择 `设置`
3. 在设置面板中勾选需要启用的功能模块

### 快速访问
- **顶栏图标**：左键点击显示功能菜单，右键点击打开设置
- **快捷键**：各功能模块支持自定义快捷键（在思源笔记的快捷键设置中配置）
- **右键菜单**：部分功能集成在块菜单和编辑器标题菜单中

### 配置选项
每个功能模块都有独立的配置选项，可以在设置面板中进行调整。

## 🛠️ 开发 / Development

### 技术栈
- **框架**: [SolidJS](https://www.solidjs.com/)
- **构建工具**: Vite
- **语言**: TypeScript
- **API**: SiYuan Plugin API
- **工具库**: @frostime/siyuan-plugin-kits

### 项目结构
```
siyuan-trex-toolbox/
├── src/
│   ├── func/              # 功能模块
│   │   ├── mini-window.ts      # 中键小窗
│   │   ├── doc-context.tsx     # 文档上下文
│   │   ├── link-icon/          # 链接图标
│   │   ├── pin-image/          # 固定图片
│   │   ├── bq-callout/         # 引用块标注
│   │   ├── websocket/          # WebSocket
│   │   ├── docfile-tools.ts    # 文档工具
│   │   ├── keymap.ts           # 快捷键
│   │   ├── dsh-bridge/         # DSH 侧边栏（Dock / 菜单联动 / 拖拽 / 文本注入 / 自动地址）
│   │   │   └── settings/       #   设置面板拆出的部分（接入区 / 拖拽载荷 / 诊断文本）
│   │   ├── pomodoro/           # 番茄钟（引擎/存储/浮层/统计）
│   │   └── srs/                # 闪卡复习（按文档/块/到期取卡 + 原生调度写回）
│   ├── libs/              # 共享组件库
│   ├── settings/          # 设置界面
│   ├── types/             # 类型定义
│   ├── api/               # API封装
│   └── index.ts           # 入口文件
├── dsh-bundle/            # DeepSeek Harness 插件包（MCP 连接 + 思源技能 + 引用读法约定 + Web 地址发布）
│   ├── cordis.patch.yml        # 注入四行：siyuan-mcp / 技能提供者 / siyuan-web-url / siyuan-reference
│   ├── index.js                # siyuan-web-url 行：把带 token 的地址写到 ~/.dsh/
│   ├── reference/              # 块引用的读法约定（systemPrompt section；纯提示，不碰数据）
│   ├── skills/                 # siyuan-markup / siyuan-knowledge / siyuan-flashcard
│   ├── VENDOR.md               # 技能快照的来源与人工同步步骤
│   └── docs/DETAIL.md          # 插件详情页文案
├── docs/recipes/          # 用思源 MCP 的 http_request 直接调内核 API 的配方
├── public/                # 静态资源
├── scripts/
│   ├── build/                  # 构建与安装
│   │   ├── deploy.js           # build → 部署到本机已装插件目录 → 让思源重载
│   │   ├── make_install.js     # 把 dist/ 复制进思源的插件目录
│   │   └── utils.js            # 上面两个共用的取目录/拷贝/重载工具
│   ├── dsh/                    # DSH 接入运行时
│   │   ├── install-helper.mjs  # 在 DSH 运行时里执行 profile 安装（随产物分发）
│   │   └── install-probe.mjs   # 用真实 DSH + pnpm 验收接入/撤销
│   ├── dev/                    # 开发辅助
│   │   ├── debug-siyuan.mjs    # 命令行探查思源 API（不依赖插件 UI）
│   │   └── update_version.js   # 改版本号
│   ├── tools/                  # 运维/分析脚本（无 npm 入口，手工运行）
│   │   ├── siyuan_proxy.py     # 反向代理，让远程客户端够到本机内核
│   │   ├── remote_install.sh   # 走 HTTP API 把 dist/ 装到远端思源
│   │   ├── riff-due.mjs        # 只读：汇总闪卡到期负载、状态分布与风险卡
│   │   ├── doc-diff.mjs        # 只读：取文档两个快照版本并输出统一 diff
│   │   └── lib/siyuan-http.mjs # 上面两个脚本共用的只读内核 HTTP 客户端
│   ├── tests/                  # 纯逻辑单测（node --experimental-strip-types）
│   └── e2e/                    # 真实宿主端到端（headless Chrome + CDP）
├── AGENTS.md              # 给自动化协作者的约束与已知坑
└── plugin.json            # 插件配置
```

### 本地开发

> 用自动化协作者改这个仓库时，先读 [AGENTS.md](AGENTS.md)：里面有提交规范、验证顺序，
> 以及几条踩过坑才总结出来的约束（夹具不能碰真实配置、不能按进程名杀浏览器等）。

#### 环境要求
- Node.js 16+
- pnpm 7+

#### 开发步骤
```bash
# 安装依赖
pnpm install

# 开发模式（热重载）
pnpm run dev

# 构建生产版本
pnpm run build

# 构建并安装到思源
pnpm run make-install

# 构建 + 安装 + 让思源重载插件（一步到位）
pnpm run deploy
```

#### 测试

```bash
# 纯逻辑与 API 单测（不需要思源开着）
pnpm test

# 用真实 DSH 跑一遍接入/撤销（隔离的临时 DSH_HOME，不碰 ~/.dsh）
pnpm run probe:dsh

# 「AI 侧边栏」设置页的端到端验收（需要思源在跑，默认 127.0.0.1:6806）
pnpm run e2e:ui
```

`e2e:ui` 用本机 Chrome 的 headless 模式（CDP）加载**正在运行的思源**，拿到真实插件实例并
用真实鼠标事件点开设置页，断言菜单能不能弹出来、点菜单项有没有效果、撤销是否走确认框
并把包名交给 pnpm。它把 `window.require` 接到一个临时 DSH 环境上，所以接入状态是真读文件
得出的，而 `~/.dsh` 与真机 profile 一个字节都不会动；不弹可见窗口、不抢焦点。

改「AI 侧边栏」的接入区时**必须**跑一遍：这一块的 bug（菜单点不开、状态对了但按钮没反应）
都只在真实宿主的菜单生命周期里才暴露，单测与 DOM 替身都测不出来。

#### e2e 排错

`e2e:ui` 跑完，输出末尾一定跟着一行 `用户的真实配置未被触碰`。这行由套件在 `finally` 里
比对真实配置文件得出。

**它变红说明夹具的隔离在本次运行中失效过**，写入落到了真实配置上。最常见的原因是刚跑完
`pnpm run deploy`：部署结尾会触发思源的 UI 重载，换掉插件实例，而隔离是挂在实例上的。
按下面回滚：

```powershell
# dshAppPath 原本应为空 —— 自动探测才是常态
$p = 'E:\Document\SiYuan\data\storage\petal\siyuan-trex-toolbox\dsh-bridge-config.json'
$j = Get-Content $p -Raw | ConvertFrom-Json
$j.dshAppPath = ''
($j | ConvertTo-Json -Compress) | Set-Content -NoNewline $p
```

避免方法：**先跑 `e2e:ui`，再跑 `deploy`**。顺序反过来时，等重载完成后再开始。

另一个常见失败是 `没有拿到可调试的页面`：通常是上一次运行残留的 headless Chrome 占着
调试端口。检查有没有残留的 Chrome 进程，清理后重试即可，不是断言写错了。

#### 运维脚本

`scripts/tools/` 下的脚本没有 npm 入口，按需手工运行：

**`siyuan_proxy.py`** —— 零依赖反向代理，把本机内核（`127.0.0.1:6806`）暴露到
`0.0.0.0:26806`，供远程客户端（如 `siyuan-sisyphus` CLI）在 6806 被防火墙挡住时访问。
纯标准库、流式转发、带 IP 白名单；`/mcp` 长连接单独放宽了超时。

```bash
python3 scripts/tools/siyuan_proxy.py                        # 默认只允许白名单 IP
python3 scripts/tools/siyuan_proxy.py --allow-ip 192.0.2.10  # 指定放行的来源
python3 scripts/tools/siyuan_proxy.py --allow-ip 0.0.0.0     # 放开（仅靠思源 token 鉴权）
```

**`remote_install.sh`** —— 把 `dist/` 通过 HTTP API 装到**远端**思源，并热重载插件。
和 `pnpm run deploy` 不是替代关系：后者在本机复制文件，前者走 `POST /api/file/putFile`。

```bash
SIYUAN_API=http://192.0.2.10:6806 SIYUAN_TOKEN=<token> \
  bash scripts/tools/remote_install.sh
```

需要先 `pnpm build` 产出 `dist/`。脚本会核对入口文件与启用状态，结束前在思源里推一条提示。

**`riff-due.mjs`** —— 只读：汇总闪卡到期负载。按牌组给出卡数、到期数、`state` 分布、
逾期分桶（今天 / 1–7 天 / 7 天+）、风险最高的几张卡（`lapses` 降序）。

```bash
node scripts/tools/riff-due.mjs                 # 人类可读表格
node scripts/tools/riff-due.mjs --json          # 结构化输出
node scripts/tools/riff-due.mjs --scope notebook --id <笔记本ID> --top 5
```

**`doc-diff.mjs`** —— 只读：取文档在 repo 快照里的两个版本，输出统一 diff。
走 `getRepoDocHistory` + `openRepoSnapshotFile`，把块级 HTML 转成文本再比
（历史版本那几个端点要未文档化的 `created` 参数，实测构造不出来）。

```bash
node scripts/tools/doc-diff.mjs --doc <文档ID>
node scripts/tools/doc-diff.mjs --left <fileID> --right <fileID> --json
```

两个脚本共用 [`scripts/tools/lib/siyuan-http.mjs`](scripts/tools/lib/siyuan-http.mjs)：
**默认只读**（白名单外的端点直接抛 `read-only`），未知路由的空 200 当错误，
token 不进任何输出。它们只依赖 Node 与内核 HTTP，所以 Claude Code 里同样能跑；
用 `mcp__siyuan__http_request` 手工调对应接口的写法见
[docs/recipes/siyuan-mcp-http.md](docs/recipes/siyuan-mcp-http.md)。

#### 同步 DSH 技能

`dsh-bundle/skills/` 是 `my-trex-skills` 仓库中思源技能的快照，随插件一起分发。
上游（`my-trex-skills` 的 `plugins/siyuan-skills/skills`）改动后，**发布前手工覆盖**；不接构建、不接 CI，也不提供脚本。
不要在 `dsh-bundle/skills/` 里直接改技能，否则下次同步会被静默覆盖。同步后更新 [dsh-bundle/VENDOR.md](dsh-bundle/VENDOR.md) 里记录的 commit 与日期：

```powershell
$src = "<my-trex-skills>\plugins\siyuan-skills\skills"
$dst = "dsh-bundle\skills"

foreach ($s in @("siyuan-markup","siyuan-knowledge","siyuan-flashcard")) {
  robocopy "$src\$s" "$dst\$s" /MIR /XD __pycache__ /XF *.pyc /NFL /NDL /NJH /NJS
}
```

`robocopy` 退出码 0–7 均属成功，只有 8 以上才是失败，不要用 `$?` 判断。
