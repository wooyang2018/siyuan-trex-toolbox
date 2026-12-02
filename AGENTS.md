# Agent instructions

思源笔记插件（`siyuan-trex-toolbox`），会发布到思源集市。`dsh-bundle/` 是随插件分发、
装进 DeepSeek Harness 的独立产物 —— 它有自己的生命周期，不要和插件本身的构建混在一起。

## 提交

Conventional Commits：`type(scope): summary`。`type` 取 `feat` `fix` `docs` `test`
`chore` `refactor` `perf` `build`；`scope` 用目录/模块名（`dsh-bridge`、`scripts`、`settings`、
`pomodoro`、`dsh-bundle`）。

正文先写**问题**再写改动：原来怎么了、代价是什么、为什么看起来显然的读法是错的。
只复述 diff 的正文没有价值 —— `git show` 已经有了。

## 验证顺序

按成本从低到高，每一步都能独立拦住一类错误：

```bash
pnpm test          # 纯逻辑与 API 单测（12 个文件），不需要思源在跑
pnpm run probe:dsh # 真实 DSH + pnpm 跑一遍接入/撤销，隔离的临时 DSH_HOME
pnpm run e2e:ui    # 真实宿主 + 真实 DOM，需要思源在跑（默认 127.0.0.1:6806）
pnpm build         # 产物检查
```

`pnpm typecheck` 不存在（这个仓库没有那条脚本）。用 `npx tsc --noEmit -p .`，但要知道
它**本来就有 ~119 个无关报错**（`audit-note`、`bq-callout` 等历史模块）——判断标准是
「我改动的文件没有新增报错」，不是「全绿」。

## 测试分两层，别用错

| 目录 | 形态 | 能证明什么 |
| --- | --- | --- |
| `scripts/tests/` | `node --experimental-strip-types`，纯函数与 API | 逻辑正确性；不需要思源 |
| `scripts/e2e/` | headless Chrome + CDP 驱动**正在运行的思源** | 真实宿主里的交互 |
| `scripts/dsh/install-probe.mjs` | 真实 DSH 二进制 + 真实 pnpm | 安装协议端到端 |

**改「AI 侧边栏」接入区必须跑 `e2e:ui`。** 这一块的 bug 只在真实宿主的菜单生命周期里
才暴露：状态检测全对、按钮有反馈、菜单却从不出现 —— 根因是那次点击继续冒泡到思源
document 层的「点外部关菜单」处理器，在同一个 tick 里把菜单 remove 了。DOM 替身和
单测都测不出这件事。

## 夹具的三条铁律

每条都对应一次真实事故，不要为了省事放宽：

1. **绝不按进程名杀浏览器。** 曾经用 `Stop-Process msedge` 一次关掉用户 66 个 Edge 窗口。
   只 `taskkill /PID <自己启动的> /T`，或用 `browser.mjs` 的 `killTree`。
2. **必须把插件的 `saveData`/`loadData` 换成内存实现。** 面板的 `saveConfig` 由插件实例
   持有，和 `DSH_HOME` 无关 —— 不隔离就会写进真实的
   `data/storage/petal/siyuan-trex-toolbox/dsh-bridge-config.json`。曾经把用户的
   `dshAppPath` 写坏过。
3. **临时 `DSH_HOME`，收尾比对真实配置。** `settings-ui.mjs` 的 `finally` 里有守卫：
   真实配置文件变了就让整个套件失败。这条守卫是第 2 条漏过之后的补丁，不要删。

### 隔离会失效，每次重开面板都要补

**插件的存储沙箱绑在插件实例上，而思源的 UI 重载会换掉那个实例。**
`pnpm run deploy` 结尾就会 `POST /api/ui/reloadUI` —— 紧接着跑 `e2e:ui`，沙箱指向的是
已经被丢弃的对象，护栏看着还在、实际已经不生效，写入照样落到用户真实的
`dsh-bridge-config.json` 上。这个坑真实发生过：一次「先部署再跑 e2e」把
`dshAppPath` 写成了实测路径。

现在的做法是 `reopenPanel()` 里**无条件重装**一遍沙箱 —— 不能靠 `if (already) return`
之类的标记短路，因为标记留在旧实例上，查它只会得到「已经隔离过了」的错误结论。

