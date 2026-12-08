# 语境词句录

语境词句录是一款面向中文使用者的开源语言学习软件，内置生活意大利语教材。无论是准备赴意大利，还是已经在当地生活或留学，都可以按要办的事选一节课，练习自己怎么开口、对方可能怎么回答，再用闪卡复习遇到的词句。

## 下载与安装

V0.2.0 是测试版。选择对应平台，在发布页的 **Assets** 中下载安装包。[下载 V0.2.0](https://github.com/minglinwang86/yujingcijulu/releases/tag/v0.2.0) · [查看所有版本](https://github.com/minglinwang86/yujingcijulu/releases)

| 平台 | 安装包 | 安装方式 |
| --- | --- | --- |
| Windows 11 | `study-app-windows.exe` | 双击 NSIS 安装包，按当前用户安装。轻量安装包使用 Win11 自带的 WebView2 Runtime，缺少时安装器会尝试联网下载引导程序，也可手动安装。[微软 WebView2 官方下载](https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download-section) |
| macOS | `study-app-macos.dmg` | V0.2.0 仅适用于 Apple 芯片的 Mac。首次安装请参阅下方的 macOS 试用说明。 |
| Linux | `study-app-linux.AppImage`、`study-app-linux.deb` | AppImage 执行 `chmod +x study-app-linux.AppImage` 后运行。Debian／Ubuntu 可用 `sudo apt install ./study-app-linux.deb` 安装。 |
| Android | `study-app-android-arm64.apk` | 在 ARM64 设备上打开 APK，按系统提示授权该文件来源安装。也可运行 `adb install study-app-android-arm64.apk`。 |

### macOS V0.2.0 试用说明

V0.2.0 的 DMG 尚未使用 Apple Developer ID 签名或通过 Apple 公证。通过浏览器下载后，macOS 可能提示应用「已损坏，无法打开」。请从项目的 GitHub 发布页下载，并核对磁盘映像的 SHA-256。若文件保存在「下载」目录，可在终端运行：

~~~bash
shasum -a 256 "$HOME/Downloads/study-app-macos.dmg"
~~~

V0.2.0 应得到 `37642fe316583a0eb3e649368059f477090971ebe1598ce0487123813ec9b33b`。校验一致后，打开 DMG，把「语境词句录」拖到「应用程序」，推出磁盘映像，再从「应用程序」尝试打开。若被拦截，可在 **系统设置 → 隐私与安全性** 中查看是否有该应用的「仍要打开」。如果按钮未出现或确认后仍无法打开，请在 Issues 附上 macOS 版本、芯片类型和提示截图。[Apple 安装指引](https://support.apple.com/zh-cn/102445) · [项目反馈](https://github.com/minglinwang86/yujingcijulu/issues)

## 内置意大利语教材

V0.2.0 的生活口语课程从 A1 练到 B1，含 **10 个板块、73 个课程单元、2,222 条意中对照例句**。课程从拼读和基础表达讲起，涵盖点单、收快递、购物、买票换乘、住宿、药店问药、邮寄居留材料和校园沟通。例句以日常能用上的简短口语为主，B1 单元也练习叙述经历、表达观点和委婉请求。**2,222 条例句均配有逐句拆解和离线音频**，可点读、跟读和查词。

![语境词句录精读界面，左侧是课程目录，中央是意中对照例句，底部是音频播放控件](docs/screenshots/reading-view.png)

| 场景 | 课内例句 | 中文 |
| --- | --- | --- |
| 餐厅分开结账 | *Conti separati, per favore.* | 麻烦分开结账。 |
| 在肉店提出具体要求 | *Avete delle sovracosce di pollo disossate e senza pelle?* | 有去骨去皮的鸡腿排吗？ |
| 办手续时听懂补件要求 | *Deve portare il documento che manca.* | 您得把缺的那份材料补交一下。 |

| 配套素材 | V0.2.0 收录内容 |
| --- | --- |
| 分级词本 | A1–B1 共 **704 词**，均有离线发音 |
| 高频短语 | **180 条**常用短语与固定搭配 |
| 离线词典 | **3,089 个词条**，均有中文释义和离线发音 |
| 语法书 | **32 章**，覆盖 A1–B2，可按语法点查找课程例句 |

### 教材是怎么做的

1. 先梳理在意大利日常生活中会遇到的沟通场景，再用 AI 参考公开教学资料，按场景编写意中对照例句和逐句拆解。语法部分参考了 Wikibooks 和 Treccani 等资料。
2. 用 Antigravity、Codex 和 Claude Code 分轮审校，检查意大利语说法是否自然、敬称和语气是否合适、中文译文和语法解释是否准确。
3. 用 Google Cloud Gemini 2.5 Flash TTS 为课程例句逐句生成意大利语朗读，再核对文本与配音的对应关系。词典还收录了 **856 条 Lingua Libre 真人发音**。[素材来源、许可与录音署名](assets-built/credits/README.md)

欢迎试用。如果哪句话听起来不自然，或还有想练的生活场景，可以在 GitHub 留下意见。[GitHub Issues](https://github.com/minglinwang86/yujingcijulu/issues)

## 六个学习视图

| 视图 | 可以做什么 |
| --- | --- |
| 词典 | 按词头、词形或中文释义查词，查看课程词典、添加笔记和收词。 |
| 课程库 | 按学习语言选课，导入课程 JSON，从场景目录进入精读。 |
| 精读跟读 | 按句组阅读双语内容，听原录音或系统朗读，逐句跟读、查词和看拆句。 |
| FSRS-6 闪卡 | 从课程句组、单词和学习本安排复习，根据四级评分更新复习间隔。 |
| 学习本 | 用生词本、金句本和分级词本收藏、整理和复习词句。 |
| A1–B2 语法书 | 按级别与分类阅读，记录章节进度和笔记，按语法标签查找课程例句。 |

## 文档

用标准 JSON 就能接入法语、西语、日语、英语等语种，无需编写应用代码。

- [用户上手手册](docs/USER_GUIDE.md)
- [多语种扩展包制作与导入规范 v1](docs/PACK_AUTHORING_GUIDE.md)
- [AI 学习素材包创作提示词](docs/AI_CONTENT_PACK_PROMPT.md)
- [课程、词典、语法书、词本和短语包 JSON Schema](schemas/)

## 本地开发与自编译

原生端使用 **Tauri 2、Rust FSRS-6 和 SQLite WAL**，在设备上保存学习进度。

安装 Rust stable、Node.js 24 和 npm。开发平台还需准备下表中的原生工具。[Tauri 2 开发环境](https://v2.tauri.app/start/prerequisites/)

| 平台 | 原生工具 |
| --- | --- |
| Windows | Visual Studio Build Tools 的「使用 C++ 的桌面开发」工作负载、Windows SDK 和 WebView2。Rust 使用 MSVC 工具链。 |
| macOS | 运行 `xcode-select --install` 安装 Xcode Command Line Tools。在目标架构的 Mac 上构建 DMG。 |
| Debian／Ubuntu | 安装 `build-essential libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf xdg-utils`。 |
| Android | 安装 Android SDK Command-line Tools、Platform 37.0、Build Tools 36.0.0、NDK 29.0.14206865 和 JDK 21。配置 `JAVA_HOME`、`ANDROID_HOME` 和指向具体 NDK 版本目录的 `NDK_HOME`，将 SDK 的 command-line tools、platform-tools 及 JDK 的 `bin` 加到 `PATH`。 |

从仓库根目录运行：

~~~bash
npm --prefix ui ci
npm --prefix ui run typecheck
cargo test --locked
npx --yes --package=@tauri-apps/cli@2.13.0 -- tauri dev
~~~

桌面发布以 Tauri 的资源映射为准。保留仓库自带的四个 JSON 资源目录。若上一级已有完整的 `app/audio`，直接使用。独立检出时，可以将自带的录音归档解压到 `../app`，使 `../app/audio` 与 Tauri 配置一致。

~~~bash
mkdir -p ../app
tar -xzf src-tauri/assets/android-audio.tar.gz -C ../app
~~~

PowerShell 可用 `New-Item -ItemType Directory -Force ../app` 创建目标目录，同样使用 `tar` 解压。按当前系统运行其中一条构建命令，安装包位于 `target/release/bundle/`。

~~~bash
# Windows
npx --yes --package=@tauri-apps/cli@2.13.0 -- tauri build --bundles nsis -- --locked
# macOS
npx --yes --package=@tauri-apps/cli@2.13.0 -- tauri build --bundles app,dmg -- --locked
# Linux
npx --yes --package=@tauri-apps/cli@2.13.0 -- tauri build --bundles deb,appimage -- --locked
~~~

Android 的 `ANDROID_HOME` 指向 SDK 根目录。Windows PowerShell 示例可按实际路径设置 `$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"` 和 `$env:NDK_HOME = Join-Path $env:ANDROID_HOME 'ndk/29.0.14206865'`。在 Bash 中可用 `export NDK_HOME="$ANDROID_HOME/ndk/29.0.14206865"`。`JAVA_HOME` 指向 JDK 根目录。

~~~bash
sdkmanager "platforms;android-37.0" "build-tools;36.0.0" "ndk;29.0.14206865"
rustup target add aarch64-linux-android
tauri_cli_dir="$(mktemp -d)"
npm install --prefix "$tauri_cli_dir" --no-save @tauri-apps/cli@2.13.0
tauri_cli="$tauri_cli_dir/node_modules/@tauri-apps/cli/tauri.js"
node "$tauri_cli" android init --ci --skip-targets-install
node src-tauri/prepare-android.mjs
~~~

PowerShell 可将 `$tauri_cli_dir` 设置为临时目录，并用 `Join-Path $tauri_cli_dir 'node_modules/@tauri-apps/cli/tauri.js'` 设置 `$tauri_cli`。Windows 检出路径含中文等非 ASCII 字符时，在生成的 `src-tauri/gen/android/gradle.properties` 中设置 `android.overridePathCheck=true`。运行下列命令生成可侧载的调试 APK，产物位于 `src-tauri/gen/android/app/build/outputs/apk/`。发布版可按 CI 中的 `zipalign` 和 `apksigner` 步骤签名。[Tauri Android 签名文档](https://v2.tauri.app/distribute/sign/android/)

~~~bash
node "$tauri_cli" android build --apk --debug --target aarch64 --split-per-abi
~~~

## GitHub 发布

推送 `v*` 标签，例如 `v0.2.0`，可触发四端构建。也可在 **Actions → Tauri release builds → Run workflow** 手动运行。取消勾选 `publish_release` 时，安装包仅保存在该次 Actions 运行的 Artifacts。开启发布时，从分支运行会创建 `v<应用版本>-manual.<运行 ID>` 预发布，选择已有标签时使用对应版本。五个安装包全部就绪后才发布，同一版本重跑会更新同名附件。[发布流水线](.github/workflows/release.yml)

macOS 可在 Actions Secrets 中配置 `APPLE_CERTIFICATE`（Base64 格式的 Developer ID Application `.p12`）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_API_KEY`（App Store Connect Key ID）、`APPLE_API_ISSUER` 和 `APPLE_API_PRIVATE_KEY`（`.p8` 内容）。配置后，流水线会检查应用和 DMG 的签名与公证。五项均缺省时，Apple 芯片版应用使用临时签名，发布附件为 `study-app-macos-adhoc.dmg`。[Tauri macOS 签名](https://v2.tauri.app/distribute/sign/macos/)

正式标签需配置 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS` 和 `ANDROID_KEY_PASSWORD` 四项仓库 Actions Secrets。沿用同一签名可覆盖升级。可在 Actions Variables 配置 `STUDY_ANDROID_CERT_SHA256` 来核对 APK 签名证书。分支手动构建在四项 Secrets 全部缺省时可使用临时签名，用于首次安装测试。

四端都打包预检后的同一份音频归档，归档顶部为 `audio/`。可通过 Actions Variables `STUDY_AUDIO_ARCHIVE_URL` 与 `STUDY_AUDIO_ARCHIVE_SHA256` 指定经过 SHA-256 校验的替代归档。正式标签要求归档覆盖内置素材 JSON 引用的全部录音。

## 版权与联系

Copyright © 2026 Minglin Wang。联系作者请写信至 [minglinwang86@gmail.com](mailto:minglinwang86@gmail.com)。

项目源代码采用 **MIT** 许可证。课程、词典、语法及录音按各素材及其第三方来源的许可使用。[MIT 许可证](LICENSE) · [素材许可与逐条录音署名](assets-built/credits/README.md)

## 边界与限制说明

- 默认录音归档覆盖内置素材的全部 5,340 个录音引用。内置意中词典的 3,089 个词条均有离线发音。外部内容包缺录音时，应用可尝试系统朗读。
- Windows Authenticode 签名依赖该平台的发布证书与配置。
