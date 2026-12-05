---
name: "gitflow:promote"
description: 将任务分支的改动提升到更高环境，不要求源分支已合入源环境：解析源/目标环境，以源任务分支自有提交（本轮 /gitflow:start 之后新增；以任务分支基线排除基线历史与 sync 带入的环境历史，再排除目标环境已含/补丁等价提交）作为 cherry-pick 清单（可用 --commits 覆盖），从目标环境新建任务分支，逐一 cherry-pick（限额内自动解决冲突，无法解决则停摆），推送后按 /gitflow:merge 创建 MR。支持 --repo / --repos 逐仓库处理，兄弟仓库用临时 worktree 不切换主工作区；提交清单为空、基线无法确定、分支已存在、冲突超限或 MR 失败时停摆。
category: git
---
# /gitflow:promote

把**任务分支的改动**提升到更高环境，**不要求源分支已合入源环境**。核心流程：从目标环境新建任务分支 → 逐一 cherry-pick **源任务分支自有提交**（本轮 `/gitflow:start` 之后新增；以任务分支基线排除基线历史与 sync 带入的环境历史，再排除目标环境已含与补丁等价提交）→ 按 `/gitflow:merge` 创建 MR。**执行前必须先读取 `~/.claude/skills/gitflow-core/SKILL.md`**。

> 每次提升都使用独立的新任务分支（分支名中的 `{version}` 换成目标环境），不复用源任务分支，也不直接操作环境分支。冲突在提升分支上解决，不影响源任务分支与源/目标环境。源环境的 MR 无论是否已合并，都可以直接提升；两侧的合入互不阻塞。
>
> `/gitflow:deliver` 的提升阶段复用本命令的提交清单、cherry-pick 与冲突规则，但每个目标环境都独立从目标环境建分支、直接 pick 原始任务分支自有提交；所有提升仓库（含操作仓库）使用临时 worktree，不切换主工作区。本命令中“操作仓库切换主工作区”“不自动提升同名分支兄弟仓库”的行为不适用于 deliver。

## 参数

| 参数 | 说明 |
| --- | --- |
| `[环境]` | 目标环境，如 `dev`。缺省为 `chain` 中源环境之后的第一个 `active` 环境 |
| `--repo <name>` | 操作配置 `repos` 中的指定仓库；缺省为当前仓库。该仓库当前必须检出源任务分支，执行时会切换其主工作区到新分支 |
| `--repos <a,b,c\|all>` | 在操作仓库之外，依次处理指定的兄弟仓库；`all` 展开为配置中当前工作区可用、本地或远端存在源任务分支的仓库，能否提升由逐仓库提交清单判断。兄弟仓库使用临时 worktree，**不切换主工作区** |
| `--commits <base>..<head>` | 覆盖自动清单，显式指定待 cherry-pick 范围；也可只给一个 `<sha>`。基线可用时排除基线之前的历史；目标环境已含与补丁等价提交始终排除。仅允许单仓库执行 |
| `--reviewer @name` | 传给 MR 创建流程；可重复 |
| `--no-reviewer` | 强制不指定审核人；与 `--reviewer` 同时出现 → 停摆 |
| `--draft` | 创建 Draft MR |
| `--remove-source-branch` | MR 合并后删除提升分支（默认取配置 `mr.remove_source_branch`；链式提升建议保持 `false`，便于下一级继续识别提交） |
| `--dry-run` | 只解析并输出提交清单、分支计划与预检结果，不写入 `gitflowBase`、不创建分支、不 cherry-pick、不创建 MR |

```text
/gitflow:promote dev
/gitflow:promote dev --repo pro-pcb
/gitflow:promote dev --repos pro-pcb,pro-api
/gitflow:promote dev --repos all --dry-run
/gitflow:promote dev --commits 3a1b2c3..9f8e7d6
/gitflow:promote dev --commits 4c5d6e7
```

## 流程

1. **读取共享规则与配置**：读取 core，按第 1 节定位配置；按 §2.1 确定操作仓库。`--repo` 指向的仓库必须在配置中且是 Git 仓库根目录。

2. **前置检查（操作仓库）**：按 core §2.2 检查主工作区、§2.3 检查进行中的 Git 操作与 detached HEAD。工作区不干净 → 停摆，**不得**先切分支。

3. **解析源分支与源环境**：操作仓库的当前分支（`git -C <root> branch --show-current`）必须能按 core §4.3 反解为任务分支，得到 `{user}`、`{type}`、`{version}`、`{ticket}`。非任务分支、保护分支或 `{version}` 不在 `active` 中 → 停摆。源环境 = `{version}`，源任务分支 = 该分支。

