# 验收清单（learning-loop v3）

> **状态：已废弃（2026-12-04）。** Host 工具不再实现，本清单描述的是当时的方案。
> 现行验收见 `docs/recipes/siyuan-mcp-http.md` 的「排错」一节与两个脚本各自的测试。

按顺序执行，任一步失败就停在原地修，不要往下滚。

## 1. 单测（不需要思源在跑）

```powershell
node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/tests/test-siyuan-api.mjs
node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/tests/test-review-deck-cards.mjs
node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/tests/test-review-due.mjs
node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/tests/test-reference-prompt.mjs
pnpm test
```

判据：每条最后一行都是 `N/N 通过`；`pnpm test` 的文件汇总里没有 ✗。

## 2. 真实库只读冒烟（思源在跑，且只读）

```powershell
node scripts/dev/review-smoke.mjs
```

判据（与本机 2026-12-04 的只读快照一致，**不要求有到期卡**）：

- `siyuan_deck list` 至少含 `wiki-cards`（`size` 当前是 `0`）。
- `siyuan_review due scope=deck deckID=<wiki-cards id>` 能正常返回（当前 0 张）——
  这不代表失败：该牌组的 5 张卡是历史记录，对应块早已删除。
- 全程没有写请求：冒烟脚本只调用 `getRiffDecks` / `getRiffCardsByBlockIDs` / `getRiffDueCards` 三个读端点。

> 如果冒烟脚本还没写，用 `dsh --profile desktop` 起一个会话，直接让 agent 调这三个工具，然后把输出贴进 PR 描述。

## 3. 提示词（Lane 4）

判据：DSH 重启后新建会话，系统提示里能看到 `siyuan-reference` 段的四句话；把 `siyuan-agent` 行禁用后重启，那段与三个工具一起消失。

## 4. 思源侧引用（Lane 3）

```powershell
pnpm build
pnpm run deploy        # 会触发思源 UI 重载，等它完成
pnpm run e2e:ui
```

判据：`e2e:ui` 全绿；手动拖一次块，插入文本形如
`<siyuan-block id="…" type="paragraph" doc="…" anchor="…" />`；
拖一段选区时插入「文本 + 空行 + 引用行」，引用行含 `selection="a-b"`；
把设置里「拖选区时附带块定位」关掉，恢复成只发文本。

## 5. 类型检查

```powershell
npx tsc --noEmit -p . 2>&1 | Select-String -Pattern 'dsh-bridge'
```

判据：**只有**与本次改动无关的历史报错；被改的文件零新增一行。

## 6. 产物

判据：`dist/` 里 `dsh-bundle/agent/`（含 `reference.js`）、`dsh-bundle/review/`、`dsh-bundle/siyuan-api.js` 都在（`vite-plugin-static-copy` 是整目录复制，缺失说明配置掉了）。

## 7. 提交

按轨分开，正文先写问题：

1. `feat(dsh-bundle): 对齐思源 riff 复习接口`
2. `feat(dsh-bundle): 声明块引用的读法约定`
3. `feat(dsh-bridge): 拖拽引用补全上下文`
4. `docs(specs): 学习闭环规格与轨道任务书`
