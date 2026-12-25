# 在知隅接入模型和学习服务

读讲义、查原文、做练习都能在本机完成。想追问一道题，可以只接一个模型。想让几台设备共用同一套服务，或是编译 C++、下载复习播客，再考虑自托管服务器。

打开「设置 → 就绪度」，每项服务旁都有配置按钮，已就绪的服务也能更换设置。阅读设置可直接调字号和纸张。向量检索、AI 辅导、图像提取和同步会定位到对应表单，按提示填写地址、密钥或型号后再检查。只有其他语言的播客语音包可用时，可以一键切换回答语言，界面语言保持不变。

「内置 MicroPython」可离线运行函数和循环，无需填写解释器路径。桌面端还可以在「沙箱核验」里选「本机 CPython」，检测已有解释器或手动选择目录。选择「Python 逐步模拟」或「本机 C/C++ 模拟」可查看变量、数组和指针如何变化。需要完整编译时，点「连接服务器」并检查 Docker 服务。代码仅在确认后发送到指定服务器。

[连接模型](#models) · [向量数据库](#retrieval) · [联网搜索](#web-search) · [自托管](#hub) · [代码核验](#sandbox) · [播客语音](#audio) · [跨设备同步](sync-setup.md)

<a id="models"></a>
## 用自己的模型提问

在「设置 → 模型与检索」选择服务厂商，知隅会填好地址和两处模型名称。填入该厂商的 API 密钥后，知隅会自动获取模型列表。选择账号已开通的型号，点「检查并保存」，对话框里就能看到模型名称。检查会发送简短的测试文本，厂商可能按请求计费。

独立版里点「添加服务」可另存一个账号。同一地址也可以用不同密钥，建议用课程名或用途命名。点「测试连接」只做检查。点「检查并保存」会将通过检查的配置设为当前服务。用卡片上的「切换使用」切回旧账号。切换后，先前预览的资料需重新确认才会发送。

主模型和任务模型可以先用同一个。手头有多个模型时，可以让一个解题，另一个整理笔记，发消息前按需切换。嵌入模型用来检索资料，留空可继续使用本地检索。碰到看不懂的推导，可以选支持图片输入的型号，把照片粘贴到输入框里，问一句“从第二行到第三行用了什么条件？”

| 服务与官方文档 | 服务地址 | 预填模型 |
| --- | --- | --- |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/openai) | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.8-flash` |
| [Anthropic Claude](https://platform.claude.com/docs/en/models/overview) | `https://api.anthropic.com/v1` | `claude-haiku-5-5` |
| [OpenAI GPT](https://platform.openai.com/docs/api-reference/chat/create) | `https://api.openai.com/v1` | `gpt-4.1-mini` |
| [Kimi · 月之暗面](https://platform.kimi.com/docs/guide/kimi-k3-1-pro-quickstart) | `https://api.moonshot.cn/v1` | `kimi-k3.1-pro` |
| [豆包 · 火山方舟](https://www.volcengine.com/docs/82379/1298459) | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-2-2-turbo-261215` |
| [通义千问 · 北京](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope) | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| [智谱 GLM](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction) | `https://open.bigmodel.cn/api/paas/v4` | `glm-4.7-flash` |
| [DeepSeek](https://api-docs.deepseek.com/) | `https://api.deepseek.com` | `deepseek-flash` |
| [OpenRouter](https://openrouter.ai/docs/quickstart) | `https://openrouter.ai/api/v1` | `openai/gpt-4.1-mini` |
| [Ollama · 本机](https://docs.ollama.com/api/openai-compatibility) | `http://localhost:11434/v1` | `qwen3:8b` |

服务商的模型目录可能包含未开通的型号，也可能漏掉专属部署。主模型和任务模型都可以直接输入。火山方舟支持[模型 ID 和推理接入点 ID](https://console.volcengine.com/ark/region%3Acn-beijing/docs/online-inference-standard)，后者以 `ep-` 开头。百炼使用独立业务空间时，请从控制台复制相应地域的 OpenAI 兼容地址。

更换服务地址会清空表单里的密钥并关闭默认联网搜索。

**自定义服务**请填写 OpenAI 兼容接口的根地址，点「刷新模型列表」才会查询。地址中无需附加 `/chat/completions` 或 `/embeddings`。云端服务使用 HTTPS，本机回环地址也可用 HTTP。服务未提供列表时，填好型号就可以检查并保存。

**图片问答**支持 JPEG、PNG 和 WebP。一次最多 16 张，每张不超过 4 MiB，合计不超过 8 MiB。发出后，图片保留在本机首页对话记录里。追问只附带近期文字，需要模型再看原图时重新添加即可。

<details>
<summary>本机用 Ollama，或连接检查失败时</summary>

装好 [Ollama](https://ollama.com/) 后，用 `ollama list` 查看已有模型，或运行 `ollama run qwen3:8b` 下载并试用[预填型号](https://ollama.com/library/qwen3:8b)。模型加载后回到知隅，选「Ollama · 本机」，按实际名称填写模型，密钥可留空。手机上的 `localhost` 指手机本身。

检查失败时，先确认地址、地区、密钥和型号属于同一个服务。嵌入模型与备用模型也会接受检查，可以先只填两个对话模型。浏览器提示 CORS 错误时，服务需要允许当前网页来源。也可使用通过原生网络连接服务的桌面或 Android 客户端，或在下面的自托管服务器上配置模型。

</details>

<a id="retrieval"></a>
## 为学习空间选择向量数据库

在首页打开「设置 → 向量数据库」，从「检索空间」选择要配置的空间。还没有空间时，先回首页点「新建空间」。已经在读资料时，从「资料与目录 → 搜索资料 → 向量数据库」可直接设置当前空间。

独立模式默认使用本机 SQLite（LocalSqliteVec），也可以填写 Qdrant 地址和密钥。连接服务器后可选 pgvector 或服务器已配置的 Qdrant。每个空间有独立的索引。

「向量提供方」默认使用本地词项向量。要使用其他嵌入模型，先在「模型与检索」填写嵌入模型并通过检查。点「应用检索设置」后，如果出现「需要重建索引」，核对目标索引，再点「重建索引」。涉及外发时，可先核对服务地址和资料片段，再选择「授权并重建」或「取消外发」。

## 撤销清除或删除操作

在学习空间的「设置 → 数据管理」中，清除本空间记忆、清除全部记忆、清空学习记录和删除空间都有 15 秒等待时间。确认后点「撤销」或离开数据管理页，数据会保留。倒计时结束或点「立即执行」后，操作无法撤销。

<a id="web-search"></a>
## 什么时候让模型联网

复习时想核对考纲，可以在首页对话或学习空间的 AI 辅导里点亮「联网」，问一句“今年国考申论大纲和去年有什么不同？请附上官方原文链接。”发出这条消息后，开关就会恢复默认设置。

如果你用的是 v0.3.0，请先[升级到 v0.3.1](releases/v0.3.1.md)，就能在输入框旁看到「联网」。

联网搜索默认关闭。经常查新资料，可以在「设置 → 模型与检索」勾选「默认允许联网搜索」，点「检查并保存」。发送前再点「联网」，就能单独为这次提问开启或关闭搜索。

知隅支持通义千问、智谱 GLM、[豆包 Seed 2.2 Turbo](https://docs.volcengine.com/docs/ark/web-search?lang=zh)、[DeepSeek Flash](https://api-docs.deepseek.com/guides/web_tools/) 和 OpenRouter 的部分型号。如果「联网」是灰色的，可以先试试[通义千问北京站](#models)的 `qwen-plus`，并确认账号已开通搜索服务。回答旁的「允许联网」表示这次请求允许模型搜索，实际是否检索由模型服务决定。

<details>
<summary>Using web search with an API key</summary>

Web search is available from [v0.3.1](https://github.com/Koala-No/VeraFolio/releases/tag/v0.3.1). If you have v0.3.0, install the new package once to get the Web toggle.

In **Settings → Models and retrieval**, connect a supported model such as `qwen-plus`. In chat or AI tutor, toggle **Web** before sending a question. The next message returns to your saved preference. Search is off by default. To change it, select **Allow web search by default** and click **Check and save**.

</details>

<a id="hub"></a>
## 由服务器管理模型

在独立模式中，密钥保存在当前设备。连接服务器后，服务器空间使用管理员配置的地址和密钥，空间内仍可调整主模型、任务模型和联网偏好。「同步中心」用于交换本机空间的数据，「连接设置」用于直接打开服务器上的空间。切换连接后，本机资料仍留在原设备。

<details>
<summary>给自托管的 FastAPI 服务配置模型</summary>

按照[自托管说明](development.md#hub)准备数据库。在运行服务的 PowerShell 7.1 或更高版本终端中，保留已设好的 `VERAFOLIO_DATABASE_URL`，启动前加入模型配置。下面以通义千问为例，密钥在终端中输入。

```powershell
$env:VERAFOLIO_LLM_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
$env:VERAFOLIO_LLM_MODEL = 'qwen-plus'
$env:VERAFOLIO_LLM_API_KEY = Read-Host 'API 密钥' -MaskInput
uv run --locked python -m verafolio
```

需要备用服务时，在启动前设置 `VERAFOLIO_LLM_BACKUP_1_BASE_URL` 和 `VERAFOLIO_LLM_BACKUP_1_API_KEY`。编号可用 1 到 4。连接后在「备用模型」里选择已配置的地址，填写对应型号。

客户端在「设置 → 同步 → 连接设置」填入服务器地址和访问令牌，点「检查并连接」。服务器地址只含协议、主机和可选端口。访问令牌对应服务器的 `VERAFOLIO_ACCESS_TOKEN`，与模型 API 密钥分开。

</details>

<a id="sandbox"></a>
## 核验 Python 代码和编译 C/C++

在学习空间的「AI 解析与图解」里展开「代码执行轨迹图」。点击「C/C++ 可视化」，可直接修改数组和链表反转示例。编辑后先显示最后一步，点播放可从头回看。拖动进度条或使用左右方向键逐步查看，点击当前语句可定位源码。

| 执行环境 | 用法与限制 |
| --- | --- |
| Python 逐步模拟 | 每行写一条赋值或 `print`，用 `input[0]` 读取首个整数，用 `Node(1)` 创建节点。最多 128 步。 |
| 本机 CPython 教学轨迹 | 桌面端可选 CPython 3.10 及以上版本。显示整数、数组、条件和循环，每次最多 128 步。支持 `int(input())`、`len(a)`、`range`、`while`、`print` 和整数除法 `//`。不支持导入模块或运行任意脚本。 |
| 内置 MicroPython | 用 `int(input())` 每次读取一个整数。支持函数和循环，只显示输出。每次运行限时 3 秒，Python 堆上限 512 KiB，输出上限 16 KiB，不访问本机文件或网络。 |
| 本机 C/C++ 模拟 | 支持 `int`、数组、指针、分支、循环和内置 `Node` 节点，使用 `scanf`、`printf`、`cin` 或 `cout` 输入输出。最多 128 步、64 个数组元素和 32 个节点。 |
| Docker | 连接服务器后可运行 Python 或编译 C/C++。检查地址和本次输入后，点「确认发送并运行」。修改代码或输入后需重新确认。 |

在 Windows、macOS 或 Linux 客户端选择「本机 · CPython 教学轨迹」，点「自动检测」会查找系统路径中的 Python。也可以点「选择目录」指向安装目录或虚拟环境根目录，或点「选择解释器」选中 `python.exe` 或 `python3` 等文件。请在系统确认框里核对完整路径，只信任自己安装的解释器。检测成功后会显示版本和路径。取消选择保留上次配置，点「取消关联」只清除关联。更新解释器后请重新检测。路径保留在本设备，不进入学习空间的同步文件。

在任一离线 Python 环境中运行下面的代码，都能看到标准输出 `3`。

```python
a = 1
b = 2
print(a + b)
```

在运行服务器的机器上安装并启动 Docker，从仓库根目录构建[核验镜像](../verifier/)。服务器会在隔离容器中执行程序。

```sh
docker build -t verafolio-verifier:2 verifier
```

让运行服务器的账号能够使用该镜像。连接服务器后打开一个学习空间，重新进入「设置 → 就绪度」，分别查看沙箱核验和 C/C++ 编译的结果。

<a id="audio"></a>
## 下载复习播客 MP3

服务器需要可编码 MP3 的 FFmpeg，以及与「模型输出语言」一致的语音包。可使用 eSpeak NG 的普通话 `cmn` 或美式英语 `en-us`，Windows 也可使用系统语音 `zh-CN` 或 `en-US`。安装后重启服务，让它能找到 `ffmpeg` 和语音引擎。

<a id="device"></a>
## 本机存储不可用

如果本机无法保存模型，先检查该站点的存储权限和设备剩余空间，使用原来的浏览器配置和站点地址重新打开。若还能打开学习空间，请先在「同步 → 离线归档」导出备份。清除站点数据会同时删除本机保存的资料。
