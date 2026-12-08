# settings —— 配置类模块

> 个人环境配置的维护源：全局个人指令 `CLAUDE.md`、多模型配置 profiles、MCP 服务声明与 VSCode 用户配置。

本模块管理多类配置，但**通道分离**：`CLAUDE.md` 是纯静态指令文档，由 `claude-lab deploy settings` 直接复制；`settings.json` 含模型路由与 token，由 `claude-lab switch <profile>` 合并 profiles 生成；MCP 服务由 `deploy settings` / `switch` 同步到 `~/.claude.json` 的 user scope；`vscode/` 下的编辑器配置由 `claude-lab vscode` 同步到本地 VSCode 用户目录。各类配置更新节奏与部署机制不同，互不干扰。

## 功能 / 内容

| 文件 | 作用 | 部署通道 |
| --- | --- | --- |
| `CLAUDE.md` | 全局个人指令（跨项目协作约定：大文件/长任务上下文管理；环境知识：嘉立创EDA 多仓库架构、消息总线阅读规则等） | `claude-lab deploy settings` → `~/.claude/CLAUDE.md` |
| `profiles/_base.json` | 多模型公共配置基座 | `claude-lab switch` 的输入，不直接部署 |
| `profiles/<profile>.json` | 各模型差异配置 | 同上 |
| `mcp.json` | MCP 服务声明（结构同 `.mcp.json` 的 `mcpServers`） | `deploy settings` / `switch` 同步到 `~/.claude.json` 顶层（user scope） |
| `settings.template.json` | 配置模板（占位符入仓） | 手动拷贝生成仓库内 `settings.json` |
| `vscode/settings.json` | VSCode 用户配置（含 `claudeCode.useTerminal: false`，启用原生 UI 与 `claude-vscode.*` 快捷键） | `claude-lab vscode` → 本地 VSCode User 目录 |
| `vscode/keybindings.json` | VSCode 自定义快捷键（Claude Code 面板、复制相对路径、关闭编辑器组等） | 同上 |

## 设计原则

1. **模板与实际分离**：`settings.template.json` 入仓（含占位符），`settings.json` 不入仓（`.gitignore`，含真实 API Key，手动从模板拷贝生成）。
2. **按通道分离**：`CLAUDE.md` 由 `deploy` 纯静态复制；`settings.json` 由 `switch` 深度合并 profiles 后写入；`vscode/*` 由独立的 `claude-lab vscode` 同步。`deploy` 永久跳过 `settings.json`，避免模板占位符覆盖真实 token；`deploy --all` 也不会触碰 VSCode 配置，避免误覆盖编辑器本地设置。
3. **多模型配置用"基座 + 差异"**：`profiles/_base.json` 存公共配置，各模型文件只放差异字段。
4. **MCP 走独立文件与独立存储**：Claude Code 不读取 `settings.json` 里的 `mcpServers`，MCP 声明单独放在 `mcp.json`，由 `deploy settings` / `switch` 同步到 `~/.claude.json` 顶层 `mcpServers`（user scope）。`switch` 会兜底剥离 profile 中误写的 `mcpServers`，避免死键写进 `settings.json`。
5. **全局与项目级分工**：`settings/CLAUDE.md` 只保留跨项目生效的协作约定与环境知识；仓库自身的模块体系、规范体系等说明在项目级 `CLAUDE.md`，避免双头维护。
6. **不提供卸载**：`~/.claude/CLAUDE.md` 与 `settings.json` 是个人环境本体，`claude-lab remove settings` 会被拒绝（与 gitinit 同理）。

## 前置依赖

无。

## 部署

```bash
claude-lab deploy settings   # 更新全局 CLAUDE.md，并同步 MCP 服务
claude-lab deploy --all      # 一键部署所有模块时一并包含
```

部署后，`claude-lab status` 会报告 `settings/CLAUDE.md` 与 `~/.claude/CLAUDE.md` 是否逐字节一致、MCP 服务是否已同步；本地被手动修改过会显示漂移告警。

### MCP 服务同步

`mcp.json` 的 `mcpServers`（如 `cdp`、`playwright`）会在 `deploy settings` / `switch` 时合并写入 `~/.claude.json` 顶层 `mcpServers`（Claude Code 的 user scope）：

