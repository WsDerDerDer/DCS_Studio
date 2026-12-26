# DCS Studio（Director-Crew Studio）

> **“人机协同”小说创作软件 — Sprint 2 (`v0.2.0-alpha.1`) 集成基线**  
> 人类是唯一大脑（导演/编剧），Agent 是受控施工队（场记/责编/执行写手）。  
> 上位唯一真相源：`DCS_Master_Product_Tech_Design_v1.2.md`（双轮红队终审冻结版）。

---

## 1. 目录结构

```text
dcs-studio/
├── Cargo.toml                           # Rust Workspace 根配置（novel-core / novel-agent / src-tauri）
├── package.json                         # 前端与 Tauri v2 CLI 依赖配置（React 19 / TipTap v2 / Vite 6）
├── crates/
│   ├── novel-core/                      # 跨端共享核心库（零 UI / 零 LLM 框架依赖）
│   │   ├── Cargo.toml
│   │   ├── migrations/
│   │   │   └── 0001_v1_2_init.sql       # v1.2 冻结 SQLite Schema（16 表 + 2 视图 + 1 FTS5）
│   │   └── src/
│   │       ├── lib.rs                   # 统一导出 canonical/cold_start/compiler/crud/dag/db/fts/linter/markdown/scanner/snapshot/sync_meta
│   │       ├── db.rs                    # 连接级 PRAGMA 初始化、迁移与安全读视图封装
│   │       ├── canonical.rs             # Unicode Canonicalization 与 Code Point 偏移工具
│   │       ├── compiler.rs              # StateChangePatch -> state_events 确定性事务编译器
│   │       ├── cold_start.rs            # 存量长篇三阶冷启动管线（0 Token 导入即写）
│   │       ├── crud.rs                  # 全实体 CRUD + 显式 split_beat / merge_beat 事务
│   │       ├── dag.rs                   # 脏标级联传播（≤15 Beat / +10 章窗口 / 0x10 Pin 防火墙 / 0x20 截断）
│   │       ├── fts.rs                   # 中文 Bigram + 实体词典注入 FTS5 索引与隔离检索
│   │       ├── linter.rs                # Layer A 确定性 0-Token 规则引擎（DEAD_CHAR_ACT 等）与 suppress
│   │       ├── markdown.rs              # 单向可逆 Markdown 导出与 3-Way diff 导入规划（[R2A-P1-03]）
│   │       ├── scanner.rs               # 4 层 Aho-Corasick 实体扫描器（Top-8 + EXACT_ONLY/CONTEXT_REQUIRED/DISABLED）
│   │       ├── snapshot.rs              # zstd 快照压缩与恢复
│   │       └── sync_meta.rs             # HLC / 同步元数据工具
│   └── novel-agent/                     # 方案 A：纯 Rust 薄编排 Agent 层
│       ├── Cargo.toml
│       └── src/
│           ├── lib.rs
│           ├── roles.rs                 # task_role 白名单（严禁 OUTLINER）与 3 槽位路由
│           ├── providers.rs             # 3 大协议族适配器（OpenAI-Compat / Anthropic Messages / Google Gemini）
│           ├── assembler.rs             # continuity_mode 门控、正向边界禁区与 Token 配额装配
│           ├── guards.rs                # Post-Polish Guard 与 Nonce 输出剥离
│           ├── orchestrator.rs          # 流式编排、2 级结构化降级与非对称 Fail-Open
│           ├── probe.rs                 # BYOK 端点能力探测
│           └── linter_b.rs              # Layer B 语义连续性审查与只读 Researcher
├── src-tauri/                           # Tauri v2 桌面壳层
│   ├── Cargo.toml
│   └── src/
│       ├── main.rs                      # Tauri 启动入口、50ms StreamBatch Channel 与全量 IPC 命令注册（27 条）
│       └── keychain.rs                  # 本地隔离密钥存储（明文 Key 永不出 Rust）
├── src/                                 # React 19 + TypeScript 前端
│   ├── main.tsx
│   ├── App.tsx                          # 三栏 IDE 主容器、StreamBatch Channel 接入与快捷键
│   ├── editor/
│   │   ├── beatSchema.ts                # 整章单 ProseMirror 实例（doc -> beat+）Schema 与边界护栏
│   │   └── imeQueue.ts                  # Canonicalization、UTF-16/CP 双向映射与 IME 硬锁队列
│   ├── store/
│   │   ├── frictionStore.ts             # 3 档摩擦模式与 FACT_DRIFT_BLOCKED 硬锁
│   │   └── workspaceStore.ts            # 大纲/实体/伏笔/Lint/Commit/冷启动状态（对齐 EXACT_ONLY/CONTEXT_REQUIRED/DISABLED）
│   └── components/
│       ├── TopBar.tsx                   # 顶部状态栏与模式切换
│       ├── LeftExplorer.tsx             # 左侧大纲树/设定集/伏笔账本
│       ├── BeatPreviewBar.tsx           # 两层实体预览条（必带 vs Top-8 自动候选）
│       ├── RightInspector.tsx           # 右侧 Commit/Lint/Shadow Buffer 检视器
│       └── ColdStartWizard.tsx          # 存量长篇 3 步冷启动向导
└── tests/
    └── frontend_unit.mjs                # 前端核心纯逻辑 Node 单元测试套件（9 项用例）
```

