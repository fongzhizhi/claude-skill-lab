#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execSync } = require("child_process");

// ============================================
// 配置
// ============================================

const ROOT = path.resolve(__dirname, "..");
const HOME = os.homedir();

// 类型目录（单模块）——单模块的 dist/ 是 ~/.claude/ 的**全量镜像**：
// dist/ 下所有文件按相对路径原样复制到 ~/.claude/（如 dist/commands/foo.md →
// ~/.claude/commands/foo.md），与聚合套件共用同一认知模型，lab 无需按类型特殊处理
const TYPES = ["skills", "agents", "commands", "rules", "hooks", "workflows", "docs"];

// 配置模块（settings/）：不走单模块 dist/ 镜像，deploy 时按白名单静态复制。
// 与顶层 manifest.json 的 settings.files 保持一致：v1 仅激活 CLAUDE.md；
// settings.json 归 switch 管（含真实 token），deploy 永久跳过。
const SETTINGS_MODULE = "settings";
const SETTINGS_DEPLOY_FILES = ["CLAUDE.md"];

// VSCode 用户配置同步：settings/vscode/ 下的文件 → 本地 VSCode User 目录。
// 对应顶层 manifest.json 的 {VSCodeSettings} / {VSCodeKeybindings}，
// 由 `claude-lab vscode` 独立执行（不并入 deploy --all，避免误覆盖本地编辑器配置）
const VSCODE_FILES = ["settings.json", "keybindings.json"];

// ~/.claude/ 根：单模块 dist/ 即其全量镜像（隐式），套件经 manifest.json 声明映射子集
const CLAUDE_ROOT = path.join(HOME, ".claude");

// ============================================
// 工具函数
// ============================================

function log(msg, indent = 0) {
  console.log("  ".repeat(indent) + msg);
}

function error(msg) {
  // 抛异常而非直接退出：一键部署时可按模块捕获继续，
  // 顶层 main() 统一捕获后打印并退出
  throw new Error(msg);
}

function success(msg) {
  console.log("✅ " + msg);
}

function info(msg) {
  console.log("ℹ️  " + msg);
}

// 简单模式匹配：* 匹配所有，*.* 匹配带点文件，*.ext 匹配扩展名，其余精确匹配
function matchPattern(file, pattern) {
  if (pattern === "*") return true;
  if (pattern === "*.*") return file.includes(".");
  if (pattern.startsWith("*.")) return file.endsWith(pattern.substring(1));
  return file === pattern;
}

// 自然排序：数字段按数值比较（name-2 < name-10），其余按字典序
function naturalCompare(a, b) {
  const partsA = a.match(/\d+|\D+/g) || [a];
  const partsB = b.match(/\d+|\D+/g) || [b];
  const len = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const x = partsA[i];
    const y = partsB[i];
    const isNumX = /^\d+$/.test(x);
    const isNumY = /^\d+$/.test(y);
    if (isNumX && isNumY) {
      const diff = parseInt(x, 10) - parseInt(y, 10);
      if (diff !== 0) return diff;
    } else {
      const cmp = x < y ? -1 : x > y ? 1 : 0;
      if (cmp !== 0) return cmp;
    }
  }
  return partsA.length - partsB.length;
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return false;
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
  return true;
}

// VSCode User 目录：按平台解析，Windows 优先 APPDATA，缺失时回退用户目录
function getVSCodeUserDir() {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(HOME, "AppData", "Roaming");
    return path.join(appData, "Code", "User");
  }
  if (process.platform === "darwin") {
    return path.join(HOME, "Library", "Application Support", "Code", "User");
  }
  return path.join(HOME, ".config", "Code", "User");
}

// 文本文件比较：忽略 CRLF/LF 差异，避免仅行尾不同就重写本地配置
function textEquals(a, b) {
  const normalize = (file) =>
    fs.readFileSync(file, "utf-8").replace(/\r\n/g, "\n");
  return normalize(a) === normalize(b);
}

// 镜像核对：srcDir 下所有文件按相对路径在 destRoot 下逐一检查，
// 返回已部署数与缺失的相对路径列表（用于 claude-lab status）
function checkDistMirror(srcDir, destRoot) {
  let deployed = 0;
  const missing = [];
  const walk = (src, dest) => {
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);
      if (entry.isDirectory()) {
        walk(srcPath, destPath);
      } else if (fs.existsSync(destPath)) {
        deployed++;
      } else {
        missing.push(path.relative(destRoot, destPath));
      }
    }
  };
  walk(srcDir, destRoot);
  return { deployed, missing };
}

// 镜像删除：删除 destRoot 下与 srcDir 相对路径对应的文件（用于 claude-lab remove）
function removeDistMirror(srcDir, destRoot) {
  const walk = (src, dest) => {
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);
      if (entry.isDirectory()) {
        walk(srcPath, destPath);
      } else if (fs.existsSync(destPath)) {
        fs.unlinkSync(destPath);
        log(`  🗑️  删除: ${destPath}`);
      }
    }
  };
  walk(srcDir, destRoot);
}

