"""Generate the three negative fixtures from ok.md, one defect each.

Each mutation replaces exactly one passage, so `diff ok.md t*.md` shows the
single planted defect. Re-run after editing ok.md:

    python evals/make_fixtures.py
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent / "fixtures"
ok = (HERE / "ok.md").read_text(encoding="utf-8")


def mutate(old, new):
    assert ok.count(old) == 1, f"anchor must occur exactly once: {old[:40]!r}"
    return ok.replace(old, new)


# t1 时序不闭合：删掉第 2 步里"同事拉取之后发生什么"——只说"别 rebase"，不说后果链。
T1_OLD = (
    "同事拉取时，Git 看到的是：他的 F 挂在 D 上，远端 `feature` 却是 D′。D 与 D′ 内容相同但 ID 不同，"
    "Git 不知道它们\"是同一件事\"，于是把两条线合并，C、D 与 C′、D′ 同时出现在历史里，改动重复，冲突要再解一遍。"
)
T1_NEW = "这样做会给同事带来麻烦。"

# t2 规则只写一侧：删掉第 3 步"什么时候 rebase 值得用"——只剩禁区，没有适用区。
T2_OLD_START = "### 第 3 步：什么时候 rebase 值得用"
T2_OLD_END = "### 第 4 步：卡点"

# t3 前置当已讲：删掉第 1 步"为什么 ID 会变"的推导，改成宣告前置。
T3_OLD = (
    "**为什么 ID 会变**：提交 ID 是对\"内容 + 父指针 + 作者信息\"整体算的哈希。"
    "rebase 换了父指针，哈希必然不同。这一条是后面所有判断的根。"
)
T3_NEW = "你已经知道提交 ID 的含义，这里不再展开。"


def cut_section(text, start, end):
    i, j = text.index(start), text.index(end)
    assert i < j
    return text[:i] + text[j:]


fixtures = {
    "t1-timing-not-closed.md": mutate(T1_OLD, T1_NEW),
    "t2-rule-one-side.md": cut_section(ok, T2_OLD_START, T2_OLD_END),
    "t3-prereq-as-taught.md": mutate(T3_OLD, T3_NEW),
}
for name, text in fixtures.items():
    assert text != ok
    (HERE / name).write_text(text, encoding="utf-8")
    print("wrote", name)
