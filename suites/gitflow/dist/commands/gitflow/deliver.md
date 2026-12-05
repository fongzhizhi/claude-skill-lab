---
name: "gitflow:deliver"
description: 一键完成当前任务分支的交付链：按需 commit → 创建合入源环境的 MR → 按环境链逐级提升并创建 MR。自动跳过无改动、已合入、源环境已在链顶或目标环境已含本任务提交的阶段；已有打开 MR 的阶段复用链接并在有新增提交时继续补齐。任一阶段异常停摆，修复后重跑同一条命令即可从未完成阶段继续。默认纳入当前检出同一任务分支的仓库；每个环境独立建提升分支，所有提升阶段使用临时 worktree，主工作区保持在任务分支。只创建 MR，不自动合并 MR。
category: git
---
# /gitflow:deliver

把当前任务的交付流程一次串起来：

```text
commit → merge（任务分支 → 所属环境）→ promote（逐级提升到目标环境）
```

**执行前必须先读取 `~/.claude/skills/gitflow-core/SKILL.md`**；配置、操作仓库、环境链、分支反解、冲突解决与安全边界以 core 为准。本文件只描述编排、跳过与重跑续接规则。

> **只创建 MR，不合并 MR。** 本命令不会调用 `glab mr merge`，MR 的 review 与合并仍由人完成。每次执行都是可重入的：已完成或已包含的阶段自动跳过；已有打开 MR 的阶段复用链接，并继续校验提升分支是否包含本次全部预期提交。失败修复后重跑同一条命令即可继续，通常不需要删除分支或 force 重来——只有提升分支内容无法确认时才停摆，由你决定如何处理。

## 参数

| 参数 | 说明 |
| --- | --- |
| `[目标环境]` | 最终目标环境，如 `dev`。必须在 `active` 中且不低于源环境；等于源环境时只执行 commit + merge。缺省为 `active` 的链式顶端（`chain` 中最后一个 active 环境） |
| `--repo <name>` | 操作配置 `repos` 中的指定仓库，无需切换目录；缺省为当前仓库。显式指定时只处理该仓库（除非同时传 `--repos`） |
| `--repos <a,b,c\|all>` | 追加处理的兄弟仓库。显式列出的仓库必须当前检出同一任务分支；`all` 表示配置中所有当前检出该分支的仓库。缺省同样自动纳入所有当前检出该分支的仓库 |
| `--message "<msg>"` | 传给提交阶段；所有待提交仓库共用，跳过 commit-draft |
| `--reviewer @name` | 传给所有 MR；可重复 |
| `--no-reviewer` | 所有 MR 强制不指定审核人；与 `--reviewer` 同时出现 → 停摆 |
| `--draft` | 所有 MR 创建为 Draft |
| `--dry-run` | 只输出计划、待提交状态、各环境提交清单与已有 MR；不提交、不建分支、不 cherry-pick、不创建 MR |

```text
/gitflow:deliver
/gitflow:deliver dev
/gitflow:deliver 4.1
/gitflow:deliver --repos pro-pcb,pro-api
/gitflow:deliver dev --reviewer @zhangsan
/gitflow:deliver --dry-run
```

## 术语

- **源环境 S**：任务分支名中的 `{version}`，由 core §4.3 反解得到
- **目标环境 T**：命令行指定或 `active` 链顶
- **提升路径 P**：`active` 中高于 S、且不高于 T 的每一级环境，按 `chain` 从低到高排列；每一级都创建独立 MR，不跳过中间环境
- **任务分支自有提交**：本轮 `/gitflow:start` 从源环境分支创建任务分支之后新增的提交；以任务分支基线 `branch.<branch>.gitflowBase` 为边界（首次使用自动记录/恢复），并用 `--first-parent` 排除 `/gitflow:sync` 带入的环境历史

## 流程

### 1. 读取规则与配置

读取 core，按第 1 节加载并校验 `~/.claude/gitflow.json`；按 §2.1 确定操作仓库 `<root>`。`--repo` 指向的仓库必须在配置中且是 Git 仓库根目录。

### 2. 解析任务分支与参与仓库

