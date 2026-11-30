# feedback —— 使用反馈

<!-- 记录配置使用过程中发现的问题与改进建议。 -->

## 2026-11-30（MCP 同步健壮性评审）

- P1 采纳：`mcp.json` 缺 `mcpServers` / 类型错误时，原实现返回空声明并清空托管服务。现改为返回 `null` 并跳过同步；显式 `{}` 才视为清空。已用 `{"mcp": {}}` 复现验证：`cdp`/`playwright` 均保留
- P2 采纳：原错误文案写「已跳过」但 `error()` 实际抛错。现 MCP 同步前置到 CLAUDE.md 复制之前，`~/.claude.json` 损坏时 fail-fast；文案改为「MCP 同步中止」。已用临时 `CLAUDE_CONFIG_DIR` + 非法 JSON 验证：退出码 1、CLAUDE.md 未被覆盖
- P3 采纳：Windows 下 `renameSync` 对 `EPERM/EBUSY/EACCES` 增加 5 次递增退避重试，失败清理临时文件并报明确错误（锁竞争的极端场景未实测）
- P4 部分采纳：`playwright` 补 `npx -y`（首次安装确认的隐患成立）；「`playwright/mcp@latest` 缺 `@`」不成立，实际配置是 scoped 包 `@playwright/mcp@latest`
- P5 采纳：实际状态文件是 `.claude-lab-mcp.json`（不是 `state/mcp.json`）；已连同 Claude Code 自身的 `state/`、`tem_imgs/` 加入 `gitinit/.gitignore.template`，并重新 `gitinit` 验证被忽略
- P6 采纳：托管清单路径改为跟随 `CLAUDE_CONFIG_DIR`（默认仍是 `~/.claude/.claude-lab-mcp.json`），与 `~/.claude.json` 同居；已用临时配置目录验证
- P7 不适用：本仓库没有「300m 防御性退化」相关逻辑，无法对应
- 说明：评审中的 `lib/help/doctor/*`、`resolveClaudeArgvServers()`、`copy registry` 等路径/函数在本仓库不存在，应为其他实现的评审；以上按本仓库实际代码逐条核对

## 2026-11-30（MCP 服务改名与浏览器隔离）

- 现象：`chrome-devtools-mcp` 使用 `--autoConnect` 时会附着本机已运行的 Chrome；若本地已有同包 cdp 服务，两个实例会挂到同一个浏览器上相互干扰
- 采纳：服务名改为 `cdp`（与既有 `mcp__cdp__*` 权限对齐），启动参数改为专属 `userDataDir` + `--chromeArg=--remote-debugging-port=9222`：独立启动自己的 Chrome，不再 autoConnect 日常浏览器；保留 `npx -y` 防止首次安装确认阻塞 stdio
- 采纳：新增托管清单 `~/.claude/.claude-lab-mcp.json`，`mcp.json` 改名/移除服务时自动清理 user scope 旧条目（避免旧 `chrome-devtools` 残留继续 autoConnect）；`status` 对残留托管项告警
- 注意：`cdp` 会开放 `127.0.0.1:9222`；若另一个 cdp 工具也连 9222，仍会共享同一浏览器，需改用不同端口
- 追加：`claude mcp get` 报连接超时的根因是 npx 冷启动（握手约 25s、首次调用约 39s）超过默认 30s，并非配置错误；`_base.json` 的 `env` 增加 `MCP_TIMEOUT: 90000` 后 `cdp` / `playwright` 均连接正常。直接以 MCP 协议调用 `list_pages` 也可用于区分「配置问题」与「启动超时」

## 2026-11-30（mcpServers 无效）