function findModules() {
  const result = { types: {}, suites: {}, settings: null };

  // 配置模块：settings/ 不在 TYPES 体系内，单独扫描供 deploy/status/list 使用
  const settingsDir = path.join(ROOT, SETTINGS_MODULE);
  if (fs.existsSync(settingsDir)) {
    result.settings = settingsDir;
  }

  // 扫描单模块类型目录
  for (const type of TYPES) {
    const typeDir = path.join(ROOT, type);
    if (!fs.existsSync(typeDir)) continue;
    const dirs = fs
      .readdirSync(typeDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    for (const name of dirs) {
      const distPath = path.join(typeDir, name, "dist");
      const hasDist =
        fs.existsSync(distPath) && fs.readdirSync(distPath).length > 0;
      if (hasDist) {
        result.types[name] = result.types[name] || [];
        result.types[name].push(type);
      }
    }
  }

  // 扫描聚合套件
  const suitesDir = path.join(ROOT, "suites");
  if (fs.existsSync(suitesDir)) {
    const dirs = fs
      .readdirSync(suitesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    for (const name of dirs) {
      const manifestPath = path.join(suitesDir, name, "manifest.json");
      const distPath = path.join(suitesDir, name, "dist");
      if (fs.existsSync(manifestPath) && fs.existsSync(distPath)) {
        result.suites[name] = path.join(suitesDir, name);
      }
    }
  }

  return result;
}

function resolveModule(name) {
  const modules = findModules();
  const matches = [];

  // 检查是否显式指定了 suites/
  if (name.startsWith("suites/")) {
    const suiteName = name.replace(/^suites\//, "");
    if (modules.suites[suiteName]) {
      return {
        type: "suite",
        name: suiteName,
        path: modules.suites[suiteName],
      };
    }
    error(`套件 "${suiteName}" 不存在`);
  }

  // 检查是否显式指定了类型前缀
  for (const type of TYPES) {
    if (name.startsWith(type + "/")) {
      const modName = name.replace(new RegExp("^" + type + "/"), "");
      if (modules.types[modName] && modules.types[modName].includes(type)) {
        return {
          type: type,
          name: modName,
          path: path.join(ROOT, type, modName),
        };
      }
      error(`模块 "${modName}" 在 "${type}" 中不存在`);
    }
  }

  // 配置模块特例：settings 是保留名，deploy 时按白名单静态复制
  if (name === SETTINGS_MODULE) {
    if (!modules.settings) {
      error(`缺少 ${SETTINGS_MODULE}/ 目录`);
    }
    return {
      type: "settings",
      name: SETTINGS_MODULE,
      path: modules.settings,
    };
  }

  // 自动推断
  const typeMatches = modules.types[name] || [];
  const suiteMatch = modules.suites[name];

  if (typeMatches.length === 1 && !suiteMatch) {
    const type = typeMatches[0];
    return { type: type, name: name, path: path.join(ROOT, type, name) };
  }

  if (suiteMatch && typeMatches.length === 0) {
    return { type: "suite", name: name, path: suiteMatch };
  }

  if (suiteMatch && typeMatches.length > 0) {
    log(`⚠️  模块 "${name}" 存在多个匹配：`);
    for (const t of typeMatches) {
      log(`  - ${t}/${name}`);
    }
    log(`  - suites/${name}`);
    log(
      "请使用完整路径限定：claude-lab deploy <type>/<name> 或 claude-lab deploy suites/<name>",
    );
    process.exit(1);
  }

  if (typeMatches.length > 1) {
    log(`⚠️  模块 "${name}" 存在多个匹配：`);
    for (const t of typeMatches) {
      log(`  - ${t}/${name}`);
    }
    log("请使用 claude-lab deploy <type>/<name> 显式指定");
    process.exit(1);
  }

  error(`模块 "${name}" 不存在`);
}

// 读取模块目录下的 meta.json（声明前置依赖等元信息），无效或不存在时返回 null
function readMeta(modulePath) {
  const metaPath = path.join(modulePath, "meta.json");
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, "utf-8"));
  } catch (e) {
    return null;
  }
}

// 逐个执行 meta.json 中声明的依赖检查命令，返回是否全部满足；
// required === false 的依赖只提示不拦截；
// 必需依赖缺失且声明了 autoInstall 时自动执行安装命令（cwd 为仓库根，输出透传），
// 成功后复验 check，复验仍失败或安装失败才拦截部署
function checkDependencies(modulePath) {
  const meta = readMeta(modulePath);
  if (!meta) {
    log("⚠️  meta.json 格式无效，跳过依赖检查");
    return true;
  }

  const deps = meta.dependencies || [];
  let allOk = true;

  const isInstalled = (dep) => {
    try {
      execSync(dep.check, { stdio: "pipe", shell: true });
      return true;
    } catch (e) {
      return false;
    }
  };

  for (const dep of deps) {
    if (!dep.check) continue;
    if(isInstalled(dep)) {
      log(`  ✅ ${dep.name} 已安装`);
      continue;
    }

    log(`  ❌ ${dep.name} 未安装`);
    if(dep.required === false) {
      log(`  ⚠️  （可选依赖，仅提示）`);
      continue
    }

    if(dep.autoInstall) {
      log(`  📦 自动安装: ${dep.autoInstall}（在仓库根执行）`);
      try {
        execSync(dep.autoInstall, { stdio: "inherit", shell: true, cwd: ROOT });
      } catch (e) {
        error(`依赖 "${dep.name}" 自动安装失败，请手动执行: ${dep.autoInstall}`);
      }
      if(isInstalled(dep)) {
        log(`  ✅ ${dep.name} 安装成功`);
      } else {
        error(`依赖 "${dep.name}" 安装后复验失败（check: ${dep.check}），请手动排查`);
      }
      continue;
    }

    allOk = false;
    log(`  📦 安装命令: ${dep.install || "请手动安装"}`);
  }

  return allOk;
}

function deploySingleModule(type, name, modulePath) {
  const distPath = path.join(modulePath, "dist");
  if (!fs.existsSync(distPath)) {
    error(`模块 "${name}" 没有 dist/ 目录`);
  }

  // dist/ 即 ~/.claude/ 的全量镜像：dist/ 下所有文件按相对路径原样复制
  log(`部署: ${type}/${name} → ${CLAUDE_ROOT}`);
  if (copyDir(distPath, CLAUDE_ROOT)) {
    success(`部署完成: ${name}`);
  } else {
    error(`部署失败: ${name}`);
  }
}

