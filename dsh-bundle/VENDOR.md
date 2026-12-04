# vendor 说明

`skills/` 下的技能全部来自上游 `siyuan-skills`，本仓库不直接维护任何技能正文：

| 技能 | 真相来源 | 能否直接改 |
|---|---|---|
| `siyuan-markup`、`siyuan-knowledge`、`siyuan-flashcard` | 上游 `siyuan-skills` | 不能，改上游再同步 |

本目录只放 vendor 内容。

## 来源

| 项 | 值 |
|---|---|
| 上游仓库 | `E:\Workspace\Developing\my-trex-skills` |
| 上游路径 | `plugins/siyuan-skills/skills` |
| 同步时上游 commit | `58eddf0`（2026-12-04） |
| 同步日期 | 2026-12-04 |

## vendor 快照内容

| 技能 | 用途 |
|---|---|
| `siyuan-markup` | 思源专有标记、块引用、SQL、Excalidraw |
| `siyuan-knowledge` | 学习型知识库的立项 / 摄取 / 审稿 / 查询 / 维护（含 `evals/` 试讲用例） |
| `siyuan-flashcard` | 重点知识沉淀与 L1–L4 闪卡注册 |

## 规则

1. **只在发布前同步**，同步是人工的一次性动作，不接构建、不接 CI、不写脚本。
2. **不要在 vendor 的三个 `siyuan-*` 技能里直接改**。要改就改上游，再同步下来；否则下次同步会静默覆盖你的修改。
3. 同步后更新上表的 commit 与日期。
4. `__pycache__`、`*.pyc` 一律不要带进来。

## 人工同步命令

PowerShell（覆盖式复制三个技能目录）：

```powershell
$src = "E:\Workspace\Developing\my-trex-skills\plugins\siyuan-skills\skills"
$dst = "E:\Workspace\Developing\siyuan-trex-toolbox\dsh-bundle\skills"

foreach ($s in @("siyuan-markup","siyuan-knowledge","siyuan-flashcard")) {
  robocopy "$src\$s" "$dst\$s" /MIR /XD __pycache__ /XF *.pyc /NFL /NDL /NJH /NJS
}

# 复核：被清空的目录、以及不应存在的缓存
Get-ChildItem $dst -Recurse -Directory -Filter "__pycache__"
Get-ChildItem $dst -Recurse -File | Measure-Object -Property Length -Sum
```

`robocopy` 退出码 0–7 都算成功（8 及以上才是失败），不要用 `$?` 判断。

## 验证

同步后确认每个技能都有 `SKILL.md`，且 frontmatter 的 `name` 与目录名一致：

```powershell
foreach ($s in @("siyuan-markup","siyuan-knowledge","siyuan-flashcard")) {
  Get-Content "E:\Workspace\Developing\siyuan-trex-toolbox\dsh-bundle\skills\$s\SKILL.md" -TotalCount 3
}
```

DSH 侧技能发现只扫 `skills/<name>/SKILL.md` 一层，嵌套目录不会被识别。