4. **确定目标环境**：

   - 显式 `[环境]`：必须在 `active` 中、在 `chain` 中高于源环境；与源环境相同或更低 → 停摆
   - 缺省：`chain` 中源环境之后的第一个 `active` 环境；没有 → 停摆“已在链式顶端”
   - 显式环境跳过中间 `active` 环境 → 输出“跳过中间环境 X”的警告，`merge_type` 记为“用户指定”；直接相邻则记为“链式同步”

5. **解析参与仓库**：

   - 操作仓库始终处理（当前仓库，或 `--repo` 指定仓库）
   - `--repos <a,b,c>`：按给定顺序追加；名字不在配置中 → 停摆；显式列出的仓库不可用或源分支不存在 → 记录该仓库失败并继续其他仓库
   - `--repos all`：展开为配置中除操作仓库外、路径可用、本地或远端存在源任务分支的仓库；是否有可提升提交由第 6 步逐仓库判断，不满足的跳过并列出原因
   - 去重；显式列表包含操作仓库时忽略并注明
   - 解析出参与仓库后，立即校验每个仓库的 `envs` 都有源环境与目标环境映射；操作仓库缺失 → 整体停摆，兄弟仓库缺失 → 记录该仓库失败并继续
   - 无 `--repos` 时只处理操作仓库；**不因为兄弟仓库检出同名分支就自动提升**