function deploySuite(name, suitePath) {
  const manifestPath = path.join(suitePath, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    error(`套件 "${name}" 缺少 manifest.json`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  const distBase = path.join(suitePath, "dist");

  if (!fs.existsSync(distBase)) {
    error(`套件 "${name}" 没有 dist/ 目录`);
  }

  log(`部署套件: ${name}`);

  for (const mapping of manifest.mappings || []) {
    const sourceGlob = mapping.source;
    // 简化：只支持精确路径或 *.ext 模式，完整 glob 留待后续
    const sourceDir = path.dirname(sourceGlob);
    const sourcePattern = path.basename(sourceGlob);
    const fullSourceDir = path.join(distBase, sourceDir);

    if (!fs.existsSync(fullSourceDir)) {
      log(`⚠️  跳过不存在的源目录: ${sourceDir}`);
      continue;
    }

    // 解析 target，替换 {HOME}
    let target = mapping.target.replace(/\{HOME\}/g, HOME);

    // 如果是目录（以 / 结尾），创建目录
    if (!target.endsWith(path.sep) && !target.endsWith("/")) {
      // 可能是文件路径，也可能是目录路径（没有末尾斜杠）
      // 检查是否有通配符
      if (sourcePattern.includes("*")) {
        // 通配符模式，目标应为目录
        if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
      } else {
        // 单文件，目标应为文件路径，确保父目录存在
        const parent = path.dirname(target);
        if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
      }
    } else {
      // 以 / 结尾，创建目录
      if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    }

    // 复制文件
    const files = fs.readdirSync(fullSourceDir);
    for (const file of files) {
      if (
        sourcePattern === "*" ||
        sourcePattern === "*.*" ||
        file.endsWith(sourcePattern.replace("*", "")) ||
        sourcePattern === file
      ) {
        // 简单匹配：* 匹配所有，*.ext 匹配扩展名
        let matched = false;
        if (sourcePattern === "*") matched = true;
        else if (sourcePattern === "*.*") matched = file.includes(".");
        else if (sourcePattern.startsWith("*.")) {
          const ext = sourcePattern.substring(1);
          matched = file.endsWith(ext);
        } else {
          matched = file === sourcePattern;
        }

        if (matched) {
          const srcFile = path.join(fullSourceDir, file);
          let destFile;
          if (target.endsWith(path.sep) || target.endsWith("/")) {
            destFile = path.join(target, file);
          } else {
            destFile = target;
          }
          const destDir = path.dirname(destFile);
          if (!fs.existsSync(destDir))
            fs.mkdirSync(destDir, { recursive: true });
          fs.copyFileSync(srcFile, destFile);
          log(`  ${file} → ${destFile}`);
        }
      }
    }
  }

  success(`套件 "${name}" 部署完成`);
}

// 配置模块部署：settings/ 下白名单文件静态复制到 ~/.claude/ 对应位置。
// settings.json 归 switch（含真实 token），profiles/vscode 暂未激活，均不在此列。
function deploySettings() {
  const settingsDir = path.join(ROOT, SETTINGS_MODULE);
  log(`部署: ${SETTINGS_MODULE} → ${CLAUDE_ROOT}`);

  // 先校验仓库文件，再执行任何写操作，避免部分部署
  for (const rel of SETTINGS_DEPLOY_FILES) {
    const srcFile = path.join(settingsDir, rel);
    if (!fs.existsSync(srcFile)) {
      error(`缺少文件: ${SETTINGS_MODULE}/${rel}`);
    }
  }

  // MCP 同步先于文件复制：~/.claude.json 损坏时 fail-fast，
  // 不会出现 CLAUDE.md 已覆盖、命令却以失败退出的半成品状态
  syncMcpServers();

  for (const rel of SETTINGS_DEPLOY_FILES) {
    const srcFile = path.join(settingsDir, rel);
    const destFile = path.join(CLAUDE_ROOT, rel);
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    fs.copyFileSync(srcFile, destFile);
    log(`  ${rel} → ${destFile}`);
  }

  success(`部署完成: ${SETTINGS_MODULE}`);
}

// 一键部署所有模块（单模块 + 套件 + settings），逐个捕获失败，返回汇总
function deployAllModules(force = false) {
  const modules = findModules();
  let ok = 0;
  const fail = [];

  log("🚀 一键部署所有模块:");
  log("");

  // 单模块
  const typeNames = Object.keys(modules.types).sort();
  for (const name of typeNames) {
    for (const type of modules.types[name]) {
      try {
        deploySingleModule(type, name, path.join(ROOT, type, name));
        ok++;
      } catch (e) {
        fail.push(`${type}/${name}: ${e.message}`);
      }
    }
  }

  // 聚合套件
  const suiteNames = Object.keys(modules.suites).sort();
  for (const name of suiteNames) {
    try {
      // 依赖检查：缺失时跳过该套件（--force 可跳过检查）
      const meta = readMeta(modules.suites[name]);
      const deps = meta?.dependencies || [];
      if (deps.length > 0) {
        log(`🔍 检查前置依赖: suites/${name}`);
        if (!force && !checkDependencies(modules.suites[name])) {
          fail.push(`suites/${name}: 缺失前置依赖，已跳过（--force 可强制部署）`);
          continue;
        }
        if (force) {
          log(`  ⚠️  --force 已启用，跳过依赖检查`);
        }
      }
      deploySuite(name, modules.suites[name]);
      ok++;
    } catch (e) {
      fail.push(`suites/${name}: ${e.message}`);
    }
  }

  // 配置模块（settings）：静态部署全局 CLAUDE.md（settings.json 归 switch）
  if (modules.settings) {
    try {
      deploySettings();
      ok++;
    } catch (e) {
      fail.push(`${SETTINGS_MODULE}: ${e.message}`);
    }
  }

  return { ok, fail };
}

// ============================================
// 命令实现
// ============================================

function cmdDeploy(args) {
  // 解析参数：--all 一键部署；--force 跳过依赖检查；--switch <profile> / --switch=<profile> 部署后切换配置
  let all = false;
  let force = false;
  let switchProfile = null;
  const names = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--all") {
      all = true;
    } else if (a === "--force") {
      force = true;
    } else if (a === "--switch") {
      switchProfile = args[++i];
      if (!switchProfile || switchProfile.startsWith("-")) {
        error("--switch 需要一个 profile 名，如: claude-lab deploy --all --switch deepseek");
      }
    } else if (a.startsWith("--switch=")) {
      switchProfile = a.slice("--switch=".length);
    } else if (a.startsWith("-")) {
      error(`未知参数: ${a}`);
    } else {
      names.push(a);
    }
  }

  // 一键部署
  if (all) {
    const { ok, fail } = deployAllModules(force);
    log("");
    if (fail.length > 0) {
      log(`⚠️  成功 ${ok} 个，失败 ${fail.length} 个:`);
      for (const f of fail) log(`  ❌ ${f}`);
      error("一键部署未全部完成，已取消配置切换");
    } else {
      success(`全部 ${ok} 个模块部署完成`);
    }
    if (switchProfile) {
      log("");
      applyProfile(switchProfile);
    }
    return;
  }

  if (names.length === 0) {
    log("用法: claude-lab deploy <name>");
    log("      claude-lab deploy <type>/<name>");
    log("      claude-lab deploy suites/<name>");
    log("      claude-lab deploy --all");
    log("      claude-lab deploy --all --switch <profile>");
    process.exit(1);
  }

  const name = names[0];
  const result = resolveModule(name);

  // 前置依赖检查：meta.json 中声明了 dependencies 时，缺失且未加 --force 则拦截
  const meta = readMeta(result.path);
  const deps = meta?.dependencies || [];
  if (deps.length > 0) {
    if (force) {
      log(`⚠️  --force 已启用，跳过依赖检查`);
    } else {
      log(`🔍 检查前置依赖: ${name}`);
      if (!checkDependencies(result.path)) {
        log("");
        log("⚠️  缺失前置依赖，部署已暂停");
        log("   请安装后重新执行，或使用 --force 跳过检查");
        process.exit(1);
      }
    }
  }

  if (result.type === "suite") {
    deploySuite(result.name, result.path);
  } else if (result.type === "settings") {
    deploySettings();
  } else {
    deploySingleModule(result.type, result.name, result.path);
  }

  if (switchProfile) {
    log("");
    applyProfile(switchProfile);
  }
}