1. 取操作仓库当前分支：

   ```bash
   git -C <root> symbolic-ref -q --short HEAD
   ```

   按 core §4.3 反解为任务分支；失败（保护分支、环境分支、非任务分支）→ **停摆**，说明 `/gitflow:deliver` 只处理任务分支。源环境 S = 分支名中的 `{version}`，必须在 `active` 中。

2. 确定参与仓库。任务分支名在所有参与仓库中必须完全相同：

   - 操作仓库始终参与
   - 未传 `--repo`、未传 `--repos`：操作仓库 + 配置中其他**当前检出同一任务分支**的仓库；路径不存在或不是 Git 仓库的条目跳过并记录
   - 传 `--repo <name>`：只处理该仓库；同时传 `--repos` 时，再追加列表中的仓库
   - `--repos <a,b,c>`：操作仓库 + 列出的仓库；名字不在配置中 → 停摆；目录不可用 → 停摆
   - `--repos all`：操作仓库 + 配置中所有当前检出同一任务分支的仓库
   - 参与仓库按名字去重；显式列出的仓库当前分支不是该任务分支 → **停摆**，提示先切到任务分支；本命令不自动切换仓库
   - **不处理**仅存在同名分支引用、但当前检出其他分支的仓库——提交与合入都基于主工作区，不能替用户切换
   - 同名分支视为同一任务是团队既有约定；分支上若混入无关改动会被一并提交/交付，需要隔离时用 `--repo` 限定或先清理工作区

3. 对每个参与仓库校验 `envs`：源环境 S 与提升路径 P 中每一级都必须在配置中有映射；任一缺失 → 停摆并列出缺失的环境键。

### 3. 确定目标环境与提升路径

- 显式 `[目标环境]`：必须在 `active` 与 `chain` 中；在 `chain` 中低于 S → 停摆
- 缺省：`active` 中按 `chain` 顺序的最后一个环境（链式顶端）
- 目标等于 S → 提升路径为空，只做 commit + merge
- 提升路径 P：`active` 中 `chain` 索引大于 S、且不大于 T 的每一级；**每一级都建 MR，不跳过中间环境**

输出必须写明目标环境及来源（显式 / 缺省链顶）、提升路径。

### 4. 前置检查

对每个参与仓库执行：

1. 按 core §2.3 检查进行中的 merge/rebase/cherry-pick/revert 与 detached HEAD；命中 → 停摆
2. 当前分支必须是任务分支，且不是保护分支
3. fetch 并校验远端可用：

   ```bash
   git -C <root> fetch <remote> --prune
   git -C <root> rev-parse --verify --quiet refs/remotes/<remote>/<源环境分支>
   ```

   fetch 失败、源环境分支不存在 → 停摆。目标环境分支在进入对应提升级时再校验；`--dry-run` 可一并预检。

4. 解析任务分支 tip（当前检出该分支，本地引用必然存在）：

   ```bash
   git -C <root> rev-parse --verify --quiet refs/heads/<task-branch>
   git -C <root> rev-parse --verify --quiet refs/remotes/<remote>/<task-branch>
   ```

   - 远端不存在 → 使用本地，提交阶段会 `push -u`
   - 两者相同 → 使用本地
   - 本地领先远端 → 使用本地，提交阶段会补推送
   - 远端领先本地或已分叉 → **停摆**，提示先同步/对齐远端任务分支；不自动 pull、rebase、force
   - 这里的 tip 只用于前置校验；提交阶段可能新增提交，进入合入/提升阶段前必须重新解析 `<source-tip>`

### 5. 提交阶段（按需）

**先读取 `~/.claude/commands/gitflow/commit.md`，复用其第 5-12 步。** 不执行 commit.md 第 4 步（多仓库检测）与第 13 步（兄弟仓库自动提交）——参与仓库由本命令逐个处理。

操作仓库优先，其余参与仓库按配置顺序逐个执行：

1. 检查工作区：

   ```bash
   git -C <root> status --porcelain=v1
   ```

2. **工作区不干净**：按 commit.md 第 5-12 步执行同一提交流水线：

   ```text
   敏感文件检查 → git add -A → mojibake-fixer → format-keeper
   → git add -A → commit-draft / --message → git commit → git push
   ```

   - 敏感文件命中 → **停摆**，列出文件，等待用户确认；不擅自修改 `.gitignore` 或删除
   - 内嵌技能按 core §2.6 继承 `<root>`；即使当前仓库也显式使用 `git -C <root>`
   - `git add -A` 后暂存区为空 → 按“无改动”处理，进入下一小步
   - mojibake-fixer / format-keeper / commit-draft / commit 失败 → 停摆并输出原始错误
   - `--message` 对所有待提交仓库共用；未传时每个仓库单独生成提交信息