6. **逐仓库生成待提升提交清单**（对每个参与仓库依次执行）。本步的 `<root>` 指**当前正在处理的仓库根目录**（操作仓库或兄弟仓库主工作区）；第 7 步创建 worktree 后，分支内操作改用 `<work-root>`：

   1. 同步远端：

      ```bash
      git -C <root> fetch <remote> --prune
      ```

   2. 确定源任务分支 tip，**不检查它是否已合入源环境**：

      ```bash
      git -C <root> rev-parse --verify --quiet refs/heads/<source-branch>
      git -C <root> rev-parse --verify --quiet refs/remotes/<remote>/<source-branch>
      ```

      - 两者都存在：相同 → 用本地 tip；本地是远端祖先 → 用远端 tip（远端更新）；远端是本地祖先 → 用本地 tip；已分叉 → 该仓库失败，提示先同步源分支或用 `--commits`
      - 只存在一个 → 使用它
      - 都不存在 → 该仓库失败“找不到源任务分支，先 `/gitflow:commit` 推送”
      - 输出注明 tip 来源；本命令**不检查源环境 MR 的合并状态**，也不要求在源环境上找到 merge/squash 提交；源环境分支用于记录/恢复任务分支基线（第 4 小步），不直接用当前 tip 排除任务提交

   3. 若指定 `--commits`（仅单仓库）：

      - 同样先解析并校验源环境分支可用（`git -C <root> rev-parse --verify --quiet refs/remotes/<remote>/<source-env-branch>`）；失败 → 该仓库失败“源环境分支不存在”
      - 含 `..`：校验 `base`、`head` 存在，`base` 是 `head` 祖先，`head` 是 `source-tip` 祖先或等于 `source-tip`；然后 `git -C <root> rev-list --reverse --no-merges <base>..<head>`。范围内若有 merge 提交，统计数量并在输出中警告“merge 提交被排除”
      - 单个 `<sha>`：校验对象存在且**不是 merge 提交**（`git rev-list --parents -n 1` 只有两个字段）；作为唯一候选提交（仍经第 5 小步排除基线之前的历史与目标环境已含项）。该提交不是 `source-tip` 祖先时允许，但输出中注明
      - 任一校验失败或结果为空 → 停摆

   4. 未指定 `--commits` → 生成默认清单。先解析源环境分支（`envs[<源环境>]`）并确认它可用：

      ```bash
      git -C <root> rev-parse --verify --quiet refs/remotes/<remote>/<source-env-branch>
      ```

      失败 → 该仓库失败“源环境分支不存在”，提示检查配置 `envs` 与远端分支是否存在。

      然后按 core §3「任务分支基线」解析 `<base>`：

      ```bash
      git -C <root> config --get branch.<source-branch>.gitflowBase
      ```

      - 基线存在且是 `<source-tip>` 的祖先 → 使用它
      - 基线不存在且 `<source-tip>` **不是**源环境分支的祖先 → 记录当前源环境 tip：

        ```bash
        BASE=$(git -C <root> rev-parse <remote>/<source-env-branch>)
        git -C <root> config branch.<source-branch>.gitflowBase "$BASE"
        ```

      - 基线不存在且 `<source-tip>` 已是源环境分支的祖先 → 按 core §3 尝试从源环境第一父历史中最早的 merge 提交恢复基线；找不到（通常是 fast-forward）→ 该仓库失败，**不要用空清单跳过**
      - 基线存在但不是 `<source-tip>` 的祖先（分支被重写）→ 该仓库失败

      按**任务分支基线**生成清单：

      ```bash
      git -C <root> rev-list --reverse --no-merges --first-parent --cherry-pick --right-only \
        <remote>/<target-env-branch>...<source-tip> --not <base>
      ```

      - 语义：只取**本轮 `/gitflow:start` 从源环境分支创建该任务分支之后新增的提交**；基线之前的源环境历史（如 `4.1` 上长期存在、尚未进入目标环境的提交）不属于本任务，必须排除
      - `--first-parent` 只沿任务分支第一父链取提交，排除 `/gitflow:sync` 经 merge 带入的环境历史
      - `--cherry-pick` 排除目标环境已有补丁等价的提交；`--no-merges` 排除 merge 提交
      - 基线可用时，源环境 MR **已合并**后仍能识别任务提交，未合并、squash、rebase、fast-forward 都不影响基线判定；基线缺失且首次使用时源分支已合入会停摆
      - `<remote>/<target-env-branch>` 无法解析 → 该仓库失败，提示检查配置 `envs` 与目标分支是否存在
      - 清单为空：基线明确时表示目标环境已包含本任务提交（或本任务没有自有提交），按下方「清单为空」处理；基线无法确定时停摆，不把空清单当作完成
      - 统计源分支自有 merge 提交数（`git -C <root> rev-list --right-only --cherry-pick --count --merges <remote>/<target-env-branch>...<source-tip> --not <base>`）；大于 0 时在输出中警告“源分支包含合并提交，其冲突解决改动不会自动重放”

      > **范围判定只有这一条规则，不得向用户询问范围。** 不得因源环境与目标环境长期分叉、清单中出现大量提交而弹出“只合并本次任务提交 / 按自动清单全量 / 停摆”之类的选项；清单始终是「源任务分支自有提交 − 目标环境已含/补丁等价提交」。清单为空且基线无法确定、源环境分支不可解析，或清单中出现与工单明显无关、疑似源环境历史的提交（如基线被 force-push/重写）时，**停摆并报告**，建议用 `--commits` 显式限定，而不是让用户选择范围。

   5. 过滤与校验：

      - 默认清单已由任务分支基线、`--first-parent` 与 `--cherry-pick` 完成“源环境历史 + 目标环境已含/补丁等价”过滤，无需逐个再判断
      - `--commits` 清单逐个判断（显式覆盖同样只提升本任务自有提交，不因显式范围而重放源环境历史）：
        - 基线/源环境历史：
          - 若 `<base>` 可用：`git -C <root> merge-base --is-ancestor <sha> <base>`，退出码 `0` → 跳过并记录“基线之前的提交，不属于本任务”
          - 否则若 `<source-tip>` **不是**源环境分支的祖先：`git -C <root> merge-base --is-ancestor <sha> <remote>/<source-env-branch>`，退出码 `0` → 跳过并记录
          - 否则（源分支已合入且无基线）：**不再**用源环境分支做排除，按用户显式范围执行，只排除目标环境已含/补丁等价提交；输出注明“源分支已合入且无基线，按显式范围过滤”
        - 目标环境已含：`git -C <root> merge-base --is-ancestor <sha> <remote>/<target-env-branch>`，退出码 `0` → 跳过并记录
        - 补丁等价：`git -C <root> cherry <remote>/<target-env-branch> <head>`（`<head>` 为范围终点或单个 `<sha>`），输出中 `- <sha>` 的提交跳过并记录
      - 清单为空 → 该仓库失败“没有可提升的提交”

   6. 输出提交清单（短 hash + subject）、基线来源（`gitflowBase` / 首次记录 / merge 恢复）、跳过项与被排除的 merge 提交；存在基线之前的源环境历史提交时注明“基线之前的提交已排除，不属于本任务”；`--dry-run` 在完成所有仓库的提交清单后停止。

