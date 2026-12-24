# Apple 构建与分发

在 Mac 上使用 [构建脚本](../scripts/apple.sh)，或由 [Apple clients 工作流](../.github/workflows/apple.yml)在独立的 macOS runner 上执行。Windows 和 Linux 可以核对配置与更新清单，编译和签名需要 Xcode。以下是当前项目的部署下限，旧系统未验收。

| 目标 | 适用设备 | 产物与用途 |
| --- | --- | --- |
| `macos-check` | macOS 15 及以上，Apple Silicon 和 Intel | `*_universal-unsigned.dmg`，仅核对构建、架构和磁盘映像。系统可能拒绝打开。 |
| `ios-check` | Apple Silicon Mac 上的 iOS 18 及以上模拟器 | `*_ios-simulator-arm64-unsigned.app.zip`，解压得到模拟器应用，不能安装到 iPhone。 |
| `macos` | macOS 15 及以上，Apple Silicon 和 Intel | `VeraFolio_<版本>_universal.dmg`，需 Developer ID 签名、Apple 公证和 Gatekeeper 验证。 |
| `ios` | iOS 18 及以上真机 | `VeraFolio_<版本>_ios-<构建号>.ipa`，交给 App Store Connect 后通过 TestFlight 或 App Store 分发。 |

## 不使用签名凭据进行验证

推送至 `codex/study-workbench-apple` 分支只运行两个 `-check` 任务。工作流进入默认分支后，也可从 Actions 的 Apple clients 页面手动选择 `verification`。产物及 SHA-256 保留 7 天。工作流没有写入仓库或发布 Release 的权限。

本地先按 [Tauri 前置条件](https://v2.tauri.app/start/prerequisites/)安装完整 Xcode、iOS 模拟器运行时、Rust 稳定版和 rustup，使用 Node.js 24 与 `web/package.json` 指定的 pnpm。在仓库根目录按目标运行。

```bash
pnpm --dir web install --frozen-lockfile
bash scripts/apple.sh macos-check

brew install xcodegen cocoapods
bash scripts/apple.sh ios-check
```

脚本将产物放在 `web/src-tauri/target/apple-artifacts/<目标>/`。首次构建 iOS 时通过 `tauri ios init` 生成 `web/src-tauri/gen/apple/`。该目录不入库。脚本从项目的 SVG 生成 [iOS 原生图标](https://v2.tauri.app/develop/icons/)并复制到 Xcode 资源目录。构建参数依据项目锁定的 [Tauri CLI 2.13.1](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.13.1/crates/tauri-cli/src/mobile/ios/build.rs)。

在模拟器中启动一个 iPhone，解压 `ios-check` 产物后，将其中的 `.app` 拖到模拟器。核对进入学习空间、导入讲义、断网作答、重启恢复、导出归档，以及设置页中的更新方式。客户端沿用本机 SQLite、应用私有附件目录和系统文件选择器。链接本机文件夹的功能仍限 Windows。

## 签名与交付

工作流只在默认发布分支 `main` 上接受手动签名任务。不要将私钥、证书、描述文件或口令提交到仓库。GitHub Secrets 中的 Base64 值应为完整文件编码，可用 `openssl base64 -A -in 文件` 生成。签名任务只保留候选包，不会提交审核或上传到 GitHub Releases。

### macOS

1. 取得 [Developer ID Application 证书](https://v2.tauri.app/distribute/sign/macos/)和 App Store Connect 团队 API 密钥。工作流需要 `APPLE_CERTIFICATE`（含私钥的 p12，Base64）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_API_ISSUER`、`APPLE_API_KEY`（密钥 ID）和 `APPLE_API_KEY_BASE64`（p8 文件的 Base64）。
2. 手动选择 `macos`。本地可使用钥匙串中的证书，设置相同的签名身份、Issuer ID、密钥 ID 及指向 p8 文件的 `APPLE_API_KEY_PATH`，运行 `bash scripts/apple.sh macos`。Tauri 签名应用与磁盘映像并公证应用。脚本再向 Apple 提交磁盘映像公证、附加票据并执行 [Gatekeeper 评估](https://developer.apple.com/forums/thread/130560)。
3. 在另一台 Mac 验证安装、首次启动与覆盖更新，保留原学习空间。验收后仅把最终 DMG 加入[更新清单签名流程](development.md#release)。安装时知隅先核对清单签名、版本、文件名、大小与 SHA-256，再经系统评估打开 DMG。退出应用，将新版本拖入“应用程序”确认替换。

### iOS

1. 在 Apple Developer 账户注册项目的 Bundle ID `local.openmind.workbench`，建立匹配的 App Store Connect 应用记录。准备 [Apple Distribution 证书和描述文件](https://v2.tauri.app/distribute/sign/ios/)。工作流需要 `APPLE_DEVELOPMENT_TEAM`、`IOS_CERTIFICATE`（含私钥的 p12，Base64）、`IOS_CERTIFICATE_PASSWORD` 和 `IOS_MOBILE_PROVISION`（App Store 描述文件，Base64）。
2. 手动选择 `ios`。构建号取工作流运行序号。若同一版本已用过该构建号，请发起新运行，重跑旧任务不会改变序号。本地使用已配置证书和描述文件的 Xcode，设置 `APPLE_DEVELOPMENT_TEAM` 和递增的 `APPLE_BUILD_NUMBER`（1 到 9999），运行 `bash scripts/apple.sh ios`。
3. 使用 [App Store Connect](https://v2.tauri.app/distribute/app-store/) 上传已签名的 IPA，完成合规信息和审核。用 [TestFlight](https://developer.apple.com/testflight/) 邀请真机用户验证，正式版再通过 App Store 分发。应用内不检查 GitHub 安装包，也不尝试安装 IPA。