3. **工作区干净，或没有可提交内容**：检查未推送提交：

   ```bash
   git -C <root> rev-parse --abbrev-ref --symbolic-full-name '@{u}'
   git -C <root> rev-list --count '@{u}..HEAD'
   git -C <root> rev-list --count 'HEAD..@{u}'
   ```

   - 无上游 → `git push -u <remote> HEAD`
   - 仅领先 → `git push`
   - 落后或分叉 → **停摆**，不 force、不自动 pull/rebase
   - 推送失败 → 停摆

4. 记录该仓库“已提交 / 仅推送 / 无改动”结果；提交后工作区必须干净，否则停摆。

`--dry-run`：只输出每个仓库的脏/净状态、未推送提交数与将执行的提交流水线，不运行任何修改命令。

### 6. 合入源环境阶段（任务分支 → S）

对每个参与仓库：

1. 重新 fetch，复核任务分支本地与远端一致/本地领先；远端领先或分叉 → 停摆。**以此时解析出的 `<source-tip>` 为准**（提交阶段可能新增了提交）；后续所有合入/提升清单都使用这个 tip，阶段之间如再次 fetch 发现 tip 变化 → 停摆并提示重跑。
2. 计算本任务尚未进入源环境的提交：

   ```bash
   git -C <root> rev-list --reverse --no-merges --cherry-pick --right-only \
     <remote>/<源环境分支>...<source-tip> \
     --not <remote>/<源环境分支>
   ```

   - 清单为空 → 本任务改动已在源环境（祖先关系或补丁等价，覆盖 squash/rebase）→ 记录“已包含在源环境，无需 MR”，跳过该仓库
   - 清单非空 → 继续

3. 检查是否已有打开的 MR（`glab` 必须可用）：

   ```bash
   (cd <root> && glab mr list --source-branch <task-branch> --target-branch <源环境分支> --state opened)
   ```

   - 已有打开 MR → 记录链接，跳过创建
   - `glab auth status` / 命令失败 → **停摆**，提示先修复 glab；不重复创建也不降级为手动
   - 参数名以 `glab mr list --help` 为准

4. 没有打开 MR → 读取 `~/.claude/commands/gitflow/merge.md`，按其第 6-15 步创建“任务分支 → 源环境”的 MR：

   - 目标环境固定为 S，不再重新解析
   - `<root>` 为当前仓库根目录
   - 审核人、Draft 参数沿用到本命令
   - merge.md 第 10 步报告已包含在目标环境 → 视为已完成，不创建 MR
   - 冲突预检失败、glab 不可用、MR 创建失败 → 停摆
   - `--dry-run` 不调用创建命令，只输出预检结果、标题/描述与将创建的计划

5. 记录该仓库的 MR 链接或跳过原因。

### 7. 逐级提升阶段（P 中每一级 T）

**每一级都从目标环境 T 新建独立提升分支，直接 cherry-pick 原始任务分支自有提交；不基于上一级提升分支继续 pick。** 这样每一级互不影响，某一级失败或已完成不会破坏其他级，也不依赖上一级提升分支的合并状态或命名。

所有参与仓库的提升阶段一律使用系统临时目录中的**独立 worktree**，包括操作仓库；主工作区始终保持在任务分支，不切换、不 stash。

> `--dry-run` 不写入 `gitflowBase`、不创建提升分支或 worktree；基线缺失时只报告将采用的计算方式/恢复结果，不落盘。

按 `chain` 从低到高，对 P 中的每个 T 依次执行：

#### 7.1 逐仓库计算提升清单

1. fetch 并校验目标环境分支存在：

   ```bash
   git -C <root> fetch <remote> --prune
   git -C <root> rev-parse --verify --quiet refs/remotes/<remote>/<T 环境分支>
   ```