function cmdList() {
  const modules = findModules();

  log("📦 可部署模块:");
  log("");

  // 单模块
  const typeNames = Object.keys(modules.types).sort();
  if (typeNames.length > 0) {
    log("单模块:");
    for (const name of typeNames) {
      const types = modules.types[name].join(", ");
      log(`  ${name} (${types})`, 1);
    }
  }

  // 套件
  const suiteNames = Object.keys(modules.suites).sort();
  if (suiteNames.length > 0) {
    log("");
    log("聚合套件:");
    for (const name of suiteNames) {
      const meta = readMeta(modules.suites[name]);
      const deps = meta?.dependencies || [];
      let depStatus = "";
      if (deps.length > 0) {
        const missing = [];
        for (const dep of deps) {
          if (!dep.check) continue;
          try {
            execSync(dep.check, { stdio: "pipe", shell: true });
          } catch (e) {
            missing.push(dep.name);
          }
        }
        depStatus =
          missing.length === 0 ? "✅" : `⚠️ 缺少 ${missing.join(", ")}`;
      }
      log(`  ${name} (suites)${depStatus ? " " + depStatus : ""}`, 1);
    }
  }

  // 配置模块
  if (modules.settings) {
    log("");
    log("配置模块:");
    log(`  ${SETTINGS_MODULE} (settings) — switch / deploy 专用，不提供 remove`, 1);
  }

  if (
    typeNames.length === 0 &&
    suiteNames.length === 0 &&
    !modules.settings
  ) {
    log("  (无)");
  }
}

