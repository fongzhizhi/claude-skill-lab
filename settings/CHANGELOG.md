# CHANGELOG —— 配置变更历史

<!-- 记录 settings/ 下的每次配置变更。 -->

## 2026-12-08

- `settings/CLAUDE.md` 新增「上下文管理：大文件与长任务」跨项目协作约定：
  - 大文件按「先 Grep/Glob 定位 → Read 局部读取 → 派 subagent 通读并回传结论」递进，避免整读、避免把命令全量输出带进主上下文
  - 长任务先拆阶段、阶段结论落盘作为检查点；独立长任务派发全新 subagent，主 agent 只负责规划、拆分、派发、验收与最终决策
  - 明确 subagent brief 需自包含（目标/路径/边界/约束/输出格式）、不回传大段原文、主 agent 抽样核验并负责向用户转述
  - 不适用下放的场景（强交互、视觉验证、短任务）留在主会话；无关任务及时 `/clear`；压缩无效时先写交接文档再新开会话
- 同步更新 `settings/README.md` 对 `CLAUDE.md` 的定位描述（跨项目协作约定 + 环境知识）

## 2026-11-30

- 修复 MCP 配置从未生效的问题：根因是 Claude Code 不读取 `~/.claude/settings.json` 的 `mcpServers`（settings schema 无此键，MCP 加载器也不读取），user scope 的 MCP 服务实际存储在 `~/.claude.json` 顶层 `mcpServers`
- 新增 `settings/mcp.json` 作为 MCP 声明的唯一来源（结构同项目级 `.mcp.json` 的 `mcpServers`，支持 `{HOME}` 占位符）；`profiles/_base.json` 中的 `mcpServers` 已移除，避免被 profile 合并写进 `settings.json`
- MCP 浏览器服务命名为 **cdp**（与既有 `mcp__cdp__*` 权限对齐）：`npx -y chrome-devtools-mcp@latest --userDataDir={HOME}/.cache/chrome-cdp-bridge/profile --chromeArg=--remote-debugging-port=9222`。用专属 profile 启动独立 Chrome 并开放 `127.0.0.1:9222`，避免与日常 Chrome / 其他 `--autoConnect` 实例争抢同一浏览器；`-y` 防止 npx 首次安装确认阻塞 stdio
- `lab/index.js` 新增 `syncMcpServers()`：读取 `mcp.json` 并合并写入 `~/.claude.json` 的 user scope；采用「读原文件 → 只改 `mcpServers` → 原子替换」，保留该状态文件的其他所有键；只新增/更新声明项，不删除手动添加的服务
- 新增托管清单 `.claude-lab-mcp.json`（跟随 `CLAUDE_CONFIG_DIR`，默认 `~/.claude/`）：记录 lab 写入过的服务名；`mcp.json` 中改名/移除服务时，自动清理 user scope 中的旧条目（本次已将旧的 `chrome-devtools` 清理为 `cdp`），清单之外的服务不动
- 健壮性加固：`mcp.json` 不存在或 `mcpServers` 缺失/类型错误时**跳过**同步（不再当成空声明清空托管服务）；只有显式 `mcpServers: {}` 才视为清空。MCP 同步提前到 CLAUDE.md 复制之前，`~/.claude.json` 损坏时 fail-fast、不留半成品；错误文案由「已跳过」改为「同步中止」
- Windows 下 `~/.claude.json` 被占用时 `rename` 的 `EPERM/EBUSY/EACCES` 增加有限重试（5 次、递增退避），失败时清理临时文件并报明确错误
- `playwright` 补充 `npx -y`，与 `cdp` 对齐，避免首次安装确认阻塞 stdio；托管清单与 Claude Code `state/` 已加入 `gitinit/.gitignore.template` 忽略项
- `claude-lab deploy settings` 与 `claude-lab switch <profile>` 都会触发 MCP 同步；`deploy --all` 因此一并生效
- `switch` 在写入 `settings.json` 前兜底剥离 profile 中误写的 `mcpServers`；`--ephemeral` 输出同样不包含该键
- `claude-lab status` 新增 MCP 同步状态核对、改名/移除残留告警，并对 `settings.json` 中残留的无效 `mcpServers` 键告警
- `permissions.allow` 保留既有 `mcp__cdp__*`、新增 `mcp__playwright__*`：MCP 服务真正生效后，浏览器工具调用不再逐条弹权限确认
- `_base.json` 的 `env` 新增 `MCP_TIMEOUT: 90000`：npx 冷启动握手约 25s、首次调用约 39s，超过 Claude Code 默认 30s 启动超时，会误报 MCP 连接失败；放宽后 `cdp` / `playwright` 均可正常连接
- 校验方式：`claude mcp get <name>` / `claude mcp list`；也可直接以 MCP 协议调用 `list_pages` 验证浏览器启动。MCP 配置在下次启动会话时加载

## 2026-11-10

