#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const TAURI_CONF_PATH = path.join(ROOT_DIR, "src-tauri", "tauri.conf.json");
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, "package.json");
const TAURI_CARGO_TOML_PATH = path.join(ROOT_DIR, "src-tauri", "Cargo.toml");
const WORKSPACE_CARGO_TOML_PATH = path.join(ROOT_DIR, "Cargo.toml");

function printHelp() {
  console.log(`
DCS Studio — Tauri v2 自动更新与版本号一键配置脚本（零外部依赖）

用法:
  node scripts/configure_updater.mjs [选项]

选项:
  --repo <owner/repo>           更新 src-tauri/tauri.conf.json 中的 updater.endpoints
                                示例: --repo my-org/dcs-studio
  --pubkey <公钥文本或.pub路径>  写入 src-tauri/tauri.conf.json 中的 updater.pubkey
                                示例: --pubkey ~/.tauri/dcs-studio.key.pub
                                或:   --pubkey "dW50cnVzdGVkIGNvbW1lbnQ6..."
  --bump <x.y.z>                同步更新 package.json、src-tauri/tauri.conf.json、
                                src-tauri/Cargo.toml（或根 Cargo.toml workspace.package）
                                三处版本号，保证 v__VERSION__ 一致
                                示例: --bump 0.2.0
                                或:   --bump 0.2.0-beta.1
  -h, --help                    显示此帮助信息

组合示例:
  node scripts/configure_updater.mjs \\
    --repo my-org/dcs-studio \\
    --pubkey ~/.tauri/dcs-studio.key.pub \\
    --bump 0.2.0
`.trim());
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--repo") {
      const value = argv[++i];
      if (!value) throw new Error("缺少 --repo 参数值，格式应为 <owner/repo>");
      opts.repo = value.trim();
    } else if (arg.startsWith("--repo=")) {
      opts.repo = arg.slice("--repo=".length).trim();
    } else if (arg === "--pubkey") {
      const value = argv[++i];
      if (!value) throw new Error("缺少 --pubkey 参数值（base64 公钥或 .pub 文件路径）");
      opts.pubkey = value.trim();
    } else if (arg.startsWith("--pubkey=")) {
      opts.pubkey = arg.slice("--pubkey=".length).trim();
    } else if (arg === "--bump") {
      const value = argv[++i];
      if (!value) throw new Error("缺少 --bump 参数值，格式应为 <x.y.z>");
      opts.bump = value.trim();
    } else if (arg.startsWith("--bump=")) {
      opts.bump = arg.slice("--bump=".length).trim();
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function resolvePubkey(rawValue) {
  const expanded = rawValue.startsWith("~/")
    ? path.join(process.env.HOME || "", rawValue.slice(2))
    : rawValue;

  if (fs.existsSync(expanded) && fs.statSync(expanded).isFile()) {
    const content = fs.readFileSync(expanded, "utf8").trim();
    if (!content) {
      throw new Error(`公钥文件为空: ${expanded}`);
    }
    return { value: content, source: `file:${expanded}` };
  }

  return { value: rawValue, source: "inline" };
}

function parseTomlSectionHeader(line) {
  const match = line.trim().match(/^\[([^\[\]]+)\]\s*(?:#.*)?$/);
  return match ? match[1].trim() : null;
}

function getTomlSectionVersionKind(tomlPath, sectionName) {
  const lines = fs.readFileSync(tomlPath, "utf8").split(/\r?\n/);
  let inTargetSection = false;

  for (const line of lines) {
    const header = parseTomlSectionHeader(line);
    if (header !== null) {
      inTargetSection = header === sectionName;
      continue;
    }
    if (!inTargetSection) continue;
    const trimmed = line.trim();
    if (/^version\s*=\s*"[^"]*"/.test(trimmed)) return "literal";
    if (/^version\.workspace\s*=\s*true(?:\s*(?:#.*)?)?$/.test(trimmed)) return "workspace";
  }

  return null;
}

function updateTomlVersion(tomlPath, sectionName, newVersion) {
  const content = fs.readFileSync(tomlPath, "utf8");
  const lines = content.split(/\r?\n/);
  let inTargetSection = false;
  let updated = false;

  const updatedLines = lines.map((line) => {
    const header = parseTomlSectionHeader(line);
    if (header !== null) {
      inTargetSection = header === sectionName;
      return line;
    }
    const trimmed = line.trim();
    if (inTargetSection && !updated && /^version\s*=\s*"[^"]*"/.test(trimmed)) {
      updated = true;
      return line.replace(/version\s*=\s*"[^"]*"/, `version = "${newVersion}"`);
    }
    return line;
  });

  if (!updated) {
    return false;
  }

  fs.writeFileSync(tomlPath, updatedLines.join("\n"), "utf8");
  return true;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`错误: ${err.message}`);
    process.exit(1);
  }

  if (opts.help || (!opts.repo && !opts.pubkey && !opts.bump)) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }

  const changes = [];

  if (opts.repo !== undefined) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(opts.repo)) {
      console.error(`错误: --repo 格式无效 "${opts.repo}"，期望格式为 <owner/repo>`);
      process.exit(1);
    }
    const conf = readJson(TAURI_CONF_PATH);
    conf.plugins = conf.plugins || {};
    conf.plugins.updater = conf.plugins.updater || {};
    const endpoint = `https://github.com/${opts.repo}/releases/latest/download/latest.json`;
    conf.plugins.updater.endpoints = [endpoint];
    writeJson(TAURI_CONF_PATH, conf);
    changes.push(`src-tauri/tauri.conf.json -> plugins.updater.endpoints = ["${endpoint}"]`);
  }

  if (opts.pubkey !== undefined) {
    let resolved;
    try {
      resolved = resolvePubkey(opts.pubkey);
    } catch (err) {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    }
    const conf = readJson(TAURI_CONF_PATH);
    conf.plugins = conf.plugins || {};
    conf.plugins.updater = conf.plugins.updater || {};
    conf.plugins.updater.pubkey = resolved.value;
    writeJson(TAURI_CONF_PATH, conf);
    changes.push(
      `src-tauri/tauri.conf.json -> plugins.updater.pubkey updated (${resolved.source}, length=${resolved.value.length})`
    );
  }

  if (opts.bump !== undefined) {
    const version = opts.bump.replace(/^v/, "");
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(version)) {
      console.error(`错误: --bump 版本号格式无效 "${opts.bump}"，期望 semver 格式如 0.2.0`);
      process.exit(1);
    }

    // 1. package.json
    const pkg = readJson(PACKAGE_JSON_PATH);
    pkg.version = version;
    writeJson(PACKAGE_JSON_PATH, pkg);
    changes.push(`package.json -> version = "${version}"`);

    // 2. src-tauri/tauri.conf.json
    const conf = readJson(TAURI_CONF_PATH);
    conf.version = version;
    writeJson(TAURI_CONF_PATH, conf);
    changes.push(`src-tauri/tauri.conf.json -> version = "${version}"`);

    // 3. src-tauri/Cargo.toml (strictly inspect [package] section; fallback to root Cargo.toml [workspace.package])
    const versionKind = getTomlSectionVersionKind(TAURI_CARGO_TOML_PATH, "package");
    if (versionKind === "literal") {
      updateTomlVersion(TAURI_CARGO_TOML_PATH, "package", version);
      changes.push(`src-tauri/Cargo.toml -> [package].version = "${version}"`);
    } else if (versionKind === "workspace") {
      const ok = updateTomlVersion(WORKSPACE_CARGO_TOML_PATH, "workspace.package", version);
      if (!ok) {
        console.error("错误: 未能在 Cargo.toml 的 [workspace.package] 中找到 version 字段");
        process.exit(1);
      }
      changes.push(
        `Cargo.toml -> [workspace.package].version = "${version}"（src-tauri/Cargo.toml 继承自 workspace）`
      );
    } else {
      console.error("错误: 未能在 src-tauri/Cargo.toml 的 [package] 段中找到 version 或 version.workspace = true");
      process.exit(1);
    }
  }

  console.log("已完成以下配置更新：");
  for (const item of changes) {
    console.log(`  - ${item}`);
  }
}

main();