- 现象：`profiles/_base.json` 里配置了 `chrome-devtools` / `playwright`，`claude-lab deploy settings` 后 MCP 并没有安装；`claude mcp list` 显示无任何服务
- 根因：这些定义被合并写入 `~/.claude/settings.json`，但 Claude Code 不读取该文件的 `mcpServers`（官方 settings schema 无此键，MCP 加载器也不读取）；user scope 的 MCP 存储位置是 `~/.claude.json` 顶层 `mcpServers`
- 采纳：新增 `settings/mcp.json` 作为独立声明源（`_base.json` 中的 `mcpServers` 移除，避免被 profile 合并写进 settings.json）；`deploy settings` / `switch` 增加 `syncMcpServers()`，从 `mcp.json` 同步到 `~/.claude.json`；`switch` 兜底剥离 settings.json 中的死键；`status` 增加同步核对与旧键告警
- 注意：`~/.claude.json` 同时承载 Claude Code 运行状态，同步只改 `mcpServers` 并原子替换；写入后需重启会话才加载 MCP

## 2026-11-10（VSCode 原生 UI 与快捷键）

- 现象：`claudeCode.useTerminal: true` 时 Claude Code 走终端 UI，`claude-vscode.*` 命令的快捷键不生效；切到原生 UI（`false`）后 `ctrl+alt+n` 等绑定才可用
- 采纳：`vscode/settings.json` 改为 `useTerminal: false`；新增 `vscode/keybindings.json` 记录自定义快捷键（复制相对路径、打开 Claude 面板、关闭编辑器组等）
- 采纳：新增 `claude-lab vscode` 命令替代手工复制，按平台解析 `{VSCodeSettings}` / `{VSCodeKeybindings}` 对应目录；`--check` 用于只读核对。不并入 `deploy --all`，避免一键部署误覆盖编辑器本地配置

## 2026-11-07（PowerShell 权限）

- 现象：`permissions.allow` 仅放行裸 `Bash`，Git Bash 执行不再弹窗，但 Windows 下切到 PowerShell 工具仍逐条确认
- 采纳：allow 增加裸 `PowerShell`，与 `Bash` 同为整工具放行
- 注意：deny 列表仍只有 `Bash(...)` 规则，`Remove-Item -Recurse -Force` 等 PowerShell 破坏性命令不会被现有 deny 命中；若需要对称防护，应补充对应 `PowerShell(...)` deny

## 2026-11-03（additionalDirectories 可移植）

- 现象：为让 `/gitflow:init` 直接写入 `~/.claude/gitflow.json`，在 `_base.json` 加入 `permissions.additionalDirectories: ["C:\\Users\\win10\\.claude"]`；该路径硬编码用户名，且与当前机器实际用户 `jiangshun` 不符，换账号/换机器即失效
- 采纳：profile 中改写 `"{HOME}/.claude"`，`claude-lab switch` 在写入前展开为 `os.homedir()`；同时兼容以 `~` 开头的路径
- 决策：不依赖 Claude Code 对 `additionalDirectories` 的 `~` 展开（schema 未文档化该字段的 `~` 支持），由仓库侧展开成绝对路径，跨版本行为确定
- 注意：放行整个 `~/.claude` 后，配合现有裸 `Write`/`Edit`，`settings.json`、`.credentials.json` 等也会进入自动写入范围；按“直接放开权限”的意愿保留，后续如需收窄可加 deny/ask 规则

## 2026-11-03

- 全局 `~/.claude/CLAUDE.md` 此前游离于版本管理之外，误删/换机即丢失，且内容与仓库模块演进脱节 → 收编到 `settings/CLAUDE.md`，由 `deploy settings` 部署；`status` 报告漂移
- 确认 `CLAUDE.md` 不与 `switch` 绑定：切模型与全局指令更新节奏无关，deploy 负责纯静态文件，switch 继续只管 `settings.json`

## 2026-09-18

- `~/.claude/projects/` 会话记录膨胀至约 2GB，且多为长期无用的历史对话 → `cleanupPeriodDays` 由 60 降至 30
- 记忆系统价值低：每会话自动总结耗时，沉淀的多为代码中可见的 bug/需求变更，无法迭代更新 → 关闭 `autoMemoryEnabled`，知识固化统一走 CLAUDE.md
