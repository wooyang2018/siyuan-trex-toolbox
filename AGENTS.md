# Agent instructions

思源笔记插件，发布到思源集市。`dsh-bundle/` 是随插件分发的独立产物，有自己的生命周期，不要和插件本身的构建混在一起。

## 提交

Conventional Commits：`type(scope): summary`。`type` 取 `feat`、`fix`、`docs`、`test`、`chore`、`refactor`、`perf`、`build`。`scope` 用目录或模块名。

正文先写问题，再写改动：原来怎么了，代价是什么，为什么显然的读法是错的。只复述 diff 的正文没有价值，`git show` 已经有了。

## 验证

从低到高运行：

```bash
pnpm test          # 纯逻辑与 API 单测，不需要思源在跑
pnpm run probe:dsh # 真实 DSH + pnpm，使用隔离的临时 DSH_HOME
pnpm run e2e:ui    # 真实宿主 + 真实 DOM，需要思源在跑
pnpm build         # 检查构建产物
```

类型检查没有 npm 脚本，用 `npx tsc --noEmit -p .`。仓库已有与当前改动无关的历史报错。判断标准是改动的文件没有新增报错，不是全部通过。先跑一遍记录基线。

## 按行为选测试入口

| 入口 | 形态 | 能证明什么 |
| --- | --- | --- |
| `scripts/tests/` | Node 原生 type stripping，纯函数与 API | 逻辑正确性，不需要思源 |
| `scripts/e2e/` | 真实浏览器 + CDP 驱动正在运行的思源 | 真实宿主里的交互 |
| `scripts/dsh/install-probe.mjs` | 真实 DSH 二进制 + 真实 pnpm | 安装协议端到端 |

改「AI 侧边栏」接入区必须跑 `e2e:ui`。这类故障只在真实宿主的生命周期里出现：状态检测正确，按钮有反馈，界面却不动。DOM 替身和单测都看不到，原因见 `src/func/dsh-bridge/settings/bootstrap-section.tsx` 与 `scripts/e2e/page.mjs` 的注释。

## 夹具

`scripts/e2e/` 驱动真实思源，使用你的数据和配置。遵守三条约束：

1. 只结束自己启动的进程。按进程名匹配会连用户开着的浏览器一起关掉。用 `scripts/e2e/browser.mjs` 的 `killTree`，它按 PID 结束整棵子树。
2. 隔离插件的配置读写。`saveConfig` 挂在插件实例上，和 `DSH_HOME` 无关。不隔离会写到真实配置文件。每次重开面板都要重新隔离。思源的 UI 重载会换掉插件实例，旧实例上的标记会给出「已经隔离过了」的错误结论。
3. 保护真实配置。套件收尾时比对真实配置文件，发生变化就让整次运行失败。这项检查要放在 `finally` 中。中途抛错正是隔离可能已失效的时刻。

隔离有效时这项检查不会失败。检查失败说明隔离曾经失效。`pnpm run deploy` 结尾会触发 UI 重载，所以先跑 e2e 再部署。顺序反过来时，等重载结束再开始。真实配置被改动后的回滚步骤见 README 的「e2e 排错」。

## 宿主（SiYuan）的实测行为

排查菜单问题时先看这两条：

- 弹出菜单的触发元素要带 `data-menu="true"` 并调用 `stopPropagation()`。思源在 document 层有一个处理「点击菜单外部就关闭菜单」的处理器，它只允许带该属性的元素。缺少这个属性时，本次点击会立即关闭刚创建的菜单。
- 再点击同一个按钮会开/关切换，不会打开新菜单。写断言时不要期望连续点击两次后菜单仍然打开。

## 仓库结构约定

- `scripts/` 按职责分层：`build/` 构建与安装，`dsh/` DSH 运行时，`dev/` 开发辅助，`tools/` 运维。`tools/` 中的脚本没有 npm 入口，由人工运行。不要为它们添加 `package.json` 脚本。
- 新增脚本类型时，把它加入 `.gitattributes`。Windows 上的 `core.autocrlf` 会把工作区转成 CRLF，bash 遇到 CRLF 会直接报语法错误。
- 修改目录结构或新增运维脚本后，同步更新 README 的「项目结构」和「运维脚本」两节。

## `dsh-bundle/skills/` 是人工快照

上游是 `my-trex-skills` 的 `siyuan-skills`。不要直接修改 `dsh-bundle/skills/` 中的技能，否则下次同步会静默覆盖。发布前手工运行 robocopy，并更新 `dsh-bundle/VENDOR.md` 中的记录。步骤见 README。

## 引用搜索找不到但有用的文件

删除前先确认：

- `scripts/dsh/install-helper.mjs`：没有 JS 文件 import 它。`vite.config.ts` 把它复制到构建产物中并改名，插件使用改名后的文件名启动它。修改文件名会让「接入 DSH」失败。
- `dsh-bundle/cordis.patch.yml`：记录四行注入配置，不是被 import 的代码。
- `scripts/tools/siyuan_proxy.py` 的 `/mcp` 分支：长连接不能使用普通请求的超时时间。
- `scripts/tools/remote_install.sh` 与 `scripts/build/deploy.js` 不是替代关系：前者通过 HTTP 安装到远端，后者在本机复制。修改其中一个不影响另一个。

## 维护这份文件

只写从代码中读不到的约束：为什么做某个看似多余的决定，在多个合理做法中选了哪一个，哪些文件没有直接引用但必须保留。不要写文件清单、会随普通改动失效的数字，以及事故经过。事故背景放在 commit message 中，这里只写结论。

判断方法：如果一条信息在代码改动后会变成假的，就不要把它当作事实写在这里。改成指向路径、命令或测试名的引用。