落地时的三条纪律：

- **部署与 e2e 之间隔一次页面就绪。** `reopenPanel()` 会补装沙箱，但那只覆盖面板重开
  那一步；UI 重载发生在任何时候都会让沙箱失效。最省事的顺序是「先跑 e2e，再部署」，
  反过来跑的话要等重载完成再开始。
- **不管怎么跑，看最后那行守卫。** `AI 侧边栏设置页: N/N 通过` 之后一定跟着
  `用户的真实配置未被触碰`；如果它变成红色并打印了 before/after，说明刚才真的写进去了，
  按下面的方法回滚，别当没看见。这条守卫是「沙箱失效」唯一可靠的报警，不要删。
- **守卫必须在 `finally` 里跑。** 它守的是「沙箱失效」这种会让套件假绿的故障，而套件
  中途抛错恰恰是沙箱最可能已经失效的时刻 —— 在 `main()` 正常返回之后才比对，等于
  漏掉最该报的那一次。

```powershell
# 被写脏时手工回滚（dshAppPath 原本应为空 —— 自动探测才是常态）
$p = 'E:\Document\SiYuan\data\storage\petal\siyuan-trex-toolbox\dsh-bridge-config.json'
$j = Get-Content $p -Raw | ConvertFrom-Json
$j.dshAppPath = ''
($j | ConvertTo-Json -Compress) | Set-Content -NoNewline $p
```

## 宿主（SiYuan）的两条实测行为

排查菜单相关问题时先看这两条，能省掉一轮：

- **弹菜单的触发元素必须带 `data-menu="true"`**，并且 `stopPropagation()`。思源在
  document 层有个「点菜单外部就关菜单」的处理器，对这个属性放行。缺了它，本次点击会
  紧接着把菜单清掉，表现就是「点了没反应」。
- **再点一次同一颗按钮是开/关切换**，不是再开一个菜单。写断言时不要期望「连点两次还
  开着」。

## `dsh-bundle/skills/` 是人工快照

上游是 `my-trex-skills` 的 `plugins/siyuan-skills/skills`。**不要在 `dsh-bundle/skills/`
里直接改技能**，下次同步会静默覆盖。发布前手工 robocopy，然后更新
[dsh-bundle/VENDOR.md](dsh-bundle/VENDOR.md) 里记录的 commit 与日期。步骤在 README。

## 看起来是死的但其实有用

参考搜索结果找不到引用，删之前先确认：

- `scripts/dsh/install-helper.mjs` —— 没有被任何 JS import。它由 `vite.config.ts` 的
  staticCopy 复制进产物，产物里叫 `dsh-install-helper.mjs`（`rename` 字段），
  插件的 `dshBootstrapOptions()` 按这个名字去 spawn。**改名会让「接入 DSH」报找不到 helper。**
- `dsh-bundle/cordis.patch.yml` —— 三行注入（`siyuan-mcp`、技能提供者、`siyuan-web-url`），
  不是被 import 的代码。
- `scripts/tools/siyuan_proxy.py` 的 `/mcp` 分支 —— 长连接不能按普通请求的 timeout 处理。
- `scripts/tools/remote_install.sh` 与 `scripts/build/deploy.js` **不是替代关系**：
  前者走 HTTP API 传到远端思源，后者在本机复制 `dist/`；改一个不影响另一个。

## 行尾

`.gitattributes` 钉住了 `*.sh`/`*.py`/`*.mjs`/`*.ts` 为 LF。Windows 上 `core.autocrlf`
会把工作区转成 CRLF，而 bash 遇到 CRLF 直接 `syntax error near unexpected token` ——
`remote_install.sh` 就这样在 Linux 上完全跑不起来过。新加脚本类型时记得补进
`.gitattributes`。

## 文档

`README.md` 是唯一的中文文档，功能、目录树、开发步骤都在里面。改了 `scripts/` 的目录
结构或新增运维脚本，同步更新它的「项目结构」与「运维脚本」小节 —— 那里出现过
`pnpm run make-link` 这种指向不存在脚本的说明。
