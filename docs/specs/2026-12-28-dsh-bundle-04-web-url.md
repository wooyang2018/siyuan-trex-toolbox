# DSH 0.4 自动登录精简适配（已批准并实施）

## 背景与目标

- 本机 DSH 0.4.0-rc.1 运行，而 bundle 的 `engines.dsh` 旧范围拒绝 0.4，导致 profile 里已安装的包无法加载。
- 侧栏自动登录必须保留；目标是减少自动登录实现依赖的 DSH 扩展点，让主路径（MCP 与技能配置）不再被地址发布逻辑拖住。
- 成功信号：DSH 0.4 隔离宿主加载 bundle；入口记录与宿主宣布的 URL 一致；无 token 请求 401、带 token 请求 303 并下发 cookie；卸载后记录与依赖清理正确。

## 范围

修改：
- [`dsh-bundle/package.json`](../../dsh-bundle/package.json)：`version` 升至 `1.2.0`，`engines.dsh` 改为 `^0.4.0-rc.1`。
- [`dsh-bundle/index.js`](../../dsh-bundle/index.js)：改为被动订阅 `webserver/entry-url`；保留 URL 校验、原子写入、固定告警、`instanceId` 清理，以及 `url / base / updatedAt / pid / instanceId` 记录格式。
- [`dsh-bundle/cordis.patch.yml`](../../dsh-bundle/cordis.patch.yml)、[README](../../README.md)、[DETAIL](../../dsh-bundle/docs/DETAIL.md)、[`dsh-token.ts`](../../src/func/dsh-bridge/dsh-token.ts)：同步描述与注释，删除 0.3 主动收集、重试、刷新的旧说明。
- [`scripts/tests/test-dsh-bundle-web-url.mjs`](../../scripts/tests/test-dsh-bundle-web-url.mjs) 与 [`scripts/dsh/install-probe.mjs`](../../scripts/dsh/install-probe.mjs)：按新契约重写断言，用真实 DSH 0.4 隔离宿主做端到端验证。

非目标：不修改思源侧栏的读取方式、记录格式、cookie 与 token 认证流程，不删除引用提示或其他接入行，不拆分 bundle，不修改本机 DSH profile 或重启当前会话。

## 设计

- `siyuan-web-url` 不再声明注入依赖，只注册 `ctx.on('webserver/entry-url', onEntryUrl)`。
- 宿主同步派发事件；回调不直接读取条目，而是排入微任务，保证官方认证插件无论先注册还是后注册，追加的条目都可见。
- `selectEntryUrl(entries, base)` 只接受同源、同路径、无 userinfo、恰好一个非空 `token` 的 http(s) 条目。`base` 取事件参数。
- 收到合格条目后串行原子写入（临时文件 `0600` + rename）；同一实例后续有效事件覆盖旧记录。没有事件、提供者为空、条目不合格时不创建、不覆盖、不删除已有记录，不猜端口。
- 卸载时先拒绝新发布、等待已开始的写入，再按 `instanceId` 判断是否删除文件；已排队的微任务不得在卸载后写入。
- 删除 `webServer` 注入、主动 `emit`、`getOrigin()`、`DSH_WEB_URL` 兜底、端口重试阶梯、周期刷新与所有定时器。

## 边界与失败

- 自动登录在默认 Web 配置下保留；后装、启用或更新 bundle 后需重启 DSH，事件不会补发。
- 用户同时关闭 WebApp 的 `printUrl` 与自动打开时没有事件，也就没有记录；侧栏继续如实显示没有地址。
- 写入失败只输出固定告警，不含 URL、token 或路径细节。
- 保留已知限制：自定义 `DSH_HOME` 与思源固定读取的 `~/.dsh` 不一致。
- 范围决策：`^0.4.0-rc.1`（用户确认），不跨到 0.5。

## 验证与结果

| 入口 | 结果 | 说明 |
|---|---|---|
| `node scripts/tests/test-dsh-bundle-web-url.mjs` | 通过（72/72） | 被动订阅、顺序无关、无事件/非法条目不写不覆盖、卸载后微任务不写入、原子写入与清理 |
| `node scripts/dsh/install-probe.mjs` | 通过（22/22） | 真实 DSH 0.4.0-rc.1 + pnpm 隔离宿主：bundle 被接受、记录与宿主打印入口一致、401/303+cookie、思源缺席不致命、remove 正常 |
| `pnpm test` | 18/19 文件通过 | 唯一失败 `test-oembed-e2e.ts` 需本机思源内核在 6806 运行，当前未启动；本改动相关测试（地址发布、地址解析、引用提示）均通过 |
| `pnpm build` | 通过 | Vite 生产构建与打包完成 |
| `npx tsc --noEmit -p .` | 通过（相关文件无新增报错） | 仓库已有无关历史报错 |
| `e2e:ui` | 未执行 | 需要本机思源在运行；未启动或结束用户进程 |

## 发布注意

本机 `~/.dsh/local-bundles/siyuan-trex-dsh-bundle` 仍是旧副本（1.1.0），未在本次修改中替换。实际生效需：运行构建（已完成）→ 在思源侧栏点“更新 bundle”刷新副本 → 重启 DSH。重启后确认侧栏自动登录及地址记录生成。

## 假设与依赖

- 依赖 DSH 0.4 的 `webserver/entry-url` 事件与令牌认证插件贡献入口的行为（已在 0.4.0-rc.1 源码与真实宿主中验证）。
- 记录文件契约保持不变，读取端无需改动。

## 方案决策

选定“只订阅、不主动触发”的被动方案。拒绝：读 DSH 凭据存储或签名密钥（内部且易变，安全上不应碰）；固定端口或手动粘贴 token（体验倒退）；保留主动 `emit` 与定时刷新（这正是过度依赖易变内部时序的来源）。

## 实质性未决事项

0。