function cmdStatus() {
  log("📊 本地部署状态:");
  log("");

  const modules = findModules();

  // 检查单模块：按类型分组（TYPES 顺序，同类相邻），组内按命名自然排序
  const byType = new Map();
  for (const name of Object.keys(modules.types)) {
    for (const type of modules.types[name]) {
      if (!byType.has(type)) byType.set(type, []);
      byType.get(type).push(name);
    }
  }
  for (const type of TYPES) {
    const names = byType.get(type);
    if (!names) continue;
    names.sort(naturalCompare);
    for (const name of names) {
      // 镜像核对：dist/ 相对路径逐一对应 ~/.claude/（全量镜像）
      const distPath = path.join(ROOT, type, name, "dist");
      const { deployed, missing } = checkDistMirror(distPath, CLAUDE_ROOT);

      if (deployed > 0 && missing.length === 0) {
        log(`  ✅ ${type}/${name} - 已部署`);
      } else if (deployed > 0) {
        log(`  ⚠️  ${type}/${name} - 部分部署 (缺失: ${missing.join(", ")})`);
      } else {
        log(`  ❌ ${type}/${name} - 未部署`);
      }
    }
  }

  // 检查套件：按 manifest 逐条核对目标文件（与部署逻辑对称）
  const suiteNames = Object.keys(modules.suites).sort(naturalCompare);
  for (const name of suiteNames) {
    const suitePath = modules.suites[name];
    const manifestPath = path.join(suitePath, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    const distBase = path.join(suitePath, "dist");

    let deployed = 0;
    const missing = [];
    for (const mapping of manifest.mappings || []) {
      const sourceDir = path.dirname(mapping.source);
      const sourcePattern = path.basename(mapping.source);
      const fullSourceDir = path.join(distBase, sourceDir);
      if (!fs.existsSync(fullSourceDir)) continue;

      const target = mapping.target.replace(/\{HOME\}/g, HOME);
      const files = fs.readdirSync(fullSourceDir);
      for (const file of files) {
        if (!matchPattern(file, sourcePattern)) continue;
        const destFile =
          target.endsWith(path.sep) || target.endsWith("/")
            ? path.join(target, file)
            : target;
        if (fs.existsSync(destFile)) {
          deployed++;
        } else {
          missing.push(file);
        }
      }
    }

    if (deployed > 0 && missing.length === 0) {
      log(`  ✅ suites/${name} - 已部署`);
    } else if (deployed > 0) {
      log(`  ⚠️  suites/${name} - 部分部署 (缺失: ${missing.join(", ")})`);
    } else {
      log(`  ❌ suites/${name} - 未部署`);
    }
  }

  // 配置模块：CLAUDE.md 与仓库逐字节比较，防本地漂移；settings.json 归 switch，不参与
  if (modules.settings) {
    log("");
    log("配置模块:");
    for (const rel of SETTINGS_DEPLOY_FILES) {
      const srcFile = path.join(modules.settings, rel);
      const destFile = path.join(CLAUDE_ROOT, rel);

      if (!fs.existsSync(srcFile)) {
        log(`  ❌ settings/${rel} - 仓库文件缺失`);
      } else if (!fs.existsSync(destFile)) {
        log(`  ❌ settings/${rel} - 未部署`);
      } else if (fs.readFileSync(srcFile).equals(fs.readFileSync(destFile))) {
        log(`  ✅ settings/${rel} - 已部署（与仓库一致）`);
      } else {
        log(`  ⚠️  settings/${rel} - 已部署但与仓库不一致（本地已漂移）`);
      }
    }

    // MCP 服务：user scope 存储在 ~/.claude.json，与仓库声明逐一核对
    let declaredRaw = {};
    try {
      declaredRaw = readDeclaredMcpServers();
    } catch (e) {
      log(`  ❌ settings/mcp.json 无法解析（${e.message}）`);
      declaredRaw = null;
    }
    if (declaredRaw === null) {
      log(
        "  ⚠️  settings/mcp.json 不存在或缺少有效的 mcpServers 对象（deploy settings / switch 会跳过 MCP 同步）"
      );
    }
    const declaredMcp = declaredRaw || {};
    const mcpNames = Object.keys(declaredMcp);
    const managedMcp = readManagedMcpNames();
    if (mcpNames.length > 0 || managedMcp.length > 0) {
      const statePath = getClaudeStatePath();
      let synced = {};
      let stateBroken = false;
      if (fs.existsSync(statePath)) {
        try {
          const state = JSON.parse(fs.readFileSync(statePath, "utf-8"));
          synced = state.mcpServers || {};
        } catch (e) {
          stateBroken = true;
        }
      }
      for (const name of mcpNames) {
        if (stateBroken) {
          log(`  ⚠️  MCP ${name} - ${statePath} 无法解析，同步状态未知`);
          break;
        }
        const config = declaredMcp[name] || {};
        // lab 扩展字段 enabled:false 表示保留声明但不加载
        if (config.enabled === false) {
          log(
            synced[name]
              ? `  ⚠️  MCP ${name} - 已禁用但仍在 user scope（运行 deploy settings 清理）`
              : `  ⏸ MCP ${name} - 已禁用（声明保留，未加载）`
          );
          continue;
        }
        const { enabled: _enabled, ...desired } = config;
        if (!synced[name]) {
          log(`  ❌ MCP ${name} - 未同步（运行 claude-lab deploy settings / switch）`);
        } else if (JSON.stringify(synced[name]) !== JSON.stringify(desired)) {
          log(`  ⚠️  MCP ${name} - 已同步但与仓库不一致（运行 deploy settings / switch 更新）`);
        } else {
          log(`  ✅ MCP ${name} - 已同步（user scope）`);
        }
      }
      // 已从 mcp.json 改名/移除、但 user scope 中仍残留的托管服务。
      // 声明源无效时不提示清理（同步会跳过，避免误导）
      if (!stateBroken && declaredRaw !== null) {
        for (const name of managedMcp) {
          if (!declaredMcp[name] && synced[name]) {
            log(`  ⚠️  MCP ${name} - 已不在 mcp.json 中（运行 deploy settings / switch 清理）`);
          }
        }
      }
    }

    // settings.json 中的 mcpServers 是无效死键，提醒执行 switch 重新生成
    const localSettingsPath = path.join(CLAUDE_ROOT, "settings.json");
    if (fs.existsSync(localSettingsPath)) {
      try {
        const localSettings = JSON.parse(
          fs.readFileSync(localSettingsPath, "utf-8")
        );
        if (localSettings.mcpServers) {
          log(
            "  ⚠️  settings.json 含无效的 mcpServers 键（Claude Code 不读取），运行 claude-lab switch <profile> 重新生成"
          );
        }
      } catch (e) {
        // settings.json 本身损坏不在 status 的检查范围内，忽略
      }
    }
  }

  if (
    Object.keys(modules.types).length === 0 &&
    suiteNames.length === 0 &&
    !modules.settings
  ) {
    log("  (无)");
  }
}

function cmdRemove(args) {
  if (args.length === 0) {
    log("用法: claude-lab remove <name>");
    log("      claude-lab remove <type>/<name>");
    log("      claude-lab remove suites/<name>");
    process.exit(1);
  }

  const name = args[0];
  const result = resolveModule(name);

  if (result.type === "settings") {
    error(
      "settings 不提供卸载：~/.claude/CLAUDE.md 与 settings.json 是个人环境本体（与 gitinit 同理）"
    );
  }

  if (result.type === "suite") {
    // 套件卸载：根据 manifest 删除文件
    const manifestPath = path.join(result.path, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      error(`套件 "${name}" 缺少 manifest.json`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    const distBase = path.join(result.path, "dist");

    log(`卸载套件: ${name}`);

    for (const mapping of manifest.mappings || []) {
      const sourceGlob = mapping.source;
      const sourceDir = path.dirname(sourceGlob);
      const sourcePattern = path.basename(sourceGlob);
      const fullSourceDir = path.join(distBase, sourceDir);

      if (!fs.existsSync(fullSourceDir)) continue;

      let target = mapping.target.replace(/\{HOME\}/g, HOME);

      const files = fs.readdirSync(fullSourceDir);
      for (const file of files) {
        let matched = false;
        if (sourcePattern === "*") matched = true;
        else if (sourcePattern === "*.*") matched = file.includes(".");
        else if (sourcePattern.startsWith("*.")) {
          const ext = sourcePattern.substring(1);
          matched = file.endsWith(ext);
        } else {
          matched = file === sourcePattern;
        }

        if (matched) {
          let destFile;
          if (target.endsWith(path.sep) || target.endsWith("/")) {
            destFile = path.join(target, file);
          } else {
            destFile = target;
          }
          if (fs.existsSync(destFile)) {
            fs.unlinkSync(destFile);
            log(`  🗑️  删除: ${destFile}`);
          }
        }
      }
    }
    success(`套件 "${name}" 已卸载`);
  } else {
    // 单模块卸载
    const distPath = path.join(result.path, "dist");
    if (!fs.existsSync(distPath)) {
      error(`模块 "${name}" 没有 dist/ 目录`);
    }

    log(`卸载: ${result.type}/${result.name}`);
    // 镜像删除：按 dist/ 相对路径删除 ~/.claude/ 下对应文件
    removeDistMirror(distPath, CLAUDE_ROOT);
    success(`卸载完成: ${name}`);
  }
}

// ANTHROPIC_AUTH_TOKEN 占位符值：仓库中的 token 仅为占位，不得写入用户配置
const TOKEN_PLACEHOLDERS = new Set([
  "",
  "API_KEY",
  "API_KEY_HERE",
  "YOUR_API_KEY_HERE",
]);

// 将 key 移到对象键序的指定位置（index 按当前键序计，越界自动 clamp）
function reorderKey(obj, key, index) {
  const keys = Object.keys(obj).filter((k) => k !== key);
  const pos = Math.min(Math.max(index, 0), keys.length);
  const result = {};
  keys.forEach((k, i) => {
    if (i === pos) result[key] = obj[key];
    result[k] = obj[k];
  });
  if (pos === keys.length) result[key] = obj[key];
  return result;
}

// 展开路径中的 {HOME} 与开头的 ~：profile 里写 "{HOME}/.claude"，
// switch 写入 settings.json 前解析为当前用户主目录，避免硬编码用户名
function expandHomePath(value) {
  const expanded = value
    .replace(/\{HOME\}/g, HOME)
    .replace(/^~(?=$|[\\/])/, HOME);
  return path.normalize(expanded);
}

// 递归展开配置中的 {HOME} 占位符（hooks 的 args 需要绝对路径，且 profile 要跨机器可移植）
function expandHomeInConfig(value) {
  if (typeof value === "string") {
    return value.replace(/\{HOME\}/g, HOME);
  }
  if (Array.isArray(value)) {
    return value.map(expandHomeInConfig);
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      value[key] = expandHomeInConfig(value[key]);
    }
  }
  return value;
}

// ============================================
// MCP 服务同步（user scope）
// ============================================

// Claude Code 不读取 ~/.claude/settings.json 的 mcpServers（schema 无此键，
// 加载器也不读）。user scope 的 MCP 服务统一存储在 ~/.claude.json 顶层
// mcpServers；设置 CLAUDE_CONFIG_DIR 时文件位于该目录下的 .claude.json。
function getClaudeStatePath() {
  return path.join(process.env.CLAUDE_CONFIG_DIR || HOME, ".claude.json");
}

// 读取 settings/mcp.json 中声明的 MCP 服务，并展开 {HOME} 占位符
// （mcp.json 是 lab 的声明源，不参与 profile 合并，也不会自动加载）
// 返回值：有效对象；或 null（文件不存在 / 缺少 mcpServers / 类型错误）。
// null 表示「声明源无效」，调用方必须跳过同步，不能当成「声明为空」去删服务。
function readDeclaredMcpServers() {
  const mcpPath = path.join(ROOT, SETTINGS_MODULE, "mcp.json");
  if (!fs.existsSync(mcpPath)) return null;
  let config;
  try {
    config = JSON.parse(fs.readFileSync(mcpPath, "utf-8"));
  } catch (e) {
    error(`无法解析 ${mcpPath}（${e.message}）`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(config, "mcpServers")) {
    return null;
  }
  const servers = config.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    return null;
  }
  return expandHomeInConfig(JSON.parse(JSON.stringify(servers)));
}

// lab 托管的 MCP 服务名清单：mcp.json 中改名/移除服务后，用它定位并清理
// 状态文件中的旧条目。位置跟随 Claude 配置目录（默认 ~/.claude），
// 不写入 mcp.json 声明源，也不污染 ~/.claude.json 运行状态。
function getManagedMcpPath() {
  return path.join(
    process.env.CLAUDE_CONFIG_DIR || CLAUDE_ROOT,
    ".claude-lab-mcp.json",
  );
}

function readManagedMcpNames() {
  const managedPath = getManagedMcpPath();
  if (!fs.existsSync(managedPath)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(managedPath, "utf-8"));
    return Array.isArray(data.servers)
      ? data.servers.filter((name) => typeof name === "string")
      : [];
  } catch (e) {
    return [];
  }
}

function writeManagedMcpNames(names) {
  const managedPath = getManagedMcpPath();
  const content = JSON.stringify({ servers: names }, null, 2) + "\n";
  if (
    fs.existsSync(managedPath) &&
    fs.readFileSync(managedPath, "utf-8") === content
  ) {
    return;
  }
  fs.mkdirSync(path.dirname(managedPath), { recursive: true });
  fs.writeFileSync(managedPath, content, "utf-8");
}

// Windows 下 ~/.claude.json 可能被运行中的 Claude Code 短暂占用，
// rename 会抛 EPERM/EBUSY；做有限重试，仍失败则抛出明确错误。
function replaceFileWithRetry(tmpPath, destPath, attempts = 5) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      fs.renameSync(tmpPath, destPath);
      return;
    } catch (e) {
      lastError = e;
      if (!["EPERM", "EBUSY", "EACCES"].includes(e.code)) break;
      // 同步等待（CLI 无异步上下文），给占用方释放文件的时间
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        100 * (i + 1),
      );
    }
  }
  try {
    fs.unlinkSync(tmpPath);
  } catch (e) {
    // 清理临时文件失败不覆盖原始错误
  }
  error(`无法写入 ${destPath}（${lastError.code || lastError.message}）`);
}