7. **创建提升分支**（逐仓库，紧接第 6 步）。这一步等价于 `/gitflow:start` 从目标环境准备分支（同一 `branch_pattern`、同一 `--no-track` 规则），但复用第 3 步已反解的身份与工单，不重新解析工单：

   - 新分支名：按 `branch_pattern` 用反解出的 `{user}`、`{type}`、`{ticket}` 与**目标环境**重新生成；与源分支相同 → 失败
   - 校验目标环境分支在 fetch 后可用：

     ```bash
     git -C <root> rev-parse --verify --quiet refs/remotes/<remote>/<target-env-branch>
     ```

     失败 → 该仓库失败，检查 `envs` 映射与远端分支是否存在
   - 校验：

     ```bash
     git -C <root> check-ref-format --branch "<new-branch>"
     git -C <root> show-ref --verify --quiet refs/heads/<new-branch>
     git -C <root> ls-remote --exit-code --heads <remote> <new-branch>
     ```

     本地已存在（退出码 `0`）或远端已存在 → 该仓库失败，**不覆盖、不复用、不删除**；`ls-remote` 其他非零 → 停摆
   - 新分支等于任一环境分支或 `protected` → 失败
   - **操作仓库**（主工作区）：

     ```bash
     git -C <root> checkout --no-track -b <new-branch> <remote>/<target-env-branch>
     ```

     创建后确认上游为空；意外存在上游 → 停摆，不自动 `--unset-upstream`。本仓库后续的 `<work-root>` = `<root>`。

     并记录提升分支基线（供后续从该分支继续提升）：

     ```bash
     BASE=$(git -C <root> rev-parse <remote>/<target-env-branch>)
     git -C <root> config branch.<new-branch>.gitflowBase "$BASE"
     ```

   - **`--repos` 兄弟仓库**（临时 worktree，不切换主工作区）：

     ```bash
     git -C <sibling-root> branch --no-track <new-branch> <remote>/<target-env-branch>
     BASE=$(git -C <sibling-root> rev-parse <remote>/<target-env-branch>)
     git -C <sibling-root> config branch.<new-branch>.gitflowBase "$BASE"
     git -C <sibling-root> worktree add <temp-dir> <new-branch>
     ```

     临时目录使用系统临时目录下**尚不存在**的唯一路径（如 `<tmp>/gitflow-promote-<repo>-<timestamp>`）并记录。`worktree add` 失败 → 该仓库失败并保留已创建分支；创建后确认 worktree 上游为空。本仓库后续的 `<work-root>` = `<temp-dir>`。

8. **逐一 cherry-pick**（在新分支所在工作区 `<work-root>`，从旧到新）：

   ```bash
   git -C <work-root> cherry-pick <sha>
   ```

   - 成功 → 继续下一个
   - 冲突（`git -C <work-root> diff --name-only --diff-filter=U` 非空）→ 按 core §5.5 处理：
     1. 统计冲突文件/冲突块/冲突行；超出限额、二进制、锁文件、生成物、敏感文件、子模块、`DD/AU/UA/DU/UD` → **停摆该仓库**，保留现场
     2. 限额内读取 base/ours/theirs（base = `<sha>^`，ours = 提升分支，theirs = `<sha>`）并按意图合并；不得整段选边
     3. 清除冲突标记，完成 core §5.5.3 的校验
     4. `git -C <work-root> add <已解决文件>` → `GIT_EDITOR=true git -C <work-root> cherry-pick --continue`
     5. 记录解决摘要；**不逐次询问**，继续后续提交
   - 非冲突失败、空提交（`git cherry-pick` 提示 previous cherry-pick is now empty）→ **停摆该仓库**，输出原始错误；不自动 `--skip`、`--abort`、`reset`
   - 全部完成后 `git -C <work-root> status --porcelain=v1` 必须为空；非空 → 停摆该仓库

9. **推送提升分支**：

   ```bash
   git -C <work-root> push -u <remote> HEAD
   ```

   推送失败 → 停摆该仓库；不 force、不自动 pull/rebase。推送后确认上游为 `<remote>/<new-branch>`。

10. **创建提升 MR**：读取 `~/.claude/commands/gitflow/merge.md`，按其第 7-15 步执行，目标环境固定为第 4 步结果。执行时把 merge 命令中的 `<root>` 替换为本仓库的 `<work-root>`（兄弟仓库即临时 worktree）：

    - 所有 `glab` 命令在对应仓库工作区执行：`(cd <work-root> && glab ...)`；`--repo`/worktree 模式下尤其不能依赖会话当前目录
    - 审核人、Draft、删除源分支参数沿用本命令；审核人解析按 core §1.4
    - `{{merge_type}}`：相邻环境为“链式同步”，跳过中间环境为“用户指定”
    - `{{summary}}` 在上述内容前加一行“从 `<源环境>` 提升（源环境 MR 可尚未合并）”，并列出原提交清单（短 hash + subject）与 cherry-pick 后的提交
    - 已有 MR → 视为该仓库完成；冲突预检失败、glab 不可用或创建失败 → 该仓库失败，输出 merge 命令的完整手动创建信息
    - **MR 链接输出**：只输出 `glab` 返回的原始 URL，单独一行，不加括号、中文标签或说明文字。例如 `https://gitlab.example.com/pro-pcb/-/merge_requests/124`；不要写成 `MR: ...（已创建）`。链接中不得拼接中文、全角括号或其他非 URL 字符

