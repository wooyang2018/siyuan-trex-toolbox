# Agent instructions

思源笔记插件（`siyuan-trex-toolbox`），会发布到思源集市。`dsh-bundle/` 是随插件分发、
装进 DeepSeek Harness 的独立产物 —— 它有自己的生命周期，不要和插件本身的构建混在一起。

## 提交

Conventional Commits：`type(scope): summary`。`type` 取 `feat` `fix` `docs` `test`
`chore` `refactor` `perf` `build`；`scope` 用目录或模块名。

正文先写**问题**再写改动：原来怎么了、代价是什么、为什么看起来显然的读法是错的。
只复述 diff 的正文没有价值 —— `git show` 已经有了。

## 验证顺序

按成本从低到高，每一步都能独立拦住一类错误：

```bash
pnpm test          # 纯逻辑与 API 单测，不需要思源在跑
pnpm run probe:dsh # 真实 DSH + pnpm，跑在隔离的临时 DSH_HOME 上
pnpm run e2e:ui    # 真实宿主 + 真实 DOM，需要思源在跑
pnpm build         # 产物检查
```

类型检查没有对应的 npm 脚本，用 `npx tsc --noEmit -p .`。仓库本来就有一批与当前改动
无关的历史报错（集中在若干旧模块）：**判断标准是「我改动的文件没有新增报错」，不是
「全绿」**。先跑一遍记录基线，再动手。

## 测试分两层，别用错

| 目录 | 形态 | 能证明什么 |
| --- | --- | --- |
| `scripts/tests/` | Node 原生 type stripping，纯函数与 API | 逻辑正确性；不需要思源 |
| `scripts/e2e/` | 真实浏览器 + CDP 驱动**正在运行的思源** | 真实宿主里的交互 |
| `scripts/dsh/install-probe.mjs` | 真实 DSH 二进制 + 真实 pnpm | 安装协议端到端 |

改「AI 侧边栏」接入区**必须**跑 `e2e:ui`。这一块的故障只在真实宿主的生命周期里显现：
状态检测全对、按钮有反馈、界面却不动。DOM 替身和单测都看不见它 —— 原因记录在
`settings/bootstrap-section.tsx` 与 `e2e/page.mjs` 的注释里。

## 夹具

`scripts/e2e/` 驱动的是**真实思源**，跑起来时它就在用你的数据和配置。三条约束，
每条都对应一次真实事故：

1. **只结束自己启动的进程。** 按进程名匹配会连用户开着的浏览器一起关掉 ——
   用 `browser.mjs` 的 `killTree`，它按 PID 结束整棵子树。
2. **隔离插件的配置读写。** `saveConfig` 挂在插件实例上，和 `DSH_HOME` 无关，
   不隔离就会写进真实配置文件。隔离要**每次重开面板都重装**：思源的 UI 重载会换掉
   实例，标记留在旧对象上，查标记只会得到「已经隔离过了」的错误结论。
3. **守住真实配置。** 套件收尾比对真实配置文件，变了就让整次运行失败。放在
   `finally` 而不是正常返回之后 —— 中途抛错恰恰是隔离最可能失效的时刻。

第 2、3 条是同一个故障的两道防线：隔离正常时守卫不会响；守卫响了说明隔离曾经失效。
`pnpm run deploy` 结尾会触发 UI 重载，所以**先跑 e2e 再部署**，反过来时等重载完成再开始。

被写脏时的回滚步骤见 README 的「e2e 排错」。

## 宿主（SiYuan）的实测行为

排查菜单问题时先看这两条，省一轮摸黑：

- **弹菜单的触发元素要带 `data-menu="true"` 并 `stopPropagation()`。** 思源在 document
  层有个「点菜单外部就关菜单」的处理器，只对该属性放行；缺了它，本次点击会紧接着把
  刚建好的菜单清掉。
- **再点同一颗按钮是开/关切换**，不是再开一个。写断言时别期望「连点两次还开着」。

## 仓库结构约定

- `scripts/` 按职责分层：`build/`（构建安装）、`dsh/`（DSH 运行时）、`dev/`（开发辅助）、
  `tools/`（运维）。`tools/` 里的脚本没有 npm 入口、手工运行，不要为它们加
  `package.json` 脚本。
- 新加脚本类型时补进 `.gitattributes`。Windows 上 `core.autocrlf` 会把工作区转成 CRLF，
  而 bash 遇到 CRLF 直接语法错误。
- `README.md` 是唯一的中文文档。改了目录结构或新增运维脚本，同步它的「项目结构」与
  「运维脚本」两节。

## `dsh-bundle/skills/` 是人工快照

上游是 `my-trex-skills` 的 `siyuan-skills`。**不要在 `dsh-bundle/skills/` 里直接改技能**，
下次同步会静默覆盖。发布前手工 robocopy 再更新 `dsh-bundle/VENDOR.md` 的记录；步骤在 README。

## 看起来是死的但其实有用

引用搜索找不到，删之前先确认：

- `scripts/dsh/install-helper.mjs` —— 没有任何 JS import 它。它由 `vite.config.ts`
  复制进产物并改名，插件按改名后的文件名去 spawn。改动文件名会让「接入 DSH」失败。
- `dsh-bundle/cordis.patch.yml` —— 三行注入，不是被 import 的代码。
- `scripts/tools/siyuan_proxy.py` 的 `/mcp` 分支 —— 长连接不能按普通请求的超时处理。
- `scripts/tools/remote_install.sh` 与 `scripts/build/deploy.js` **不是替代关系**：
  一个走 HTTP 传到远端，一个在本机复制；改一个不影响另一个。

## 这份文件怎么写

这是给**改这个仓库的人（和 agent）**的约束清单，不是项目笔记。

只写读代码读不出来的东西：

- **为什么**做某个看起来多余的决定（例如守卫为什么要放在 `finally` 里）
- **权衡**：两个都合理的做法里选了哪个、为什么
- **哪些看起来是死的、其实是承重的**

不写：

- 能从仓库机械读到的内容 —— 文件清单、配置项内容、函数行为、命令输出
- 会随普通改动失效的具体数字（报错数、文件数、行号）
- 事故经过的完整叙述

判断方法：**一条信息如果改了代码就会变假，就不该以「事实」形式写在这里。**
改成指针（路径 / 命令 / 测试名），让读者去读最新的。

新增一条之前先问：**这是约束，还是在讲故事？** 故事放 commit message ——
它天然带着时间、上下文和 diff，比在这里复述准确得多。

事故叙述唯一该留下的部分是**结论**（「这么做会连用户浏览器一起关掉」），
不是过程（关了几个窗口、哪一天）。