2. 按 core §3「任务分支基线」解析 `<base>`：

   ```bash
   git -C <root> config --get branch.<task-branch>.gitflowBase
   ```

   - 基线存在且是 `<source-tip>` 的祖先 → 使用它
   - 基线不存在且 `<source-tip>` **不是**源环境分支的祖先 → 记录当前源环境 tip：

     ```bash
     BASE=$(git -C <root> rev-parse <remote>/<源环境分支>)
     git -C <root> config branch.<task-branch>.gitflowBase "$BASE"
     ```

   - 基线不存在且 `<source-tip>` 已是源环境分支的祖先 → 按 core §3 尝试从源环境第一父历史中最早的 merge 提交恢复基线；找不到（通常是 fast-forward）→ **停摆**，不用空清单跳过
   - 基线存在但不是 `<source-tip>` 的祖先（分支被重写）→ 停摆

3. 生成该仓库在 T 的提升清单：

   ```bash
   git -C <root> rev-list --reverse --no-merges --first-parent --cherry-pick --right-only \
     <remote>/<T 环境分支>...<source-tip> \
     --not <base>
   ```

   - 清单为空且基线明确 → 本任务改动已包含在 T（可能被人工同步过）→ 记录“已包含在 T，跳过”，继续下一仓库/下一级
   - 输出基线来源（`gitflowBase` / 首次记录 / merge 恢复）、被排除的 merge 提交；基线之前的源环境历史已排除，不询问范围
   - 清单异常（为空但基线无法确定、用户明确知道应有改动、源环境分支被重写等）→ 停摆并建议检查源分支或改用 `/gitflow:promote --commits` 单独处理
   - 基线可用时，源环境 MR **已合并**后仍能识别任务提交；不依赖源环境当前 tip 作为排除边界；基线缺失且首次使用时源分支已合入会停摆

4. 生成提升分支名：按 `branch_pattern` 用反解出的 `{user}`、`{type}`、`{ticket}` 与目标环境 T 重新生成 `<promotion-branch>`；校验 `check-ref-format`，不得等于源分支、任一环境分支或保护分支。

#### 7.2 已有 MR 与分支状态

1. 检查该级是否已有打开的 MR：

   ```bash
   (cd <root> && glab mr list --source-branch <promotion-branch> --target-branch <T 环境分支> --state opened)
   ```

   - 已有 → **只记录链接，不直接跳过**：继续第 2 步校验分支进度。源分支后续被 push 新提交时 MR 会自动更新，所以已有 MR 不代表分支已经包含本次全部预期提交
   - glab 不可用 → 停摆

2. 检查提升分支状态：

   ```bash
   git -C <root> show-ref --verify --quiet refs/heads/<promotion-branch>
   git -C <root> ls-remote --exit-code --heads <remote> <promotion-branch>
   ```

   - 本地与远端都不存在 → `git branch --no-track <promotion-branch> <remote>/<T 环境分支>`，从 T 新建
   - 仅远端存在 → `git branch --no-track <promotion-branch> <remote>/<promotion-branch>`，采用远端分支
   - 本地存在：
     - 远端不存在 → 使用本地
     - 本地与远端相同 → 使用本地
     - 本地领先远端 → 使用本地，稍后推送
     - 远端领先本地或已分叉 → **停摆**，提示先对齐该提升分支；不 force、不 reset
   - 任何情况下都**不覆盖、不复用源任务分支、不删除已有分支**
   - 新建本地提升分支后记录其基线（供后续从该分支继续提升）；采用远端已有分支时不覆盖：

     ```bash
     BASE=$(git -C <root> rev-parse <remote>/<T 环境分支>)
     git -C <root> config branch.<promotion-branch>.gitflowBase "$BASE"
     ```

3. 决定 worktree：

   ```bash
   git -C <root> worktree list --porcelain
   ```

   - 分支未被任何 worktree 检出 → 在系统临时目录创建尚不存在的唯一路径（如 `<tmp>/gitflow-deliver-<repo>-<T>-<timestamp>`），执行：

     ```bash
     git -C <root> worktree add <work-root> <promotion-branch>
     ```

   - 分支已被检出：
     - 路径是上次遗留的 `gitflow-deliver-*` 临时 worktree → 复用该 `<work-root>`
     - 其他 worktree 或主工作区 → **停摆**，报告路径；不抢占、不切换
   - worktree 创建失败 → 停摆；已创建的分支保留，不回滚