- MCP 只在 `mcp.json` 声明，不参与 profile 差异（profile 中的 `mcpServers` 会被忽略并剥离）；该文件不会被 Claude Code 自动加载，也可作为 `claude --mcp-config <path>` 的输入
- 只新增/更新仓库声明的服务，不删除你手动添加的其他 user scope 服务
- 服务改名/移除后，`syncMcpServers()` 依据托管清单 `.claude-lab-mcp.json`（跟随 `CLAUDE_CONFIG_DIR`，默认 `~/.claude/`）自动清理 user scope 中的旧条目；清单之外的服务不动
- 声明源无效（文件不存在 / 缺 `mcpServers` / 类型错误）时**跳过**同步，不会误删已托管服务；只有显式 `"mcpServers": {}` 才视为清空
- MCP 同步先于 `CLAUDE.md` 复制执行；`~/.claude.json` 无法解析时 fail-fast，命令以「MCP 同步中止」退出，不会留下半成品
- Windows 下 `~/.claude.json` 被运行中的 Claude Code 占用时，`rename` 会做有限重试（`EPERM/EBUSY/EACCES`）
- `cdp` 使用专属 `userDataDir` 启动独立 Chrome 并开放 `127.0.0.1:9222`，不会附着日常 Chrome；若同机其他工具也使用 9222，需改用其他端口（`--chromeArg=--remote-debugging-port=<port>`）
- `~/.claude.json` 同时承载 Claude Code 运行状态，写入采用「读原文件 → 只改 `mcpServers` → 原子替换」，其余键原样保留
- 设置 `CLAUDE_CONFIG_DIR` 时目标文件为其目录下的 `.claude.json`
- 写入后需重启 Claude Code 会话，MCP 服务才会加载；可用 `claude mcp list` / `claude mcp get <name>` 校验
- `_base.json` 的 `env.MCP_TIMEOUT` 设为 90000：npx 冷启动（解析/下载 + 握手）可能超过默认 30s，放宽后避免 MCP 被误判为连接失败

> 注意：`settings.json` 的 `mcpServers` 是无效键，Claude Code 不会加载。旧配置里残留的该键会在下次 `claude-lab switch <profile>` 时自动移除。

### VSCode 配置同步

```bash
claude-lab vscode           # 将 settings/vscode/ 同步到本地 VSCode User 目录
claude-lab vscode --check   # 仅检查差异，不一致时退出码为 1
```

目标目录按平台解析：Windows `%APPDATA%/Code/User`、macOS `~/Library/Application Support/Code/User`、Linux `~/.config/Code/User`。文件按原样覆盖、不做合并；仅当内容不同（忽略 CRLF/LF）时写入，已一致的文件保持不变。

## 使用

```bash
claude-lab switch                        # 列出可用 profiles
claude-lab switch deepseek               # 合并 _base + deepseek.json，写入 ~/.claude/settings.json，并同步 MCP
claude-lab switch deepseek --ephemeral   # 仅输出合并结果，不写盘（也不同步 MCP）
```

`ANTHROPIC_AUTH_TOKEN` 保护：profile/base 中为占位符（如 `API_KEY`、`YOUR_API_KEY_HERE`）时，`switch` 会移除该键并继承本地已有的真实值。

`permissions.additionalDirectories` 与 `hooks` 支持 `{HOME}` 占位符（`additionalDirectories` 还支持以 `~` 开头的路径）：`claude-lab switch` 写入 `~/.claude/settings.json` 前会展开为当前用户主目录。profile 里写 `"{HOME}/.claude"` 即可放行 `~/.claude`，hook 的 `args` 也可写 `"{HOME}/.claude/hooks/xxx.js"`，换用户名或换机器后重新 `switch` 会生成正确路径，不会因硬编码失效。

## 目录结构

```
settings/
├── README.md                 ← 本文档
├── CHANGELOG.md              配置变更历史
├── feedback.md               使用反馈
├── CLAUDE.md                 全局个人指令（deploy settings → ~/.claude/CLAUDE.md）
├── settings.template.json    配置模板（占位符入仓）
├── settings.json             实际配置（含真实 Key，不入仓，手动维护）
├── mcp.json                  MCP 服务声明（deploy settings / switch → ~/.claude.json）
├── profiles/
│   ├── _base.json            公共配置基座
│   ├── deepseek.json
│   ├── zhipu.json
│   └── company.json
└── vscode/
    ├── settings.json         VSCode 用户配置（claude-lab vscode 同步）
    └── keybindings.json      VSCode 自定义快捷键（claude-lab vscode 同步）
```
