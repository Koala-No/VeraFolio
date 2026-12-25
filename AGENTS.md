# VeraFolio · 知隅

Subject-agnostic adaptive learning workbench (Web, Windows, Linux, macOS, Android, and iOS) grounded in personal study materials, standalone local-first storage, conflict-free cross-device sync, and deterministic mastery replay. Exam specializations (such as 11408 and National Civil Service) mount strictly as pluggable **DomainPack** bundles without altering the subject-agnostic core.

## 先完成，再完美

先把用户要求的完整主流程跑通做顺，验证关键风险，达到验收标准就交付。后续根据实际使用和反馈改进细节，避免让局部打磨拖延交付。严禁往用户界面投射防御性锁死逻辑：流式回复期间保持输入框可编辑；未配置模型或环境的操作点击时直接给出配置引导，不静默置灰失灵；不堆砌免责提示语和重复授权弹窗；绝不用字频、首尾片段等机械模板题充当掌握度测验。

## README 与版本发布

- 新写或重构 README、GitHub Releases 说明和下载页时，使用 [`beautify-github-readme`](https://github.com/oil-oil/beautify-github-readme)。先读对应版本的代码、界面与实际附件。用中文说明适合谁、能做什么和如何开始，用真实示例或截图展示结果。命令、链接和关键限制保留为可复制的文字。
- 项目首页保留当前推荐下载和最短上手路径，历史版本与独立资料包收进[发布目录](docs/releases/README.md)。发布说明以该版本为准，核对附件名、校验值、依赖与迁移提示。GitHub Releases 的正文使用绝对链接，与 `docs/releases/` 对应文件保持一致。更新文案时保留原标签、文件、签名和发布日期。
- 修复验收后，补丁版可直接递增末位版本号。同步 Web、Tauri、Cargo、Python 和对应锁文件，保持 Android 版本码递增。正式发布按[打包和签名流程](docs/development.md#release)生成更新清单，只上传通过验收的包。私钥和口令留在仓库外。
- 按改动检查链接、锚点、图片替代文字和窄屏排版。修改视觉素材时预览 GitHub 页宽和手机宽度，运行技能中的 `scripts/audit_readme.py`。沿用下方的增量测试约定。

## Stack & Toolchains

- **Backend (Optional Sync & Heavy-Compute Hub)**: Python `3.12` managed via `uv` (`FastAPI`, `Pydantic v2`, `LangGraph`, `SQLAlchemy 2.0 async`, `psycopg3`, `PyMuPDF`, `python-docx`, `python-pptx`, `openpyxl`, `jieba`).
- **Frontend & Standalone Multi-platform**: `pnpm`, `React 19`, `TypeScript`, `Vite`, `Tailwind CSS v4`, packaged for Windows, Linux, macOS, Android, and iOS via `Tauri v2` (`@tauri-apps/plugin-sql` native SQLite + Tauri FS on native clients; `window-vibrancy` native Mica/Acrylic/Vibrancy desktop backdrop; OPFS/IndexedDB `wa-sqlite` on Web).
- **Storage & Vector Ports**: Authoritative relational storage (`LocalVault` SQLite on standalone clients; `PostgreSQL 17` in hub deployments) paired with selectable `VectorStorePort` (`LocalSqliteVec`, `pgvector`, `Qdrant` HTTP) and `EmbedderPort` (zero-config local lexical-vector fallback + OpenAI-compatible Embedding APIs).
- **Sync**: HLC-ordered append-only **SyncEnvelope** event log + `SHA-256` content-addressed blobs over `FastApiSyncAdapter`, serverless `WebDavS3SyncAdapter` (Jianguoyun WebDAV / Nextcloud / Cloudflare R2), and `.verafolio.zip` archives.
- **Verification & Code Traces**: Isolated `--network=none` Docker container runner (`SymPy` / Python / C / C++) for deterministic `VariantQuestion` verification and **ExecutionTraceDiagram** state snapshots.

## 测试范围

- 默认只做增量测试。只有用户明确要求时才做全量测试，禁止拆成多批变相跑全套。此约定同样适用于并行任务、合并验收和发布。
- 先判断这次改动可能破坏什么，优先验证核心流程和数据、权限、兼容性方面的高风险问题。选择能覆盖关键风险的最少用例。局部核对足够时，不启动构建或端到端测试。
- 复用本轮及其他智能体已有的有效结果。合并后只补查冲突和新增交互。相同逻辑选代表性场景，按实际差异增加平台、尺寸、语言或主题，避免遍历组合。
- 关键风险已覆盖就停止。只有相关代码或环境变化、出现失败或发现具体覆盖缺口时，才针对该问题复测或扩大范围。不要为凑数量、刷覆盖率或重复确认而加测。

## Architecture: Deep Modules & Pre-agreed Test Seams

Build **deep modules** (small interface, substantial hidden implementation). Write tests **only** across these five pre-agreed seams, never against private helpers or pass-through layers:

1. **`LearningLedger` & `SyncEngine`** (*Seam 1: pure in-process domain interface in both Python and TypeScript*): parses `BatchAnswerSheet` input, grades objective items idempotently, folds `Attempt`, `Dispute`, and `ActiveConvention` records to derive `MasteryState`, plans `RemediationQueue` and `SprintOverlay`, selects mistake-driven `FlashcardDeck` candidates, evaluates `ProactiveBrief` triggers, and merges HLC `SyncEnvelope` streams deterministically. Guarded by a shared cross-language golden JSON fixture suite. Zero I/O.
2. **`KnowledgeVault` & `LocalVault`** (*Seam 2: storage & retrieval module interface*): ingests `.pdf`, `.docx`, `.pptx`, `.xlsx`, `.md`, `.txt`, `.epub`, `.xmind`/`.mm`/`.opml`, and images (`VisualExtractorPort`), extracts `SHA-256` embedded figures, enforces `Space` isolation with cascade purge (`T08`) and `ExcludedPage`/unit hard filters (`T01`), manages `VectorStorePort`/`EmbedderPort` versioned fingerprints and `WorkspaceManifest`, syncs linked local folders and recursive nested question-bank directories, loads `DomainPack` manifests (`SKILL.md` + `ExamQuestionBank` adapters), and persists `InkLayer`/`Scratchpad` strokes and three-layer `LearnerMemory` (`L1/L2/L3`).
3. **`VerificationSandbox`** (*Seam 3: sandbox port interface*): verifies candidate `VariantQuestion` and `GeneratedQuiz` answer keys (`DockerSandboxAdapter` in production, restricted local/fake adapter in fast tests) and extracts bounded step-by-step heap/stack snapshots for **ExecutionTraceDiagram**.
4. **`TutorWorkflow` & `SyncHub`** (*Seam 4: FastAPI HTTP and SSE endpoints + WebDAV/S3 sync contract*): orchestrates LangGraph sessions, `SKILL.md` and mode-specific structured prompt routing, `MicroTutorThread` anchored follow-ups, destination-level `OutboundConsent` confirmed when saving or switching external providers (with inspectable payload scope, without blocking every follow-up behind repetitive pre-send walls), `StudySummary` / `GeneratedQuiz` / `.apkg` `FlashcardDeck` generation, middleware probe-before-save & `ReadinessMatrix` one-click setup, delta `SyncEnvelope` push/pull + blob dedup, and `T01` to `T08` golden evaluation.
5. **`WorkbenchUI`** (*Seam 5: Playwright E2E at `1440x900` desktop 3-pane and `360x800` mobile single-column*): verifies 100% standalone zero-server study loop, explicit multi-route URL history (`/` Home, `/chat/$chatId`, `/spaces`, `/sources`, `/space/$spaceId`, `/space/$spaceId/doc/$docId`, `/space/$spaceId/tools`, `/space/$spaceId/tools/$tool`) with 1:1 `pushState` back behavior and an always-clickable top-left VeraFolio brand link to `/`, full-cover Settings and Readiness view, UI localization (`zh-CN`/`en-US`) independent of model output and original content, live upload stage progress, `PointerEvents` stylus `InkLayer` & `Scratchpad`, `InteractiveWidget` & `ExecutionTraceDiagram` steppers, `DomainPack` views, and dismissible `ProactiveBrief` cards. Dropdowns, searchable pickers, scope selectors, and the avatar menu use custom rounded floating `Popover` / `Combobox` overlays (never bare native `<select>` or layout-shifting inline push-down bars), while primary study actions remain in normal layout flow without persistent floating action buttons covering reading text.

## Coding Discipline: Ponytail (Full Mode)

Write all code under **Ponytail (`full`)** rules alongside deep-module boundaries:

- **Smallest complete change**: solve the full requirement with minimal new code. Omit single-implementation interfaces, pass-through wrappers, unused config, and speculative `"for later"` hooks.
- **Reuse platform & stdlib first**: do not add a dependency for work a few clear standard lines handle (for example, stdlib `zipfile`/`sqlite3`/`xml.etree` for `.epub`, `.xmind`, `.mm`, `.opml`, and Anki `.apkg` packaging).
- **Comments**: write one-line *why* comments only when code cannot show intent. Tag every deliberate deferral with `shortcut: <the limit>, <when to upgrade>` so `/ponytail-debt` can harvest it.
- **Checks & guardrails**: pair every non-trivial branch, parser, or state transition with a focused test at its pre-agreed seam. Never cut boundary validation, data-loss prevention, security, or accessibility (`360px` readability, text-paired status badges, keyboard operation).
- **Prose hygiene**: keep all repository Markdown docs, UI copy, and lecture templates free of em-dashes and AI hype filler words, including every term in [the exclusion list](docs/agents/prose-exclusions.txt).

## Context Pointers

- Product requirements, acceptance script (`T01` to `T08`), and quality baselines: read `docs/product-requirements.md` and `.scratch/v0.2-full-platform-upgrade/spec.md`.
- For the third version, see [.scratch/v0.3-study-workbench/spec.md](.scratch/v0.3-study-workbench/spec.md). Use [DESIGN.md](DESIGN.md) for VeraFolio and [Aesthetics/README.md](Aesthetics/README.md) for reusable visual examples. Keep the design notebook self-contained and distinguish confirmed preferences from product decisions.
- Domain vocabulary and architecture trade-offs: read `GLOSSARY.md` before naming identifiers or tests, and check `docs/adr/` (`0001` through `0007`) before changing cross-platform, sync, RAG, visual, or mastery-state architecture.

## Agent skills

### Issue tracker

Issues and specs are tracked as local markdown files under `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role triage label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context domain model (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
