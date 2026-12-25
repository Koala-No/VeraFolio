# 升级到 VeraFolio · 知隅

[项目首页](../README.md) · [版本与下载](releases/README.md) · [导出所选空间](v0.3-study-guide.md#transfer)

## 从 v0.3.0 升级

这次需要先[下载 v0.6.0](releases/v0.6.0.md)。Windows 沿用原来的安装版或 MSI，免安装版请退出后替换原来的程序。Android 直接打开新 APK，Linux 安装新版同名包。保留应用数据即可继续用原来的空间。

之后，正式版联网时会检查 GitHub Releases。在窗口底部点「下载并安装」，知隅会选择匹配的包，验证签名和文件完整性，再启动安装。点「跳过」只会略过当前版本。「设置 → 关于」可以随时重新检查。

<details>
<summary>更新会装在哪里？</summary>

- Windows 安装版和 MSI 使用正在运行的程序所在目录。免安装版在同一目录替换并重启，旧文件保留为带版本号的 .bak。若同一台机器分别安装了 MSI 和安装版，安装版会暂停自动更新，避免误卸载另一份程序。
- Linux 的 .deb 由系统包管理器升级，程序仍在 `/usr/bin/verafolio`。可能需要输入系统密码。没有 pkexec 时会尝试打开桌面安装器。
- Android 沿用原应用的包名和签名。首次可能需要允许知隅安装应用，返回后由系统提示确认。
- 网页版会优先启用当前站点已经部署的新版本。站点还没升级时，点「更新网页版」会下载部署包。由站点维护者解压到原 HTTPS 网站根目录，保留域名、协议和端口。浏览器中的资料仍归原站点。

</details>

## 从更早的版本切换到 v0.3 系列

从 [v0.1.0](releases/v0.1.0.md) 升级时，学习记录仍在旧服务端。先按[升级已有 Hub](#升级已有-hub)备份数据库并保留原连接。

已使用本地独立模式的设备，请先导出完整归档，保留原件。错题排期、任务、段落修订和时间笔记有新的同步记录。使用这些功能前，将参与同步的设备和自托管同步中心升级到同一版本。回退时从升级前的副本恢复，避免旧版读取新记录。归档里包含原文和学习记录，请保存在私人目录。

## 保留本机资料

- **Web** 使用原浏览器配置和同一来源，协议、主机名和端口都要一致。关闭旧标签页再打开新版。更换来源或设备前，在原独立工作台的「同步」中导出全部空间。归档未加密，密钥、设备偏好和本机目录授权需单独设置。
- **Windows 和 Android** 保留应用数据，使用原用户安装更新。Android 正式版需沿用发布证书。不要卸载、清除数据或手动改名 SQLite 文件。新版会在原位置打开旧库，保留恢复日志、笔迹、媒体、目录关联、设备标识和同步历史。v0.1.0 客户端的服务端学习记录仍在原 Hub，更新后请连接同一服务。
- **中断或冲突** 先关闭旧版，再重试。如果同一位置有新旧两个数据库，打开操作会停止。分别保留两个完整副本、数据库日志和同目录下的 `blobs` 附件目录，在隔离配置中逐一确认空间、附件和最近作答，确认原位置只留目标库后再打开。不要以空库覆盖旧库。
- **离线备份** 可直接导入旧版 ZIP。两代格式共用 SHA-256 校验与空间冲突确认。先核对目标空间，再确认合并。远端同步仍沿用原事件和文件摘要。恢复后，先检查最近一次提交和一份带图资料，再同步其他设备。

删除资料后，本机和收到删除记录的 Hub 会清理对应正文和不再共用的附件。WebDAV 和 S3 只追加同步记录，已上传的历史分段、附件和此前导出的备份仍可能包含原文。若需彻底移除这些副本，请在各设备同步删除后核对备份和存储服务的版本保留设置。

## 升级已有 Hub

1. 备份 PostgreSQL，记录原 Compose 项目名、卷名、数据库名和角色名。原数据库仍在运行时直接沿用连接，无需另建实例。使用 Compose 重新启动时，设置 `COMPOSE_PROJECT_NAME` 为原项目名，确认原卷为 `<原项目名>_study`。不要删除卷或对同一卷同时启动两个数据库进程。
2. 在本机私有配置或部署平台中，把 `OPENMIND_*` 的前缀改为 `VERAFOLIO_*`，保留各项的值，尤其是完整的 `VERAFOLIO_DATABASE_URL`。保留原主机、端口、角色、密码和库名。Compose 设置 `VERAFOLIO_DB_USER`、`VERAFOLIO_DB_NAME` 为原值，旧版默认均为 `openmind`。沿用端口和密码，将它们分别配置到 `VERAFOLIO_DB_PORT`、`VERAFOLIO_DB_PASSWORD`。不要打印连接串或把密钥写入仓库。
3. 将单用户令牌变量 `ACCESS_TOKEN` 改为 `VERAFOLIO_ACCESS_TOKEN`，值不变。为防升级时失去访问控制，旧令牌变量仍有效，新变量非空时优先。使用 `uv sync --locked` 更新依赖，启动命令改为 `uv run --locked python -m verafolio`。旧脚本中的包导入也改为 `verafolio`。
4. 使用原浏览器来源和服务地址验证授权、旧空间及最近一次作答。若出现空列表，先停写并核对原连接与卷名。Qdrant 继续连接原端点。若同一空间的同一版本出现两个集合，请先分别备份，确认保留的版本后再重试。

## 兼容标识清单

以下路径均相对于仓库根目录。测试中的旧值用于模拟升级。删除这些样例会让相应的兼容性回归失去覆盖。

| 保留项 | 实现与验证位置 | 移除后的影响 |
|---|---|---|
| `local.openmind.workbench` | `web/src-tauri/tauri.conf.json`、`web/src-tauri/gen/android/app/build.gradle.kts`、同一模块的 `src/main/java/local/openmind/workbench/MainActivity.kt` | Tauri CLI 按包名定位 Android 入口，缺少对应目录会阻止构建。更换应用标识还会中断 Android 原位升级并改变 Windows 应用数据目录。 |
| `openmind.db`、旧 IndexedDB 配置名、旧偏好与主题键 | `web/src-tauri/src/lib.rs`、`web/src/persistence.ts`、`web/public/appearance.js`。验证见 `web/src-tauri/tests/native_vault.rs` 和 `web/tests/standalone-migration.spec.ts` | 旧 SQLite、OPFS、IndexedDB、草稿、连接、会话令牌、主题和语言将无法按原位置读取。 |
| `.openmind.zip` 中的 `openmind-1` | `web/src/workspaceZip.ts`、`web/tests/standaloneArchive.spec.ts` | 旧版归档无法导入。 |
| `openmind_` 集合前缀 | `verafolio/vectors.py`、`web/src/vectorStores.ts`、`tests/test_tutor.py`、`web/tests/standalone-retrieval.spec.ts` | 已发布的旧向量索引无法检索或清理。 |
| `openmind-` 图示代码块 | `verafolio/study.py`、`web/src/study.ts`、`web/src/markdown.ts`、`tests/test_study.py`、`web/tests/standalone-study.spec.ts`、`web/tests/standalone-outputs.spec.ts`、`web/tests/standalone-recall.spec.ts` | 历史讲义和回答的图示会被当成普通文字。重写原文会改变引用位置和指纹。 |
| 本文及[迁移验收记录](../.scratch/v0.2-full-platform-upgrade/issues/22-verafolio-project-migration.md) | 本文对照旧配置、旧库名和兼容标识，验收记录保留旧包名与旧备份扩展名。 | 现有部署者无法据此核对数据卷、安装身份和备份来源。 |