// 把 settings/mcp.json 的 mcpServers 合并写入 ~/.claude.json 顶层 mcpServers。
// 新增/更新仓库声明的服务，并清理上次托管、但已从 mcp.json 改名/移除的条目；
// 不删除用户手动添加的其他服务。除 mcpServers 外的所有键原样保留
// （该文件同时承载 Claude Code 运行状态）。
function syncMcpServers() {
  const mcpPath = path.join(ROOT, SETTINGS_MODULE, "mcp.json");
  // 没有声明源时保持现状，避免误删已托管的服务
  if (!fs.existsSync(mcpPath)) {
    log("  settings/mcp.json 不存在，跳过 MCP 同步");
    return;
  }

  const declaredAll = readDeclaredMcpServers();
  // 声明源存在但无效（缺 mcpServers / 类型错误）时跳过：
  // 不能把「无效」当成「声明为空」，否则会误删全部托管服务
  if (declaredAll === null) {
    log("  ⚠️  settings/mcp.json 缺少有效的 mcpServers 对象，已跳过 MCP 同步");
    return;
  }

  // 支持 lab 扩展字段 enabled（默认 true）：enabled:false 的服务保留在 mcp.json，
  // 但不写入 user scope，便于临时停用而不丢失配置。
  // enabled 只用于声明，写入 ~/.claude.json 前剥离，避免污染运行配置。
  const declared = {};
  const disabledNames = [];
  for (const [name, server] of Object.entries(declaredAll)) {
    if (!server || typeof server !== "object" || Array.isArray(server)) {
      declared[name] = server;
      continue;
    }
    const { enabled, ...rest } = server;
    if (enabled === false) {
      disabledNames.push(name);
    } else {
      declared[name] = rest;
    }
  }

  const names = Object.keys(declared);
  const declaredSet = new Set(names);

  const statePath = getClaudeStatePath();
  let state = {};
  if (fs.existsSync(statePath)) {
    try {
      state = JSON.parse(fs.readFileSync(statePath, "utf-8"));
    } catch (e) {
      error(`无法解析 ${statePath}（${e.message}），MCP 同步中止`);
    }
    if (!state || typeof state !== "object" || Array.isArray(state)) {
      error(`${statePath} 内容不是 JSON 对象，MCP 同步中止`);
    }
  }

  const current =
    state.mcpServers &&
    typeof state.mcpServers === "object" &&
    !Array.isArray(state.mcpServers)
      ? state.mcpServers
      : {};

  // 清理上次托管、但已不在 mcp.json 中的服务（改名或移除）
  const removed = [];
  for (const name of readManagedMcpNames()) {
    if (!declaredSet.has(name) && current[name]) {
      delete current[name];
      removed.push(name);
    }
  }

  let updated = 0;
  for (const name of names) {
    if (JSON.stringify(current[name]) !== JSON.stringify(declared[name])) {
      current[name] = declared[name];
      updated++;
    }
  }

  const changed = removed.length + updated;
  if (changed > 0) {
    state.mcpServers = current;
    // 原子写入：先写同目录临时文件再 rename，避免中途失败留下半截 JSON
    const tmpPath = `${statePath}.claude-lab.tmp`;
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf-8");
    replaceFileWithRetry(tmpPath, statePath);
  }

  writeManagedMcpNames(names);

  if (disabledNames.length > 0) {
    log(`  ⏸ MCP 服务已禁用（保留声明，不同步）: ${disabledNames.join(", ")}`);
  }
  if (removed.length > 0) {
    log(`  🗑️  MCP 服务已从 user scope 移除: ${removed.join(", ")}`);
  }
  if (changed === 0) {
    log(`  MCP 服务已同步（user scope）: ${names.join(", ") || "（无）"}`);
    return;
  }
  success(`MCP 服务已写入 user scope（${statePath}）: ${names.join(", ") || "（无）"}`);
  log("    MCP 配置在下次启动 Claude Code 会话时加载");
}