4. 在 `<work-root>` 检查 core §2.3：

   - 存在进行中的 cherry-pick/rebase/merge/revert → **停摆**，报告 worktree 路径与继续/终止方式；本命令不自动 `--continue`、`--skip`、`--abort`
   - detached HEAD 或工作区有未提交改动（非进行中操作）→ 停摆
   - 校验 branch 上游：为空或指向 `<remote>/<promotion-branch>` 才继续；指向其他分支 → 停摆

#### 7.3 校验已应用进度并续接 cherry-pick

1. 取提升分支相对当前目标环境已经包含的提交：

   ```bash
   git -C <work-root> rev-list --reverse --no-merges --cherry-pick --right-only \
     <remote>/<T 环境分支>...<promotion-branch> \
     --not <remote>/<T 环境分支>
   ```

   同时检查是否存在 merge 提交：

   ```bash
   git -C <work-root> rev-list --merges <remote>/<T 环境分支>..<promotion-branch>
   ```

   有 merge 提交 → 停摆，不用 `--no-merges` 静默忽略。

2. 将已应用提交的 **subject 序列**与 7.1 的清单逐项比较：

   - 数量与 subject 完全一致 → 已完整，跳过 cherry-pick
   - 已应用 subject 是清单的**前缀**（数量更少）→ 从清单的下一项继续 cherry-pick
   - 其他情况（多出提交、顺序不符、subject 不匹配）→ **停摆**，输出两边清单；不猜测、不覆盖、不删除分支

   > 续接依据是 cherry-pick 保留原提交信息；冲突解决会改写 patch，但不改写 subject，因此前缀比较可同时覆盖“已完整但未建 MR”和“上次中断后继续”。

3. 对需要继续的提交，从旧到新逐个执行：

   ```bash
   git -C <work-root> cherry-pick <sha>
   ```

   - 成功 → 继续下一个
   - 冲突 → 按 core §5.5 处理：限额内自动解决并 `cherry-pick --continue`，记录解决摘要；超出限额、二进制/锁文件/生成物/敏感文件/子模块/`DD/AU/UA/DU/UD`、非冲突失败或空提交 → **停摆**，保留 worktree 现场
   - 不 `--skip`、不 `--abort`、不 reset

4. 全部完成后确认：

   ```bash
   git -C <work-root> status --porcelain=v1
   ```

   必须为空，且 core §2.3 无进行中操作；否则停摆。

#### 7.4 推送并创建提升 MR

1. 推送：

   ```bash
   git -C <work-root> push -u <remote> HEAD
   ```

   推送失败 → 停摆；不 force、不自动 pull/rebase。

2. **若第 7.2 步已记录到打开的 MR**：推送后该 MR 会自动包含新提交；不重复创建，直接记录链接并进入第 3 步。若没有 MR，读取 `~/.claude/commands/gitflow/merge.md`，按其第 6-15 步创建“提升分支 → T 环境”的 MR：

   - `<root>` 替换为 `<work-root>`；所有 `glab` 命令在 `<work-root>` 下执行
   - 目标环境固定为 T；`{{merge_type}}` 填“链式同步”
   - `{{summary}}` 增加一行：“本任务链式提升到 `<T>`（任务源分支 `<task-branch>`，源环境 `<S>`；每一级独立 cherry-pick，源环境 MR 不要求已合并）”，并列出本次清单中的提交（短 hash + subject）与提升分支提交；已在目标环境补丁等价的提交注明跳过
   - 审核人、Draft 参数沿用到所有 MR；提升 MR **不删除源分支**（不启用 `remove_source_branch`）
   - MR 创建失败、冲突预检失败、glab 不可用 → 停摆

3. 记录 MR 链接。若 `<work-root>` 是 `gitflow-deliver-*` 临时 worktree（本次创建或上次遗留复用）且工作区干净：

   ```bash
   git -C <root> worktree remove <work-root>
   ```

   不加 `--force`；移除失败只记录并保留路径，不阻断其他已成功的 MR。

#### 7.5 仓库与层级顺序