11. **兄弟仓库 worktree 收尾**：

    - MR 创建成功、已有 MR，或推送成功后 MR 创建失败但 worktree 干净 → `git -C <sibling-root> worktree remove <temp-dir>`，不加 `--force`
    - cherry-pick 冲突/失败、推送失败、worktree 不干净 → **保留 worktree**，在输出中给出路径与恢复命令
    - 移除失败 → 保留并报告，不强制删除

12. **输出结果**：源/目标环境、每个仓库的提交清单与跳过项、新分支、冲突解决摘要、MR 链接、失败仓库与保留的 worktree 路径。仓库之间相互隔离：一个仓库失败不阻断其他仓库；操作仓库失败也继续处理已列出的兄弟仓库。

    - MR 链接单独一行输出原始 URL，不加中文标签、括号或说明文字
    - 操作仓库停摆时注明：主工作区已切换到提升分支、是否处于 cherry-pick 进行中，以及用户可选的 `git cherry-pick --continue` / `--skip` / `--abort`（不自动执行）
    - 兄弟仓库停摆时给出保留的 worktree 路径与对应恢复命令
    - 最后给出下一个环境（若有）或完成提示

## 停摆条件

通用停摆条件见 core §2（工作区 / 进行中操作 / 远端）、§5（保护分支 / 命令失败 / 状态不符）。本命令特有：

- 操作仓库当前分支不是任务分支、指向保护分支，或 `{version}` 不在 `active`
- 目标环境非法、等于/低于源环境、已在链式顶端、`chain` 中没有下一个 `active` 环境
- `--repos` 中出现配置里不存在的仓库名
- 操作仓库工作区不干净、进行中操作或 detached HEAD
- 源任务分支在本地与远端都不存在，或本地/远端已分叉（显式列出的兄弟仓库记录失败后继续）
- 任务分支基线无法确定：首次使用且任务分支已合入源环境，又找不到可恢复的 merge 提交；或基线不是 `<source-tip>` 的祖先
- `--commits` 非法、单提交模式用于多仓库、源环境或目标环境分支不存在、提交清单为空
- 新分支本地或远端已存在、分支名非法或指向保护分支
- 临时 worktree 创建失败、冲突超出 core §5.5 限额、cherry-pick 非冲突失败/空提交
- 推送失败、MR 冲突预检失败、glab 不可用或创建失败
- `--reviewer` 与 `--no-reviewer` 同时使用

## 输出示例

```text
## gitflow:promote
- 操作仓库: pro-pcb（D:/Code/GitEditor/editor-pro/pro-pcb）
- 当前分支: jiangshun/fix/4.1-CHML-151021
- 源环境: 4.1（分支名）
- 目标环境: dev（链式下一个 active 环境）
- 远端: origin

### 提交清单
- 源分支 tip: a1b2c3d（本地，与远端一致；不检查是否已合入 4.1）
- 识别方式: 任务分支基线 `branch.<branch>.gitflowBase` + first-parent，排除基线历史、origin/pro-pcb/dev 已含与补丁等价提交
- 基线之前的源环境历史: 已排除（4.1 与 dev 长期分叉，历史提交不属于本任务）
- 待 cherry-pick:
  1. 1111111 fix: 修复背景色持久化
  2. 2222222 fix: 补充颜色设置单测
- 已存在于 dev 跳过: 无
- 源分支中的合并提交: 无（已排除）

### 执行
1. 创建: jiangshun/fix/dev-CHML-151021 ← origin/pro-pcb/dev（--no-track）
2. cherry-pick: 2/2 成功
3. push: origin/jiangshun/fix/dev-CHML-151021
4. MR:
   https://gitlab.example.com/pro-pcb/-/merge_requests/124
   - 审核人: @zhangsan（来源: repos.pro-pcb.reviewers）
   - 类型: 链式同步

### 结果
- 状态: 成功
- 下一步: 合并 MR 后，如需继续提升到更高环境，再次运行 /gitflow:promote
```