- `vscode/settings.json` 的 `claudeCode.useTerminal` 由 `true` 改为 `false`：切换到 Claude Code 原生 UI 模式，`claude-vscode.*` 命令的快捷键（如 `ctrl+alt+n` 打开编辑器面板）才会生效
- 新增 `vscode/keybindings.json`，作为 VSCode 自定义快捷键的仓库记录源：
  - `ctrl+shift+c`（编辑器/非编辑器上下文）复制相对路径，并解绑默认的 `ctrl+k ctrl+shift+c`
  - `ctrl+alt+n` 在原生 UI 下打开 Claude Code 编辑器面板，同时解绑默认的 `ctrl+shift+escape`
  - `ctrl+k r` 关闭右侧编辑器组、`ctrl+k o` 关闭其他编辑器
  - 保留既有的终端 `shift+enter` 发送 ESC+CR
- 顶层 `manifest.json` 与 `project-docs/design.md` 补充 `vscode/keybindings.json` 的 `{VSCodeKeybindings}` 目标映射
- 新增 `claude-lab vscode` 命令：把 `settings/vscode/*` 同步到本地 VSCode User 目录（按平台解析：Windows `%APPDATA%/Code/User`、macOS `~/Library/Application Support/Code/User`、Linux `~/.config/Code/User`），`--check` 仅检查差异并以退出码 1 表示不一致；`package.json` 同步新增 `npm run vscode` 薄封装
- 设计取舍：VSCode 配置不并入 `deploy settings` / `deploy --all`，避免一键部署时误覆盖编辑器本地设置；`vscode/` 为纯静态覆盖，不做 JSONC 合并

## 2026-11-07

- `profiles/_base.json` 的 `permissions.allow` 新增裸 `PowerShell`：Windows 下 Claude Code 使用 PowerShell 工具执行命令时不再逐条弹权限确认，与裸 `Bash` 的整工具放行对齐
- 本地 `~/.claude/settings.json` 由 `claude-lab switch deepseek` 重新生成同步（`ANTHROPIC_AUTH_TOKEN` 按占位符保护机制沿用原值）
- 说明：`permissions.deny` 仍为 Bash 专用规则，PowerShell 侧暂无对应危险命令拦截；如需对称防护，可后续补充 `PowerShell(...)` deny 规则

## 2026-11-06

- `profiles/_base.json` 新增 `hooks.UserPromptSubmit`：以 exec 形式（`command: "node"` + `args`）注册 `session-keeper` 的每轮标题检查 hook，`args` 使用 `{HOME}` 占位
- `claude-lab switch` 的 `{HOME}` 展开从仅 `permissions.additionalDirectories` 扩展到 `hooks`（递归展开对象/数组中的字符串），保证 hook 脚本路径跨用户、跨机器可移植，且切换 profile 不会丢失 hook 注册
- 理由：`switch` 是整体覆盖写入 `~/.claude/settings.json`，hook 若只写本地会在下次切 profile 时被冲掉；与 mcpServers 同理，hooks 统一放基座

## 2026-11-03

- `profiles/_base.json` 的 `permissions.additionalDirectories` 由硬编码 `C:\Users\win10\.claude` 改为 `{HOME}/.claude`：原路径与当前用户 `jiangshun` 不符，换用户名/换机器即失效
- `claude-lab switch` 新增 `{HOME}` 与开头 `~` 的展开（仅作用于 `permissions.additionalDirectories`），写入 `~/.claude/settings.json` 前解析为当前用户主目录
- `settings/CLAUDE.md` 收编 `~/.claude/CLAUDE.md`：全局个人指令首次入仓，成为唯一事实来源；按规划拆分，嘉立创EDA 环境知识留在全局版，仓库自身章节（三层规范体系、模块体系、Git 策略、settings.json 要点）去重后并入项目级 `CLAUDE.md`
- CLI 新增 settings 部署通道：`claude-lab deploy settings` 静态复制 `settings/CLAUDE.md` → `~/.claude/CLAUDE.md`；`deploy --all` 一并执行；`status` 做字节一致性检查；`list` 展示配置模块；`remove settings` 明确拒绝
- `settings.json` 永久排除于 deploy（归 `switch` 管，模板含占位符）；`profiles/*` 与 `vscode/` 暂不激活

## 2026-09-18

- `profiles/_base.json` 会话保留周期 `cleanupPeriodDays` 60 → 30：`~/.claude/projects/` 会话记录累积约 2GB，缩短保留窗口控制磁盘增长（Claude Code 启动时按阈值自动清理旧 transcript，旧文件在下次启动一次性收口）
- `profiles/_base.json` 新增 `autoMemoryEnabled: false`：关闭自动记忆管线（不再每会话自动总结/写入，也不再自动召回）；值得固化的知识统一落到 CLAUDE.md，bug/需求变更信息以代码为准，避免记忆系统冗余且不可迭代
- 本地 `~/.claude/settings.json` 由 `claude-lab switch deepseek` 重新生成同步

## 2026-09-01

- `profiles/_base.json` mcpServers 新增 **playwright**（`npx @playwright/mcp@latest`），与 chrome-devtools 并存：live-debugger v0.2.0 起自动复现以 playwright 为首选（无障碍快照 + ref 确定性交互），chrome-devtools 保留用于网络/性能分析等场景
- 理由：`lab switch` 为整体覆盖写入，不会合并本地 mcpServers——手动往 `~/.claude/settings.json` 加的 MCP 会在下次切 profile 时丢失，故 MCP 统一放基座。本地 `~/.claude/settings.json` 已同步追加（保守编辑，仅动 mcpServers 键）