// 校验 profile 并合并 _base.json + <profile>.json，返回合并后的配置对象
function buildProfileConfig(profile) {
  const settingsDir = path.join(ROOT, "settings");
  const profilesDir = path.join(settingsDir, "profiles");
  const basePath = path.join(profilesDir, "_base.json");
  const profilePath = path.join(profilesDir, profile + ".json");
  const claudeSettingsPath = path.join(HOME, ".claude", "settings.json");

  if (!fs.existsSync(basePath)) {
    error(`基座配置不存在: ${basePath}`);
  }
  if (!fs.existsSync(profilePath)) {
    error(`Profile "${profile}" 不存在`);
  }

  const base = JSON.parse(fs.readFileSync(basePath, "utf-8"));
  const override = JSON.parse(fs.readFileSync(profilePath, "utf-8"));

  // 深度合并（简单实现）
  function deepMerge(target, source) {
    for (const key of Object.keys(source)) {
      if (
        source[key] &&
        typeof source[key] === "object" &&
        !Array.isArray(source[key])
      ) {
        target[key] = target[key] || {};
        deepMerge(target[key], source[key]);
      } else {
        target[key] = source[key];
      }
    }
    return target;
  }

  const merged = deepMerge(base, override);

  // mcpServers 不是 ~/.claude/settings.json 的合法键（Claude Code 不读取），
  // MCP 声明应写在 settings/mcp.json，由 syncMcpServers() 写入 ~/.claude.json；
  // 此处兜底剥离 profile 中误写的 mcpServers，避免死键写进 settings.json
  delete merged.mcpServers;

  // hooks 支持 {HOME}：switch 写入 settings.json 前展开，保证 hook 脚本路径可移植
  if (merged.hooks) {
    merged.hooks = expandHomeInConfig(merged.hooks);
  }

  // permissions.additionalDirectories 支持 {HOME} / 开头 ~，
  // 写入前展开为绝对路径，保证 profile 跨用户、跨机器可移植
  const additionalDirs =
    merged.permissions && merged.permissions.additionalDirectories;
  if (Array.isArray(additionalDirs)) {
    merged.permissions.additionalDirectories = additionalDirs.map((dir) =>
      typeof dir === "string" ? expandHomePath(dir) : dir,
    );
  }

  // 读取现有配置，用于继承敏感值
  let existing = {};
  if (fs.existsSync(claudeSettingsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(claudeSettingsPath, "utf-8"));
    } catch (e) {
      // ignore
    }
  }

  // ANTHROPIC_AUTH_TOKEN 保护：profile/base 中为占位符时移除该键，
  // 防止覆盖用户配置中的真实 token；已有真实 token 则继承，
  // 键位置按来源（profile > base > 本地 settings.json）中该键的原有位置
  let tokenInherited = false;
  const token = merged.env && merged.env.ANTHROPIC_AUTH_TOKEN;
  if (TOKEN_PLACEHOLDERS.has(token)) {
    delete merged.env.ANTHROPIC_AUTH_TOKEN;
  }
  if (
    !(merged.env && merged.env.ANTHROPIC_AUTH_TOKEN) &&
    existing.env &&
    existing.env.ANTHROPIC_AUTH_TOKEN
  ) {
    merged.env = merged.env || {};
    let tokenIndex = null;
    if (override.env && "ANTHROPIC_AUTH_TOKEN" in override.env) {
      tokenIndex = Object.keys(override.env).indexOf("ANTHROPIC_AUTH_TOKEN");
    } else if (base.env && "ANTHROPIC_AUTH_TOKEN" in base.env) {
      tokenIndex = Object.keys(base.env).indexOf("ANTHROPIC_AUTH_TOKEN");
    } else if ("ANTHROPIC_AUTH_TOKEN" in existing.env) {
      tokenIndex = Object.keys(existing.env).indexOf("ANTHROPIC_AUTH_TOKEN");
    }

    merged.env.ANTHROPIC_AUTH_TOKEN = existing.env.ANTHROPIC_AUTH_TOKEN;
    if (tokenIndex !== null && tokenIndex !== undefined) {
      merged.env = reorderKey(merged.env, "ANTHROPIC_AUTH_TOKEN", tokenIndex);
    }
    tokenInherited = true;
  }

  // 处理 API Key：若 profile 中未指定，保留已有的
  if (!merged.api_key && existing.api_key) {
    merged.api_key = existing.api_key;
  }

  return { merged, tokenInherited };
}

