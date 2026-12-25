# VeraFolio · 知隅

**[在线体验 Web 版](https://koala-no.github.io/VeraFolio/)**（90 秒 408 样章，无需注册和 API Key） · **[下载桌面 / 移动端安装包](#downloads)**

答对了，也能打个问号。知隅把讲义、手写批注和练习放在本机。选了 B 却拿不准，就交一份 `B?`。第二天打开复习计划，这道蒙对的题还在。

<picture>
  <source media="(max-width: 540px)" srcset="docs/assets/v05/glass-360.png" />
  <img src="docs/assets/v05/glass-1440.png" alt="玻璃主题首页，点击体验 408 样章进入循环队列练习" />
</picture>

[浅色首页](docs/assets/v05/light-1440.png) · [手机首页](docs/assets/v05/light-360.png) · [架构与基准](#evidence) · [开发与部署](docs/development.md)

<a id="lesson"></a>
## 90 秒试做一道循环队列题

1. 首页点「体验 408 样章」。数组长度为 8，`front = 6`，`rear = 1`。队尾指向下一写入位，队里有几个元素？
2. 选 **B（3）**，点「不确定」。批量作答栏会出现 `B?`。确认交卷，逐题回顾显示「答对（不确定）」。

<picture>
  <source media="(max-width: 540px)" srcset="docs/assets/v05/sample-quiz-360.png" />
  <img src="docs/assets/v05/sample-quiz-1440.png" alt="408 循环队列选中 B 并标记不确定" />
</picture>

3. 看回绕图。从下标 6 走到 7，再回到 0，下标 1 留给下次写入。算式是 `(1 − 6 + 8) % 8 = 3`。
4. 点「补弱 · 循环队列」，独立做对两道变式。回到逐题回顾，展开两次独立正确记录。次日再从首页「今日待复习」进入，先自己算一遍。

<picture>
  <source media="(max-width: 540px)" srcset="docs/assets/v05/sample-explanation-360.png" />
  <img src="docs/assets/v05/sample-explanation-1440.png" alt="逐题回顾用蓝色标出占用的下标 6、7、0 和跨过数组末尾的路径" />
</picture>

[手机回绕图](docs/assets/v05/sample-explanation-360.png) · [次日复习入口](docs/assets/v05/next-day-1440.png) · [手机复习入口](docs/assets/v05/next-day-360.png)

<details>
<summary>调整语言和模型服务</summary>

在「设置 → 通用」里搜索选项，分别选择界面语言和模型输出语言。

<picture>
  <source media="(max-width: 540px)" srcset="docs/assets/v05/picker-360.png" />
  <img src="docs/assets/v05/picker-1440.png" alt="圆角下拉框内可搜索模型输出语言" />
</picture>

在「模型与检索」里为课程和个人账号分别保存服务，点卡片上的「切换使用」。图中用本地模拟服务演示双账号。

<picture>
  <source media="(max-width: 540px)" srcset="docs/assets/v05/models-360.png" />
  <img src="docs/assets/v05/models-1440.png" alt="两个模型服务卡片分别显示当前使用和切换使用" />
</picture>

</details>

<a id="evidence"></a>
## 架构亮点与实测基准

Web 在浏览器里用 wa-sqlite 保存资料，原生端用 SQLite。学习进度由 LearningLedger 回放事件生成。需要跨端同步或服务端验算时，可接入 FastAPI 与 PostgreSQL。

| 路径 | 观测结果 |
| --- | --- |
| [HLC 同步](docs/performance-benchmark.md) | 按混合逻辑时钟排序，[首份完整交卷](web/tests/sync.test.ts)胜出，迟到草稿无法覆盖。8/8 副本收敛，进程内合并 282,833 条输入/秒。 |
| [千页资料旁保存单题草稿](docs/draft-benchmark.md) | P95 **3059.4ms → 12.5ms**。从整空间读写改成只读会话与草稿专用写入，每组 40 次。 |
| [100 条 RAG 查询](docs/retrieval-evaluation.md) | 90 条正例，基线到 RRF + 11408 重排的 Hit@1 **72 → 84**，MRR@5 **0.8222 → 0.9639**。10 条库外问题中，误检 **2 → 7**。 |
| [LangGraph 验算](docs/agent-workflow.md) | 确定性假模型的 4 个中英文变式场景，首轮通过 2/4，首轮失败后自修复通过 **1/2（50%）**，另 1 个耗尽两次修复后转人工。 |
| [后端压测](docs/performance-benchmark.md) | 1000 页合成 PDF 导入 26.42 秒，Python RSS 峰值 425.77 MiB。8 并发检索 P95 364.77 ms。 |

## 换成自己的讲义

如果一道力学题怎么算都差一个负号，我会先把讲义里的受力图放大，在旁边的草稿纸上重新画一遍。有时只是把一个箭头看反了。手头有录课视频和字幕的话，还能搜到老师讲这张图的那句话，点一下就能重听。

到了考前，「学习工具」里可以按章节组卷，把错题和拿不准的题做成 Anki 闪卡，也能把带出处的笔记整理成双人复习播客脚本。

[阅读与笔记](docs/v0.3-study-guide.md#reading) · [交互图示与代码执行轨迹](docs/interactive-widgets.md) · [音视频、播客与论文](docs/v0.3-study-guide.md#sources)

<details>
<summary>能导入哪些资料？</summary>

支持 PDF、DOCX、PPTX、XLSX、Markdown、EPUB、XMind、MM、OPML、PNG、JPEG 和 WebP。扫描页可以在本机做中英文 OCR。闪卡可以导出为 Anki `.apkg` 或 TSV，复习计划可以导出为 `.ics` 日历。

如果教材后面附着答案，可以把这些页排除在学习范围外。独立模式会隐藏相关试题，恢复页面后能再看作答。服务端空间会清除对应题目内容，交过卷的题会显示「题源已删除」。

</details>

<a id="downloads"></a>
## 下载 v0.5.0

装好就能读讲义、做题和复习，不用注册账号，也不用配模型。已有学习记录可以先看[升级指南](docs/migration.md)。

| 平台 | 下载 |
| --- | --- |
| Windows x64 | [安装版](https://github.com/Koala-No/VeraFolio/releases/download/v0.5.0/VeraFolio_0.5.0_x64-setup.exe)（推荐） · [MSI](https://github.com/Koala-No/VeraFolio/releases/download/v0.5.0/VeraFolio_0.5.0_x64_en-US.msi) · [免安装版](https://github.com/Koala-No/VeraFolio/releases/download/v0.5.0/verafolio.exe) |
| Linux amd64 | [Ubuntu 26.04 安装包](https://github.com/Koala-No/VeraFolio/releases/download/v0.5.0/VeraFolio_0.5.0_amd64.deb) |
| Android | [arm64-v8a 签名 APK](https://github.com/Koala-No/VeraFolio/releases/download/v0.5.0/VeraFolio_0.5.0_android-arm64.apk) |
| Web | [部署包 ZIP](https://github.com/Koala-No/VeraFolio/releases/download/v0.5.0/VeraFolio_0.5.0_web.zip) · [下载源码](https://github.com/Koala-No/VeraFolio/archive/refs/tags/v0.5.0.zip) · [本地启动](#web) |

**还在用 v0.3.0？** 这次先下载同类型的安装包，保留应用数据。以后有新版时，知隅会在窗口底部提醒你。想晚点装，在「设置 → 关于」里也能检查更新。

Windows 文件没有 Authenticode 签名，可用 [SHA256SUMS.txt](https://github.com/Koala-No/VeraFolio/releases/download/v0.5.0/SHA256SUMS.txt) 核对下载文件。[本版更新](docs/releases/v0.5.0.md) · [历史版本](docs/releases/README.md)

<details>
<summary>Windows 文件校验和 Ubuntu 安装命令</summary>

在下载目录打开 PowerShell，计算安装包的 SHA-256，与清单中的同名文件比对。

```powershell
Get-FileHash .\VeraFolio_0.5.0_x64-setup.exe -Algorithm SHA256
```

Ubuntu 26.04 上可以在下载目录用 apt 安装。

```sh
sudo apt install \
  ./VeraFolio_0.5.0_amd64.deb
```

安装后从应用菜单打开 VeraFolio，或运行 `verafolio`。本版在 WSL 的 Ubuntu 26.04 图形环境中验证了启动，使用 WSL 时需要 WSLg。

</details>

<a id="web"></a>
### 运行 Web 版

有自己的站点，可以把[网页版部署包](https://github.com/Koala-No/VeraFolio/releases/download/v0.5.0/VeraFolio_0.5.0_web.zip)解压到 HTTPS 站点根目录。更新时保留原来的域名和端口，浏览器就能接着用原来的资料库。

有 Node.js 24 和 [pnpm 12.15.0](web/package.json) 的话，在源码根目录跑下面两行就能打开[本地工作台](http://127.0.0.1:5173/)。第一次需要联网安装[依赖](web/pnpm-lock.yaml)，以后只用第二行。

```sh
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

<details>
<summary>复现 GitHub Pages 子路径与断网测试</summary>

在仓库设置的 Pages 中选择 GitHub Actions。主分支更新 Web 后，[部署工作流](.github/workflows/pages.yml)会构建并上传站点。首次联网打开后，浏览器会缓存应用和样章。安装上面的依赖后，在仓库根目录用 PowerShell 执行以下命令。

```powershell
$env:VERAFOLIO_BASE = '/VeraFolio/'
pnpm --dir web exec playwright install chromium
pnpm --dir web build
pnpm --dir web test:production -g 'project site|An optional offline chapter|An uncertain answer survives|Two accounts at the same URL'
Remove-Item Env:VERAFOLIO_BASE
```

</details>

Web 版把资料存在当前浏览器里。换浏览器或清理站点数据之前，记得[导出学习空间](#sync)。

<a id="privacy"></a>
## 讲义和笔记存在哪儿？

资料和学习进度默认存在本机，断网也能接着做昨天的题。想让 AI 看看某一步推导，可以[接入自己的模型](docs/setup.md#models)，把那一步拍下来，和问题一起发给它。

<details>
<summary>哪些功能会联网？</summary>

点发送或按 Enter，问题、这次附的图片和近期对话就会交给所选模型。在讲义里追问还会带上相关原文和资料清单。想先核对内容，在首页点输入框的「+ → 预览外发」，在学习空间点追问框旁的预览按钮。[了解模型、联网与用量](docs/v0.3-study-guide.md#models)。

图像识别会发送完整图片和元数据，外部嵌入服务会收到检索内容。交卷前如果确认发送草稿求助，这题会记为「借助提示」。只看预览或取消发送都不会改变记录。

联网时，正式版向 GitHub 查询公开版本和更新清单，不附带讲义、对话或模型密钥。只有点了更新，知隅才会下载对应的安装包。

外部播放器、公开资料更新和论文查询会连接相应站点。播客脚本可以在本机导出，合成 MP3 需要自托管服务、本地语音合成引擎和支持 MP3 编码的 FFmpeg。

</details>

<a id="sync"></a>
### 在电脑和手机之间接着学

偶尔换设备，可以把选中的学习空间导出为 `.verafolio.zip`。归档里有原文件和学习记录，文件本身未加密。

如果习惯在电脑上看书、在手机上复习，可以用[坚果云、Nextcloud 或 S3 兼容存储](docs/sync-setup.md)，也可以[自建同步中心](docs/development.md#hub)。两端所有空间的改动都会合并，包括删除记录，所以第一次同步前最好各留一份备份。

<a id="bank"></a>
## 国考和 11408 考研

我把和具体考试有关的功能做成了可选的学科包。准备国考可以用行测限时训练和申论材料批注，准备 11408 考研可以直接读本地的 Markdown 题卡。

[下载 11408 题库](https://github.com/Koala-No/VeraFolio/releases/download/bank-11408-v2.0/VeraFolio-11408-MD-v2.zip) · [各科题量、来源与校验值](docs/releases/bank-11408-v2.0.md)

四科共 5,206 张题卡，其中 2,909 张可练习。参考答案尚未逐题核验，练习结果不计入掌握记录。

<details>
<summary>解压后，在知隅里选哪个目录？</summary>

在本地独立模式的「设置」→「记忆与技能」里选择「11408 考研」学科包，回到「先学后测」，从「专项练习」打开本机题库。

点「Obsidian-v2 / DeepTutor-v2」，选解压后的 `DeepTutor-v2` 文件夹。打开这一层能直接看到 `_assets` 和各科目录。下次重选同一目录，就能接着看已提交的作答和批注。

</details>

<a id="development"></a>
## 项目文档

[使用指南](docs/v0.3-study-guide.md) · [开发与部署](docs/development.md) · [添加学科包](docs/development.md#packs) · [命令行检索](docs/v0.3-study-guide.md#cli) · [设计档案](Aesthetics/README.md) · [字体说明](web/public/fonts/NOTICE.txt) · [Noto 字体许可](web/public/fonts/OFL.txt)

<a id="contributors"></a>
### 谁在做知隅

**Koa** 发起了知隅，负责产品需求、架构和最终验收。开发中用到了 ChatGPT（核心功能、测试和打包）、Gemini（规划、界面探索和多智能体协作）和 Claude（界面重构和代码审查）。

### 许可协议

知隅的原创代码与文档采用 [MIT-FC 1.0](LICENSE)。协议允许商用，排除 Anthropic 及第 2 条列明的相关主体。再分发时须保留版权声明、许可声明和第 2 条的限制。

第三方组件与字体按各自的授权条款使用，详见[字体说明](web/public/fonts/NOTICE.txt)和 [Noto 字体许可](web/public/fonts/OFL.txt)。
