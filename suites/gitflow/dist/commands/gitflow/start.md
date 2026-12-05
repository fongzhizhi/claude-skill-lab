---
name: "gitflow:start"
description: 从 ONES 工单创建任务分支：解析工单与环境，未指定环境时使用链式顶端（通常 dev），按 {user}/{feat|fix}/{version}-{ticket} 从远端环境分支创建且不跟踪环境分支。支持 --repo 指定配置中的兄弟仓库，支持 --repos 为多个仓库创建并切换同名对齐任务分支。操作仓库工作区不干净、工单/环境/类型无法确定或分支已存在时停摆询问；对齐仓库工作区不干净只提醒。
category: git
---
# /gitflow:start

从 ONES 工单创建任务分支。**执行前必须先读取 `~/.claude/skills/gitflow-core/SKILL.md`**，配置读取、操作仓库、前置检查、环境解析、工单解析、分支命名与安全边界全部以 core 为准；本文件只描述 start 的独有流程。

- 开发中发现本次任务还需修改其他仓库时，先在对应仓库创建同名任务分支再修改（core §2.5.1）：`/gitflow:start <单号> --repo <仓库名> --branch <当前任务分支名>`

## 参数

| 参数 | 说明 |
| --- | --- |
| `<ONES 单内容 / 单号 / 链接>` | 必填。可粘贴整段工单（ID + 标题 + 链接），也可只给 `PRO-159115` |
| `[环境]` | 可选，如 `4.1`。未指定时按 core 规则使用 `default_env`，缺省为链式顶端（通常 `dev`） |
| `--repo <name>` | 操作配置 `repos` 中的指定仓库，无需切换目录；缺省为当前仓库 |
| `--repos <a,b,c\|all>` | 同时在指定兄弟仓库创建并切换同名对齐任务分支；`all` 表示配置中除操作仓库外、当前工作区可用的全部仓库（全局配置中缺失的仓库跳过） |
| `--type feat\|fix` | 可选，显式指定分支类型；优先级高于措辞与前缀映射 |
| `--branch <name>` | 可选，自定义分支名（跳过 `branch_pattern`，仍须通过 `git check-ref-format` 且不能是保护分支） |
| `--no-fetch` | 跳过 `git fetch`（仅在明确知道远端状态时使用；默认必须 fetch） |

```text
/gitflow:start PRO-159115【冒烟测试】显示颜色设置背景色之后，重新打开PCB，背景色丢失
heep:ones.lceda.com/project/#team/TkSb58GQ/issue/PRO-159115
4.1环境的缺陷

/gitflow:start PRO-159115 4.1环境的缺陷 --repos pro-pcb,pro-api
```

## 流程

1. **读取共享规则**：读取 `~/.claude/skills/gitflow-core/SKILL.md`；若不存在，停摆并提示先部署 gitflow 套件。

2. **解析操作仓库与配置**：按 core 第 1 节查找配置，按 §2.1 确定 `<root>`；`--repo` 指向的仓库必须在配置中且是 Git 仓库根目录。

3. **前置检查**：按 core §2.2 检查工作区、§2.3 检查进行中的 Git 操作与 detached HEAD。工作区不干净 → 停摆并列选项，**不得**先切分支。

4. **解析工单**：按 core §4.2 提取单号、标题、链接。无法提取单号 → 停摆，请用户粘贴完整工单或单号。

5. **确定目标环境**：显式参数 → 用户文本 → `default_env` → `active`/`chain` 顶端。输出必须写明依据，例如：

   ```text
   目标环境: dev（未指定环境，使用链式顶端默认值）
   ```

6. **确定分支类型**：`--type` → 用户措辞（缺陷/修复 → fix；需求/新增 → feat）→ ONES 前缀映射 → 无法确定则停摆。**用户说是缺陷时，`PRO-*` 也建 `fix` 分支。** `--branch` 已显式给出分支名时可跳过本步的类型推断。

7. **生成分支名**：按 `branch_pattern` 替换并校验：

   ```bash
   git -C <root> check-ref-format --branch "<branch>"
   ```

   `--branch` 自定义时同样校验；分支名等于任一环境分支或 `protected` → 停摆。

8. **同步远端**（默认执行）：

   ```bash
   git -C <root> fetch <remote> --prune
   ```

   fetch 失败 → 停摆，原样输出错误。

9. **校验环境分支存在**：

   ```bash
   git -C <root> ls-remote --exit-code --heads <remote> <env-branch>
   ```

   退出码 `2`（不存在）→ 停摆，报告“环境分支不存在”，列出 `repos.<repo>.envs` 的配置，让用户核对。

10. **检查同名分支**：

    - 当前已在该分支 → 报告“已在该任务分支”，直接输出结果，不重复创建。
    - 本地存在同名分支 → 停摆，询问“切换到该分支继续”还是“放弃”。
    - 仅远端存在同名分支 → 停摆，询问“复用远端分支（`git checkout --track -b`）”还是“放弃”。
    - 绝不覆盖、重命名或删除已有分支。

11. **创建分支**（不跟踪环境分支）：

    ```bash
    git -C <root> checkout --no-track -b <branch> <remote>/<env-branch>
    ```

12. **确认上游为空并记录任务分支基线**：

    ```bash
    git -C <root> rev-parse --abbrev-ref --symbolic-full-name '@{u}'
    ```

    预期失败（无上游）。若意外存在上游 → 停摆报告，不自动 `--unset-upstream`。

    上游为空后，写入任务分支基线，供 `/gitflow:promote`、`/gitflow:deliver` 识别本任务自有提交：

    ```bash
    BASE=$(git -C <root> rev-parse <remote>/<env-branch>)
    git -C <root> config branch.<branch>.gitflowBase "$BASE"
    ```

    - 只在新创建分支时写入；复用已有分支不覆盖既有基线
    - `--branch` 指定的自定义分支同样写入
    - 基线与本地 Git 配置绑定，不属于 `~/.claude/gitflow.json`