// 切换 profile：合并配置并写入 ~/.claude/settings.json
function applyProfile(profile) {
  const { merged, tokenInherited } = buildProfileConfig(profile);

  // settings.json 不承载 MCP 服务，单独同步到 ~/.claude.json 的 user scope。
  // 先同步再写 settings.json：状态文件损坏时 fail-fast，不改动 profile 配置
  syncMcpServers();

  const claudeSettingsPath = path.join(HOME, ".claude", "settings.json");
  const dir = path.dirname(claudeSettingsPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(claudeSettingsPath, JSON.stringify(merged, null, 2));
  success(`切换到 profile: ${profile}`);

  if (tokenInherited) {
    log("");
    log(
      "⚠️  当前 ANTHROPIC_AUTH_TOKEN 沿用了原有配置（profile 中为占位符）",
    );
    log(
      `   如需更换服务商，请手动更新 ${claudeSettingsPath} 中的 env.ANTHROPIC_AUTH_TOKEN`,
    );
  }
}

function cmdSwitch(args) {
  const profile = args[0];
  const ephemeral = args.includes("--ephemeral");

  const profilesDir = path.join(ROOT, "settings", "profiles");

  // 列出 profiles
  if (!profile) {
    log("可用 profiles:");
    if (fs.existsSync(profilesDir)) {
      const profiles = fs
        .readdirSync(profilesDir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.replace(".json", ""));
      for (const p of profiles) {
        const current = p === "_base" ? " (基座)" : "";
        log(`  ${p}${current}`);
      }
    }
    return;
  }

  if (ephemeral) {
    // 临时切换：只输出合并后的配置，不写入
    const { merged } = buildProfileConfig(profile);
    log(`🔀 临时切换到 ${profile} (仅当前会话)`);
    console.log(JSON.stringify(merged, null, 2));
    info("请将以上配置应用到当前会话");
  } else {
    applyProfile(profile);
  }
}

// ============================================
// 主入口
// ============================================

function cmdGitInit() {
  // 初始化 ~/.claude 的本地 git 追踪（仅本地，不推送远程）。
  // 与 switch 覆盖 settings.json 同款语义：gitinit 把仓库 gitinit/.gitignore.template
  // 覆盖到 ~/.claude/.gitignore；迭代方式 = 改模板 → 重新 gitinit
  if (!fs.existsSync(CLAUDE_ROOT)) {
    error(
      `~/.claude 不存在（${CLAUDE_ROOT}），请先执行 claude-lab deploy 或首次启动 Claude Code`
    );
  }

  const gitDir = path.join(CLAUDE_ROOT, ".git");
  if (fs.existsSync(gitDir)) {
    log("ℹ️  已存在 .git 仓库，跳过 git init");
  } else {
    execSync("git init", { cwd: CLAUDE_ROOT, stdio: "inherit" });
    success("git init 完成");
  }

  const templatePath = path.join(ROOT, "gitinit", ".gitignore.template");
  if (!fs.existsSync(templatePath)) {
    error(`缺少模板文件: ${templatePath}`);
  }
  const gitignorePath = path.join(CLAUDE_ROOT, ".gitignore");
  fs.writeFileSync(
    gitignorePath,
    fs.readFileSync(templatePath, "utf-8"),
    "utf-8"
  );
  success(`已覆盖 .gitignore（来自 ${path.relative(ROOT, templatePath)}）`);

  log("");
  log("建立追踪基线（一次性）:");
  log(`  cd ${CLAUDE_ROOT} && git add -A && git commit -m "chore: 初始化 ~/.claude 本地 git 追踪"`);
  log("");
  info("之后 claude-lab deploy/switch 造成的文件变化，用 git status / git diff 即可追踪");
}

// 同步 VSCode 用户配置：settings/vscode/* → 本地 VSCode User 目录
function cmdVSCode(args) {
  const check = args.includes("--check");
  for (const a of args) {
    if (a !== "--check") {
      error(`未知参数: ${a}`);
    }
  }

  const srcDir = path.join(ROOT, SETTINGS_MODULE, "vscode");
  const destDir = getVSCodeUserDir();

  log(`${check ? "检查" : "同步"}: ${SETTINGS_MODULE}/vscode → ${destDir}`);
  if (!check) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  let drift = 0;
  for (const file of VSCODE_FILES) {
    const src = path.join(srcDir, file);
    if (!fs.existsSync(src)) {
      error(`缺少文件: ${SETTINGS_MODULE}/vscode/${file}`);
    }

    const dest = path.join(destDir, file);
    const exists = fs.existsSync(dest);
    const same = exists && textEquals(src, dest);

    if (check) {
      if (!exists) {
        log(`  ❌ ${file} - 未部署`);
        drift++;
      } else if (same) {
        log(`  ✅ ${file} - 已同步`);
      } else {
        log(`  ⚠️  ${file} - 与仓库不一致`);
        drift++;
      }
      continue;
    }

    if (same) {
      log(`  ✅ ${file} - 已是最新`);
      continue;
    }

    fs.copyFileSync(src, dest);
    log(`  ${exists ? "📄" : "➕"} ${file} → ${dest}`);
  }

  if (check) {
    if (drift > 0) {
      process.exitCode = 1;
      info(`发现 ${drift} 个文件与仓库不一致，运行 claude-lab vscode 更新`);
    } else {
      success("VSCode 配置已是最新");
    }
    return;
  }

  success("VSCode 配置同步完成（VS Code 通常会自动重载）");
}

function showHelp() {
  log(`
🔧 claude-lab - Claude Skill Lab CLI

用法:
  claude-lab               显示帮助
  claude-lab list          列出所有可部署模块
  claude-lab status        显示本地部署状态
  claude-lab deploy <name> 部署模块 (自动推断)
  claude-lab deploy <type>/<name> 部署指定类型模块
  claude-lab deploy suites/<name> 部署聚合套件
  claude-lab deploy settings  部署全局 CLAUDE.md 并同步 MCP 服务（settings.json 由 switch 管理）
  claude-lab deploy --all  一键部署所有模块
  claude-lab deploy --all --switch <profile>  一键部署并切换配置
  claude-lab remove <name> 卸载模块（settings 不提供卸载）
  claude-lab switch        列出可用 profiles
  claude-lab switch <profile> 切换模型配置（同时同步 MCP 服务）
  claude-lab switch <profile> --ephemeral  临时切换
  claude-lab gitinit       初始化 ~/.claude 本地 git 追踪（git init + .gitignore）
  claude-lab vscode        同步 VSCode 用户配置（settings/vscode → 本地）
  claude-lab vscode --check  仅检查 VSCode 配置是否与仓库一致

示例:
  claude-lab deploy skill-forge
  claude-lab deploy commands/commit-draft
  claude-lab deploy settings
  claude-lab deploy --all --switch deepseek
  claude-lab switch deepseek
  claude-lab vscode
  claude-lab status
`);
}

function main() {
  try {
    // npm run 兼容：npm 不把 `--` 前的 --flag 传给脚本，而是注入 npm_config_<flag>
    // 环境变量（如 npm run deploy --all → npm_config_all="true"）；位置参数则直接透传。
    // 故从环境变量恢复 --all，保证 `npm run deploy --all` 无需 `--` 分隔符即可生效。
    // （全局命令 `claude-lab deploy --all` 参数直传，天然无此问题）
    if (
      process.env.npm_config_all === "true" &&
      !process.argv.includes("--all")
    ) {
      process.argv.push("--all");
    }
    // --force 同理：npm run 会将其消费为 npm 自身配置，从环境变量恢复
    if (
      process.env.npm_config_force === "true" &&
      !process.argv.includes("--force")
    ) {
      process.argv.push("--force");
    }

    const args = process.argv.slice(2);
    const cmd = args[0];

    if (!cmd || cmd === "help" || cmd === "--help") {
      showHelp();
      return;
    }

    const subArgs = args.slice(1);

    switch (cmd) {
      case "list":
        cmdList();
        break;
      case "status":
        cmdStatus();
        break;
      case "deploy":
        cmdDeploy(subArgs);
        break;
      case "remove":
        cmdRemove(subArgs);
        break;
      case "switch":
        cmdSwitch(subArgs);
        break;
      case "gitinit":
        cmdGitInit();
        break;
      case "vscode":
        cmdVSCode(subArgs);
        break;
      default:
        error(`未知命令: ${cmd}\n运行 claude-lab 查看帮助`);
    }
  } catch (e) {
    console.error("❌ " + e.message);
    process.exit(1);
  }
}

main();