**已拍板 Agent 技术选型（方案 A）**：

- 纯 Rust 薄编排 crate `novel-agent`（不引入重型外部 Agent 框架）
- 内置 3 大协议族适配器：`OpenAI-Compat` / `Anthropic Messages` / `Google Gemini`
- `serde` + `schemars` + `jsonschema`：结构体即 Schema，运行时校验结构化输出
- `reqwest`（`rustls-tls`）+ `eventsource-stream` + `futures-util`：纯正文流式传输与 SSE 解析

---

## 2. 本地开发环境前置条件

| 依赖 | 最低版本要求 | 说明与检查命令 |
| :--- | :--- | :--- |
| **Rust 工具链** | **Rust 1.80+**（edition 2021） | 通过 `rustup` 安装：`rustup update stable && rustc --version && cargo --version` |
| **Node.js / npm** | **Node.js 20+** | `node -v && npm -v` |
| **Tauri v2 CLI** | `@tauri-apps/cli ^2.1.0` | 已包含在 `package.json` 的 `devDependencies` 中；执行 `npm install` 后可通过 `npx tauri --version` 验证 |
| **平台系统依赖** | 按操作系统安装 | 参照 Tauri v2 官方前提：<br>• **Linux (Debian/Ubuntu)**：`build-essential`、`pkg-config`、`libwebkit2gtk-4.1-dev`、`libssl-dev`、`libgtk-3-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`<br>• **macOS**：Xcode Command Line Tools（`xcode-select --install`）<br>• **Windows**：MSVC C++ Build Tools 与 WebView2 Runtime |

> **离线与密钥说明**：纯手打、大纲/Beat 维护、SQLite 迁移与本地单测完全无需 API Key；联调 BYOK 模型时，API Key 仅应通过 OS Keychain / 环境变量注入，**严禁**写入 `.nproj` 目录或提交到仓库。

---

## 3. 常用开发与运行命令

### 3.1 安装前端与 Tauri CLI 依赖

```bash
cd dcs-studio
npm install
```

### 3.2 运行 Rust 单元测试

```bash
# 运行整个 Workspace 的测试（novel-core / novel-agent / dcs-tauri）
cargo test

# 或按 crate 单独运行
cargo test -p novel-core
cargo test -p novel-agent
```

### 3.3 启动桌面端开发模式（Tauri v2）

```bash
# 启动 Vite 前端 + Tauri v2 桌面窗口
npm run tauri dev
```

### 3.4 仅启动/构建前端

```bash
# 仅启动 Vite 开发服务器
npm run dev

# TypeScript 类型检查 + 生产构建
npm run build
```

---

## 4. Sprint 2 自动化校验执行方式

Sprint 2（`v0.2.0-alpha.1`）基线验收通过以下命令组合执行：

```bash
# 1. 前端纯逻辑单元测试套件（9 项断言：Canonical、Unicode 代理对、IME 队列、边界护栏、FACT_DRIFT_BLOCKED、自动连贯模式、Top-8 实体预览、Undo 联动、气泡优先级）
node tests/frontend_unit.mjs

# 2. SQLite Schema 静态迁移校验（16 表 + 2 视图 + 1 FTS5，如环境已装 sqlite3）
sqlite3 :memory: < crates/novel-core/migrations/0001_v1_2_init.sql

# 3. Rust Workspace 全量单元测试（覆盖 CRUD/Split/Merge、DAG 级联/Pin 防火墙、Layer A Linter、FTS5、4 层 AC 扫描、Markdown 3-Way diff）
cargo test --workspace

# 4. Rust 编译检查（含所有 workspace 成员与 src-tauri IPC 接线）
cargo check --workspace --all-targets

# 5. 前端 TypeScript 类型检查与 Vite 打包构建
npm run build

# 6. 红线静态巡检：确保 task_role 白名单及代码/迁移中无 OUTLINER 泄露（期望无命中）
grep -rn "OUTLINER" crates/ src-tauri/ src/ || echo "OK: 未发现 OUTLINER"
```

### Sprint 2 验收对照清单（对齐设计文档 §6）