13. **为兄弟仓库创建并切换对齐分支**（仅当指定 `--repos`）：

    对每个仓库（`all` 展开为配置中除操作仓库外、**当前工作区可用**的全部仓库；`all` 展开时路径不可用的条目跳过并列出，显式列出的仓库缺失则按第 1 项停摆；去重，忽略操作仓库本身）：

    1. 校验仓库名存在于 `repos`；显式列出的仓库路径解析后必须是 Git 仓库根目录，否则停摆；`all` 展开时跳过不可用条目
    2. 按 core §2.2 检查该仓库工作区；不干净 → **只提醒、不阻断**，说明现有改动会随切换带入新分支。随后若 checkout 因改动与环境分支冲突而失败，按第 8 项停摆，不 stash、不覆盖
    3. 按 core §3 校验该仓库 `envs` 有目标环境映射；没有 → 停摆
    4. 同步远端（除非 `--no-fetch`）：

       ```bash
       git -C <sibling-root> fetch <remote> --prune
       ```

    5. 校验该仓库的环境分支存在：

       ```bash
       git -C <sibling-root> ls-remote --exit-code --heads <remote> <sibling-env-branch>
       ```

    6. 检查同名分支：
       - 当前已检出该分支 → 报告“已在该对齐分支”，视为已对齐，跳过创建与切换
       - 本地已存在同名分支（未检出）→ 停摆，询问“切换到该分支继续（`git checkout <branch>`）/ 跳过该仓库 / 放弃”
       - 仅远端存在同名分支 → 停摆，询问“从远端同名分支创建（`git checkout --track -b <branch> <remote>/<branch>`）/ 从环境分支新建 / 跳过该仓库 / 放弃”
       - 都没有 → 继续
    7. **创建并切换**兄弟仓库到对齐分支（不跟踪环境分支）：

       ```bash
       git -C <sibling-root> checkout --no-track -b <branch> <remote>/<sibling-env-branch>
       ```

    8. 确认新分支上游为空，并记录任务分支基线：

       ```bash
       git -C <sibling-root> rev-parse --abbrev-ref --symbolic-full-name '<branch>@{u}'
       BASE=$(git -C <sibling-root> rev-parse <remote>/<sibling-env-branch>)
       git -C <sibling-root> config branch.<branch>.gitflowBase "$BASE"
       ```

       预期失败（无上游）；意外存在上游 → 停摆报告。checkout 失败（工作区改动与切换冲突等）→ 停摆，报告该仓库原始错误与已完成切换的仓库，不 stash、不强制切换。只在新创建分支时写入基线；复用已有分支不覆盖。

    > 兄弟仓库创建后**直接切换**，使多个仓库立即处于同一任务分支，无需等到真正开始开发再切。切换不会丢弃原有未提交改动（git 会尽量带入新分支），只有改动与切换目标冲突时才失败并停摆；不得为让切换成功而 stash、reset 或覆盖。

    任一仓库失败 → 停摆，报告已创建/已切换与未处理的仓库；不自动删除已创建分支、不回滚已切换的仓库。

14. **输出结果**：操作仓库、分支名、基于的环境分支、工单、目标环境及依据、对齐仓库表（仓库 / 分支 / 是否新建 / 是否已切换）、下一步建议（`/gitflow:commit`）。首次 push 由 `/gitflow:commit` 用 `git push -u <remote> HEAD` 完成（`<remote>` 缺省 `origin`）。开发中发现其他仓库也要改时，提示先按 core §2.5.1 用 `--repo <仓库名> --branch <当前任务分支名>` 建对齐分支（该仓库与当前任务分支对齐）。

## 停摆条件

通用停摆条件见 core §2（工作区 / 进行中操作 / 远端）、§5（保护分支 / 命令失败 / 状态不符）。本命令特有：

- 工单无法解析、单号不唯一、类型无法确定
- 目标环境不在 `active`、`envs` 缺少映射、环境分支不存在
- 分支名非法或指向保护分支
- 操作仓库或对齐仓库存在同名分支
- 显式 `--repos` 指定的对齐仓库不可用，或任一参与对齐的仓库环境映射缺失（`all` 展开时跳过当前工作区不存在的仓库；工作区不干净只提醒，但仍需成功 checkout，冲突失败即停摆）

## 输出示例

```text
## gitflow:start
- 操作仓库: pro-ui（D:/Code/GitEditor/editor-pro/pro-ui）
- 当前分支: dev
- 目标环境: 4.1（用户文本“4.1环境的缺陷”）
- 远端: origin

### 执行
1. 工单: PRO-159115 【冒烟测试】显示颜色设置背景色之后，重新打开PCB，背景色丢失
2. 类型: fix（用户措辞“缺陷”）
3. 校验环境分支: pro-ui/4.1 存在
4. 创建: jiangshun/fix/4.1-PRO-159115 ← origin/pro-ui/4.1（--no-track）
5. 对齐分支:
   - pro-pcb  jiangshun/fix/4.1-PRO-159115 ← origin/pro-pcb/4.1（新建，已切换）
   - pro-api  jiangshun/fix/4.1-PRO-159115 ← origin/pro-api/0.3（新建，已切换）

### 结果
- 状态: 成功
- 分支: jiangshun/fix/4.1-PRO-159115（操作仓库，已切换）
- 下一步: 开发完成后运行 /gitflow:commit；开发中发现其他仓库也要改时，先用 --repo <name> --branch <当前分支> 建对齐分支（core §2.5.1）
```