- 同一级 T 内按参与仓库顺序逐个处理；任一仓库失败 → 停摆整个命令，不再处理后续仓库与后续层级
- 当前级所有仓库完成后，再进入下一级 T
- 某一仓库在 T 的清单为空只跳过该仓库该级，不影响其他仓库或其他层级

### 8. 输出结果

成功或停摆都按以下结构输出；**MR 链接单独一行、只输出原始 URL**，不拼接中文、全角括号或“已创建”等说明。

```text
## gitflow:deliver
- 操作仓库: <name>（<root>）
- 任务分支: <task-branch>
- 参与仓库: <a, b, c>
- 源环境: <S>（分支名）
- 目标环境: <T>（显式 / 缺省链顶）
- 提升路径: <S> → <T1> → <T2>（每级独立 MR）
- 远端: <remote>

### 执行
1. 提交: <repo> 已提交 <hash> 并推送；<repo> 无改动、仅推送 / 无改动
2. 合入 <S>: <repo> 已创建 / 已有 MR / 已包含在源环境，无需 MR
3. 提升 <T1>: <repo> 基线 <gitflowBase / 首次记录 / merge 恢复>；已创建 / 已有 MR / 已包含
4. 提升 <T2>: ...

### MR 汇总
#### <repo-a>
- 任务分支 → <S 环境分支>
<url>
- <T1 环境分支> 提升
<url>

#### <repo-b>
- 任务分支 → <S 环境分支>
<url>

### 结果
- 状态: 成功 / 停摆
- 跳过: <阶段与原因>
- 当前分支: 各参与仓库保持在 <task-branch>（提升在临时 worktree 完成）
- 保留 worktree: <path>（仅停摆时，附恢复命令）
- 下一步: <review/合并 MR 的建议；停摆时说明修复后重跑 /gitflow:deliver>
```

停摆时必须额外说明：

- 停在哪一步、哪个仓库、哪个环境
- 已完成与未执行的阶段
- 提交阶段停摆时，乱码修复/格式化产生的改动保留在工作区，不自动回滚；用户处理后再重跑
- 保留的 worktree 路径与可选的 `git cherry-pick --continue` / `--skip` / `--abort`（不自动执行）
- 恢复方式：处理问题后重跑同一条命令；已完成阶段会自动跳过

## 停摆条件

通用停摆条件见 core §2.3（进行中操作与 HEAD）、§2.4（远端）、§5（保护分支 / 命令失败 / 状态不符）。本命令特有：

- 当前分支不是任务分支、是保护分支，或源环境不在 `active`
- 显式目标环境非法、低于源环境；提升路径中有环境缺少 `envs` 映射
- 显式 `--repo` / `--repos` 的仓库不存在、目录不可用，或未检出同一任务分支
- fetch 失败、源/目标环境分支不存在、任务分支远端领先或已分叉
- 任务分支基线无法确定：首次使用且任务分支已合入源环境，又找不到可恢复的 merge 提交；或基线不是 `<source-tip>` 的祖先
- 提交阶段：敏感文件未确认、内嵌技能失败、commit 失败、push 被拒绝或落后上游
- 合入阶段：有提交但 glab 不可用、冲突预检失败、MR 创建失败
- 提升阶段：提升分支与远端分叉、分支被其他 worktree 检出、worktree 创建失败
- 提升分支已有提交与预期清单不匹配（多出、乱序、subject 不符）或含 merge 提交
- cherry-pick 超出 core §5.5 限额、非冲突失败、空提交
- 推送提升分支失败、提升 MR 冲突预检失败、glab 不可用或 MR 创建失败
- `--reviewer` 与 `--no-reviewer` 同时使用

## 安全边界

- **只创建 MR，不合并 MR**：不调用 `glab mr merge`，不批准、不关闭 MR
- **不删除、不覆盖已有分支**：提升分支已存在时只做严格校验与续接；不匹配即停摆
- **不切换主工作区**：提交与合入在参与仓库主工作区完成；所有提升阶段在临时 worktree 完成
- **不执行破坏性操作**：不 `reset --hard`、不 `rebase`、不 `force push`、不 `--amend`、不 `cherry-pick --abort/--skip`、不 `worktree remove --force`、不自动 stash
- **异常不降级为跳过**：任何需要人工判断的异常都停摆；不为了“跑完”而忽略失败仓库或层级