1. **数据库迁移与事务单测**：`0001_v1_2_init.sql` 正确创建 16 表 + 2 视图 + 1 FTS5，连接初始化强制执行 5 条 `PRAGMA`，并覆盖同 Beat 重抽复用/更换 `tx_id`（`[R2A-V12-P1-01]`）零 `UNIQUE` 冲突与无双倍 `INC/DEC`。
2. **Unicode 标量偏移与 Canonicalization**：覆盖 `\u200B/\uFEFF` 清洗、NFC 规范化及含 Emoji / Ext-B 生僻字的 Code Point 区间换算。
3. **跨端枚举与流式协议对齐**：前后端 `match_mode` 统一冻结为 `EXACT_ONLY | CONTEXT_REQUIRED | DISABLED`；Tauri流式 `Channel` 载荷统一为 `StreamBatch { seq, text, is_final }`。
4. **全量核心 IPC 接线**：`src-tauri/src/main.rs` 已注册 27 条命令（含 `split_beat`、`merge_beat`、`export_chapter_markdown`、`plan_chapter_markdown_import`、`rebuild_beat_fts`、`search_beats_fts`、`scan_beat_entities`、`run_layer_a_linter`、`suppress_lint_issue`、`propagate_dirty_cascade`、`resolve_pin_conflict`）。
5. **前端纯逻辑单测**：`node tests/frontend_unit.mjs` 9/9 全部通过。
6. **Agent 方案 A 基线**：确认 `novel-agent` 仅暴露白名单 `task_role`（`WRITER | EXTRACTOR | LINTER | POLISHER | RESEARCHER | HOOK_UTILITY`），3 大协议族适配器、`schemars`/`jsonschema` 校验与 `Post-Polish Guard` / Nonce 剥离可通过 `cargo test -p novel-agent`。
7. **桌面端联调**：在本地具备 Tauri v2 系统依赖的环境中可执行 `npm run tauri dev` 正常拉起窗口。

---

## 5. GitHub Actions 构建与软件内自动更新（Tauri v2 Updater）配置指南

本项目已集成桌面端 `tauri-plugin-updater` 与 `tauri-plugin-process`（仅桌面端启用），并内置 CI（`.github/workflows/ci.yml`）与三端四目标发布流水线（`.github/workflows/release.yml`）。

### 5.1 生成 Tauri 签名密钥对

```bash
cd dcs-studio
npm install
npx @tauri-apps/cli signer generate -w ~/.tauri/dcs-studio.key
```

执行后会生成两个文件：
- 私钥：`~/.tauri/dcs-studio.key`（**严禁提交到 Git 仓库**）
- 公钥：`~/.tauri/dcs-studio.key.pub`（需写入 `src-tauri/tauri.conf.json`）

> 若生成时设置了私钥密码，请妥善记录，下一步需要写入 GitHub Secret。

### 5.2 配置 GitHub Secrets

打开仓库 **Settings → Secrets and variables → Actions → New repository secret**，添加以下 Secret：

| Secret 名称 | 内容说明 |
| :--- | :--- |
| `TAURI_SIGNING_PRIVATE_KEY` | `~/.tauri/dcs-studio.key` 的完整文本内容 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成私钥时设置的密码（无密码可留空或省略） |

> `GITHUB_TOKEN` 由 GitHub Actions 自动提供，且 `.github/workflows/release.yml` 已声明 `permissions: contents: write`。

### 5.3 运行一键配置脚本更新仓库地址、公钥与版本号

```bash
# 查看脚本帮助
node scripts/configure_updater.mjs --help

# 一键写入 updater endpoints、pubkey，并同步 package.json / tauri.conf.json / Cargo.toml 版本号
node scripts/configure_updater.mjs \
  --repo <你的GitHub用户名或组织>/<仓库名> \
  --pubkey ~/.tauri/dcs-studio.key.pub \
  --bump 0.2.0
```

> 说明：`src-tauri/Cargo.toml` 使用 `version.workspace = true`，因此 `--bump` 会自动同步更新根 `Cargo.toml` 的 `[workspace.package].version`，保证三处版本号与 tag `v__VERSION__` 完全一致。

### 5.4 提交并打 Tag 触发三端四目标构建

```bash
git add src-tauri/tauri.conf.json package.json Cargo.toml
git commit -m "chore(release): configure updater and bump to v0.2.0"
git tag v0.2.0
git push origin main --tags
```

推送 `v*` tag 后，GitHub Actions 会自动并行构建以下 4 个目标：
- macOS Apple Silicon（`aarch64-apple-darwin`）
- macOS Intel（`x86_64-apple-darwin`）
- Linux（`ubuntu-22.04`）
- Windows（`windows-latest`）

并在打包前自动执行 `npx @tauri-apps/cli icon src-tauri/icons/icon.png` 生成全套图标、为安装包生成 `.sig` 签名文件及 `latest.json` 更新清单。

> 也可在 GitHub **Actions → Release → Run workflow** 中手动触发，并通过布尔参数 `release_draft`（默认 `true`）控制是否先创建为 Draft Release。

### 5.5 审阅并发布 Draft Release 触发软件内更新

1. 等待全部 4 个矩阵任务构建完成。
2. 前往仓库 **Releases** 页面，审阅自动创建的 Draft Release `Director-Crew Studio v0.2.0`。
3. 确认各平台安装包、`.sig` 签名文件与 `latest.json` 均已附件齐全。
4. 点击 **Publish release** 将其正式发布。
5. 已安装的旧版本客户端访问 `https://github.com/<owner>/<repo>/releases/latest/download/latest.json` 后，即可检测到新版本并完成校验、下载、安装与重启。

