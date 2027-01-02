# QuietCue · 悬浮提词器

一个置顶悬浮窗（macOS / Windows）：

- **防录屏**：共享屏幕、录屏、截图时尽量不出现这个窗口。**不保证所有系统和会议软件都有效**，尤其是 macOS，见[防录屏效果](#防录屏效果)。
- **实时转写**：同时听系统声音（对方）和麦克风（你），自动断句后转成文字。
- **AI 回答建议**：对方问完问题，自动用 DeepSeek 生成一段能直接照着说的回答；也能手动生成或打字提问。
- **背景资料**：导入简历、项目文档、准备好的问答（txt / md / docx / pdf），AI 回答时优先依据资料内容，资料里没有的数字和经历不会乱编。
- **截图提问**：截下当前屏幕，连同问题一起发给 AI。
- **提词稿**：粘贴讲稿或直接拖入 txt / md / docx / pdf 文件，匀速滚动，或者跟着你说话的进度滚动。
- **会话记录**：对话和回答自动存在本机，可以生成总结、导出 Markdown。

只需要**一个 DeepSeek API Key**：语音转写用 DeepSeek 的语音识别接口（`/v1/tools/asr`），回答用 `deepseek-flash`。

---

## 安装

### 方式一：用打包好的安装包

到本仓库的 [Releases](../../releases/latest) 页面下载最新版，也可以按文末"开发"一节自己打包（Mac 上能同时打出 macOS 和 Windows 版）。文件名不带版本号，`releases/latest/download/文件名` 这样的直链始终指向最新版。

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| macOS（Apple 芯片） | `QuietCue-mac-arm64.dmg` | 拖进"应用程序"。默认开发包为 ad-hoc；稳定签名/公证包仍待人工验证与批准发布。未公证开发包首次打开可能需要访达右键打开 |
| Windows 10/11 x64 | `QuietCue-Setup.exe` | 安装版。SmartScreen 拦截时点"更多信息 → 仍要运行" |
| Windows 10/11 x64 | `QuietCue-portable.exe` | 免安装，双击就能运行 |

### 方式二：源码运行（需要 Node.js 22+）

```bash
npm install
npm start
```

国内网络下载 Electron 慢的话，先设置镜像再安装：

```bash
export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
```

---

## 第一次使用

1. 打开后窗口在屏幕右上角，会显示两步引导：选择云端/本地服务/本机轻量离线 ASR 模式（云端 Key 在 [platform.deepseek.com](https://platform.deepseek.com) 获取；本地模式探测服务）→ 测试麦克风/系统声音并确认使用须知。权限说明与重启恢复保留；试音可跳过，须知必须勾选。以后想再看，点 设置 → 最下面的"重新查看引导"。
2. 可选：准备"背景资料"，AI 回答会优先参考。可以直接粘贴，也可以点 **导入文件** 选择简历、项目文档（txt / md / docx / pdf，可多选），或者把文件拖到设置页。导入的内容带着文件名接在已有资料后面，可以随时删改。默认最多发送前 3 万字符，超出时字数会变色提醒；设置中的上下文预算可调整上限，实际发送还受总预算约束。不同公司、不同会议可以各建一套"背景资料方案"，在设置页或助手页切换。
3. 回到 **助手** 页，点 **开始监听**。云端服务没填 Key 时会带你去填写；本机无认证服务可不填 Key。

试音只在本机看音量，不上传声音，离开那一步就停止采集。

设置中的 Base URL、流式地址、转写模式等放在“高级设置”，原有能力和配置导入/导出保持兼容。本机探测只访问有限候选（ASR 8000、LLM 11434/1234、桥接 8041），根据模型接口填入默认项；手工编辑的地址、模型、服务选择不被覆盖，探测失败可手填。

“服务与诊断”显示内嵌/外部来源、实际端口、运行状态、桥接健康与本次运行日志。一键诊断查询权限、密钥读取/解密状态，测试 ASR 静音接口和 LLM 连接/认证；实时转写检查握手/认证，保留原测试按钮。桥接健康不代表 Qwen 后端或真实音频已验证。首次启动失败或内嵌实例停止后最多自动恢复两次，失败尝试也计入预算；达到上限后继续检查健康，修复后点击重启或修改服务配置可重置预算。不会结束占用端口的外部服务，原转写降级规则保留。

端口返回 HTTP 200 仍需符合桥接协议；空值、数组或其他服务响应会显示检查端口/地址的建议。探测模型时忽略无效响应与空模型名，继续检查其余候选，未找到时保留设置供手工填写。

使用中：
- 回答区可“重答 / 更短 / 展开依据”。操作针对当前条的问题和当时上下文，保留旧回答；生成中禁用，Esc 取消立即生效。依据只来自现有资料/转写，仍需核对。
- 标题栏“极简”切换 HUD，只保留当前问题与最多三行回答；“完整”恢复。“静默”停止自动回答并保留采集，“暂停”释放采集，“继续”恢复原监听；隐藏遵循原快捷键与显示不抢焦点行为。行距/最大宽度在窗口设置，多屏位置按显示器记忆，拔屏后回到可见工作区。
- 你正在说话（或刚停下不到 4 秒），或者翻看旧回答时，新的自动回答不会顶掉眼前这条，只在下方提示"有新回答"，点一下就切过去。新回答写出内容、并且你停下 4 秒后会自动切过去；翻看旧回答时不会自动切。
- 手动生成或打字提问的回答还没写完时，对方又提问也不会打断它：新回答先在后台生成，等这条写完 4 秒后再切过去。
- 回答从第一句开始显示，生成过程中不自动滚动；下面还有内容时会出现"下面还有"，点它往下翻。
- 窗口最小可以缩到 320×260，太矮时会收起转写区。

### 会话记录

- 监听或提问后，对话和 AI 回答自动存到本机，在 **记录** 页查看。录音不保存。
- 点"生成总结"会把这场对话的文字发给 DeepSeek，整理出概要、结论、待办和基于转写的风险。已有总结可一键复制 Markdown，完整会话导出保持可用。总结可能有错，重要内容请核对。
- "清空"、重新打开应用，或停了 30 分钟以上再开始监听，都会另开一场。
- 文件没有加密，存在 macOS 的 `~/Library/Application Support/QuietCue/sessions`、Windows 的 `%APPDATA%\QuietCue\sessions`。从 1.1 升级上来的默认不保存，新安装的默认保存。不想保存就到 设置 → 回答 关掉"保存对话记录"，已有的要在记录页逐条删除。

### 截图提问

点"截图提问"或按快捷键，会截下**鼠标所在的整块屏幕**发给 DeepSeek，输入框里有字就当作问题。截图只在内存里，不存文件；屏幕上有别的敏感内容时先关掉。`deepseek-v4-pro` 不能看图，这时会自动改用 `deepseek-flash`。

### 跟着说话滚动

在 **提词** 页打开"跟随"再点"开始跟随"，讲稿会滚到你念到的那句，念过的字变暗。允许漏字、说错和临场发挥；自己滚动后会从新位置接着跟。位置会比说话慢一两秒。离开提词页或隐藏窗口时会停止跟随，不再上传声音；窗口隐藏时按快捷键也不会开始跟随。

### macOS 权限

- **麦克风**：在引导里授权，或第一次开始监听时系统会询问，点允许。
- **屏幕与系统录音**：抓系统声音要用到它（只取声音，不保存画面）。第一次会弹出授权，或者到 设置 → 声音来源 点"打开系统设置"，勾上 QuietCue，然后**重启应用**。
- 默认 ad-hoc 开发包升级或重装可能需要重新授权，已保存的 API Key 也可能无法解密。稳定 Developer ID 同身份替换是否保留 Keychain/TCC 须按 [同身份重建说明](docs/local-rebuild.md) 实测；首次切换身份可能仍需重新授权/填 Key。

### Windows 权限

- 麦克风：设置 → 隐私和安全性 → 麦克风，允许桌面应用访问。
- 系统声音不需要额外权限。只采集**默认播放设备**的声音：会议软件要输出到默认的扬声器 / 耳机，输出到其他设备时听不到。

---

## 防录屏效果

| 系统 | 效果 |
| --- | --- |
| Windows 10 2004 及以上 | 由系统把本窗口排除在共享屏幕、录屏、截图之外 |
| macOS | 在 macOS 26.6 上实测：用系统录屏接口截整屏、截单个窗口，都看不到本窗口。但[苹果开发者论坛](https://developer.apple.com/forums/thread/792152)有人反馈，从 macOS 15.4 起，用新录屏接口（ScreenCaptureKit）的软件仍会拍到这类窗口，所以**不能当作可靠的隐藏手段** |
| 任何系统 | 挡不住用手机、相机对着屏幕拍 |

**正式使用前，务必自己验证一次**：用手机加入同一个会议，电脑共享屏幕，看手机上能不能看到悬浮窗。

最稳的做法是**只共享单个窗口**（比如 PPT、浏览器），而不是"整个屏幕"。这样不管什么系统、什么会议软件，悬浮窗都不会出现。

其他细节：
- macOS 默认隐藏程序坞图标，Windows 不显示任务栏按钮，共享整个屏幕时不会露出图标。可以通过菜单栏 / 托盘图标找回窗口。
- macOS 上如果在设置里关掉"隐藏程序坞图标"，悬浮窗就不能盖在全屏应用上了。
- 菜单栏或托盘的小图标在共享整个屏幕时是看得到的（样子是三条横线）。

---

## 快捷键

| 功能 | macOS | Windows |
| --- | --- | --- |
| 显示 / 隐藏窗口 | ⌘ \\ | Ctrl + \\ |
| 生成回答 | ⌘ ⇧ ↵ | Ctrl + Shift + Enter |
| 鼠标穿透（点击穿过窗口） | ⌘ ⇧ \\ | Ctrl + Shift + \\ |
| 开始 / 停止监听 | ⌘ ⌥ L | Ctrl + Alt + L |
| 向上 / 向下滚动 | ⌘ ⌥ ↑ / ↓ | Ctrl + Alt + PageUp / PageDown |
| 提词滚动 开 / 停 | ⌘ ⌥ P | Ctrl + Alt + P |
| 截图提问 | ⌘ ⌥ S | Ctrl + Alt + S |
| 取消正在生成的回答 | Esc（窗口有焦点时） | Esc |

全局快捷键会在所有应用里生效。和其他软件冲突的话，可以在 设置 → 快捷键 里修改或清空。

用快捷键显示窗口时**不会抢焦点**，你还停留在会议软件里。

---

## 费用

按 DeepSeek 2026-12 的官方价格：

- 语音转写：$0.116 / 小时音频（限时 5 折 $0.058）。只有检测到有人说话的片段才会上传，静音不计费。为了更快回答，对方一停顿就会先把这句传一次；接着往下说时会重传，对方连续说话时上传量可能到说话时长的 3 倍左右，费用按上传量算。你自己说的话不会重传。
- 语音跟随：每 1.5 秒上传最近 4 秒的声音，按上传时长计费，大约是普通转写的 3 倍。
- 截图提问：每张图最多约 1000 token。
- 回答：`deepseek-flash` 每次几百 token，一场一小时的会议通常不到 ¥1。背景资料每次都会一起发送，资料越长每次花费越多、回答也越慢，建议精简到几千字。

也可以在设置里把转写换成其他 OpenAI 兼容接口，比如硅基流动的 `FunAudioLLM/SenseVoiceSmall`（Base URL `https://api.siliconflow.cn/v1`）。

想要边说边出字，可以换成"阿里云百炼实时转写"：在百炼控制台拿到业务空间 ID 和 API Key，接口地址填 `wss://业务空间ID.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference`。监听期间声音会持续上传，包括静音，费用以阿里云为准。断线或长时间没有回应时会自动重连，并补传最近 30 秒内还没转完的声音。DeepSeek 的语音识别目前不支持这种方式。

---

## 转写加速与本地流式

新增 **本机轻量 tinyasr** 选项：无需部署服务或填写 ASR Key，首次按需下载/离线导入中文、Silero VAD 与 tinylid 模型后可断网转写。关闭“自动回答”后，监听无需 LLM Key；语音跟随也无需 LLM Key。AI 回答仍需配置 LLM。原默认引擎保留，Qwen/FunASR 继续作为可选/显式兜底路径。设置显示下载进度、版本、状态与解压磁盘占用，缺失/损坏时提示修复或按配置降级。中文下载约 35.5 MiB；英文与 tinypar 为可选模型，不将所有语言模型放入安装包。真实质量/设备性能未测，不宣称替代 Qwen3。[操作、基准门槛与限制](docs/tinyasr.md)，[Apache-2.0 / YODAS CC BY 3.0 / Silero MIT 归属](src/vendor/tinyasr/NOTICE)。

迭代六决策为 **KEEP_DEFAULT / MANUAL_PENDING**：当前没有任务提供的授权真实语料/模型运行证据，中文、英文、混说、远场/噪声和术语的质量/性能均为 UNMEASURED；保留 `deepseek` 默认和 `qwen` 桥接默认。tinyasr 在设置/引导中标为离线/低资源可选、非默认；低资源定位尚无 CPU/内存/耗电优势结论。新增 `benchmark:corpus`、`benchmark:plan` 和 `benchmark:decision`，跑测前确认固定门槛及多文件/说话人/语言覆盖，按质量、响应、端到端和资源分别拒绝不公平比较。真实音频/转写/完整报告仅留本机，`--summary` 输出脱敏聚合摘要；[完整执行方案与可复现命令](docs/tinyasr.md#可复现基准本地--self-hosted)。

设置 → 语音转写 → 高级设置提供这些选项：

- **转写模式**：`低延迟` / `均衡` / `高准确`，控制临时文字刷新频率和上下文长度。
- **失败时自动改用**：主转写服务失败时，可以自动降级到 DeepSeek 语音识别或 OpenAI 兼容接口。
- **本地流式地址（可选）**：例如 `ws://127.0.0.1:8041/v1/asr/stream`。填了以后会优先走持续 PCM 音频流，连接失败自动退回普通 OpenAI 兼容接口。

本地流式服务可以单独启动：

```bash
QWEN_API_KEY=你的本机key npm run asr:server
# 或指定参数
node scripts/asr-stream-server.js --host 127.0.0.1 --port 8041 \
  --qwen-url http://127.0.0.1:8000/v1/audio/transcriptions \
  --api-key 你的本机key
```

在设置里把本地流式地址填成 `ws://127.0.0.1:8041/v1/asr/stream` 即可。对于本机地址，主进程也会在开始监听时自动拉起内嵌的流式服务（端口被外部服务占用时保留外部进程，并单独检查桥接健康）。

本地流式协议保持兼容：客户端发送 `start` 后持续发送 16k 单声道 PCM16，服务端返回 `ready` / `partial` / `final` / `error` / `closed`，可选 `status` 给出降级原因。`src/lib/asr-adapter.js` 统一 `ready / pushPcm16 / finish / cancel / setOptions` 生命周期；`qwen` adapter 保留 REST 快照方式，`funasr` adapter 将每个 PCM 块直接送入外部引擎，不重传整段 WAV。

使用真流式时，先在本机单独部署支持 **FunASR 2pass WebSocket** 的服务及其 online/offline/VAD 模型（例如官方 [FunASR](https://github.com/modelscope/FunASR) 的 websocket runtime）。服务必须支持 `mode=2pass`、二进制 PCM、`2pass-online` 增量文字、`2pass-offline` 最终文字；推荐输出 `timestamp` 与 `wav_name`。引擎/模型版本与启动参数由部署者记录，模型和 Python/C++ runtime 不安装进 QuietCue。

```bash
node scripts/asr-stream-server.js --adapter funasr --engine-url ws://127.0.0.1:10095 \
  --qwen-url http://127.0.0.1:8000/v1/audio/transcriptions
```

也可以在设置里选择“内嵌桥接引擎 → FunASR”，填写引擎地址和本地流式地址，再重新监听。引擎地址支持 ws/wss，不接受 URL 用户名/密码；需要认证的外部服务请在本机部署兼容的认证代理。`ASR_ADAPTER`、`FUNASR_URL` 可供独立服务使用。FunASR 低延迟/均衡/高准确对应 5/10/15 个 60ms 帧的 chunk 策略。语言与模型级 VAD 由外部模型决定；应用场景 VAD/停顿管理采集状态及 REST 断句，不会把不受支持的调参字段伪装成引擎能力。

连接/协议/结果超时且尚未输出文字时，最多缓存 30 秒 PCM，明确提示后退回 Qwen；已输出文字后断连不重放整段音频，停止本路并交给客户端降级，未确认的半句可手动参考但不会自动触发回答。最终结果优先，旧会话/迟到 partial/重复 final 隔离；每路独立且队列有界，REST 请求取消/超时并按单并发排队。结束后等待 offline 结果及短暂收尾窗口，兼容不同服务器的 `is_final` 标志语义。`GET /health` 区分桥接可用、配置的引擎能力和握手可达；握手成功不证明真实识别，也不证明该端口确实实现了声明的协议。

### 场景与自动回答

“使用场景”提供会议（保守触发、900ms）、面试（低延迟、600ms）、嘈杂环境（低灵敏度、1100ms）、单人演讲（高准确、1200ms）。默认“沿用当前设置”保留原 VAD、停顿、语言和模式。手动场景优先，监听中切换会更新采集与桥接 partial 策略；语言仍沿用手动设置。自动选择只使用本地音量/转写关键词，三个一致线索且距上次切换至少 10 秒才切换，线索不足维持原选择；重新监听重置推断。

自动回答保留“只答对方”与回声/噪声过滤，并过滤主持串场、反问、自述、明确向其他人发问、过期/重复/未确认文字。会议与保守策略要求更明确的受问对象，`你呢？` 仍可触发。转写无法确定真实说话人身份；多人受问对象不清时需手动提问。翻阅、说话后 4 秒暂存、取消、静默/暂停和手动重答规则继续有效。

### 上下文预算

设置可调整总估算预算（默认 48,000，含回答预留）、背景上限（默认 30,000 字符）和转写上限（默认 6,000 字符）。优先保留当前问题/手动提问、系统指令与截图，再分配自定义要求、最近转写、背景、改写旧回答和历史回答；旧回答明确标注为参考而非事实。每个 UTF-16 字符按一个估算 token，计入消息开销、每张截图 1,100 和实际回答上限（1,200 或思考模式 4,000）；这是保守估算，不能替代模型 tokenizer 或费用计量。

总量不足时优先裁剪低优先级内容、保留最近转写。当前问题/截图/必要指令本身超限会明确报错，不会静默缩短当前问题。发生裁剪时界面提示，`[context-budget]` 日志只记预算/估算量/逐来源丢弃字符数，不记录资料正文。新增设置与原设置一样经过归一化，可导出/导入并在重启后保留。

### 音频回归（本机或自托管）

`test/fixtures/asr-corpus.example.json` 是**不含录音的清单模板**，覆盖中英/混合、口音、噪声、断句、单人/会议/演讲标签。复制到本机语料目录，补入获得授权的 16k 单声道 PCM16 WAV、逐文件参考、唯一 id、来源和授权，替换全部 `REPLACE`；准备脚本检查格式并填入 SHA256。音频、私有清单和报告留在本机，不提交仓库或安装包。

```bash
node scripts/asr-corpus.js local-input.json local-manifest.json
# 真流式：送入速度按音频时长，默认每 100ms 一块
npm run benchmark:asr -- --transport ws --manifest local-manifest.json \
  --url ws://127.0.0.1:8041/v1/asr/stream --engine funasr \
  --engine-version YOUR_RUNTIME_VERSION --model-version YOUR_MODEL_REVISION \
  --runs 3 --thresholds local-thresholds.json --output local-report.json
# REST/SSE 兜底；Key 使用 QWEN_API_KEY 或 ASR_API_KEY 环境变量
npm run benchmark:asr -- --manifest local-manifest.json --stream \
  --url http://127.0.0.1:8000/v1/audio/transcriptions --runs 3 --output local-rest-report.json
# 同条件基线（语料哈希、版本、硬件、参数和 runs 必须一致）
npm run benchmark:asr -- --transport ws --manifest local-manifest.json \
  --engine funasr --engine-version YOUR_RUNTIME_VERSION --model-version YOUR_MODEL_REVISION \
  --runs 3 --thresholds local-thresholds.json --baseline local-baseline.json
```

门槛文件是指标到最大值的 JSON，例如 `{"cer":0.15,"failureRate":0,"firstDeltaMs.p95":1500,"finalLatencyMs.p95":2500,"rtf.avg":1.5,"delta.cer":0.02}`。这些数字仅示范配置，**未经真实模型验证，不是产品性能承诺**；`delta.*` 是相对基线的最大退化。缺指标/不兼容基线/超门槛/失败尝试均非零退出。没有门槛或基线时明确 `UNMEASURED`，不声称质量通过。WS 可用 `--chunk-ms 50` 改块大小、`--no-realtime` 测快速送入；改变参数后不能直接与原基线比较。

JSON 报告含逐文件/标签分组/全量 CER（按参考字符数加权）、首字/最终延迟 p50/p95、RTF 和完整尝试数的失败率；缺音频、空结果和哈希不匹配都计为失败。首字相对首个有效 PCM 块（分块粒度）；最终延迟相对音频送完，RTF 包含连接和实时送入等待。REST/SSE 首字/最终延迟相对上传开始，JSON-only 首字未测；两种传输口径不能混用。报告记录 head SHA、命令（Key 隐去）、语料哈希、引擎/模型版本、CPU/内存、重复次数与退出码；WS 会记录实际 adapter，指定引擎发生降级则失败。

hosted CI 的单测与 E2E 使用生成的确定性音频和可控 mock 服务，验证协议、调参、裁剪与报告工具，不运行真实模型。真实 FunASR/Qwen3、私有语料与基线质量回归、真实麦克风/系统声音、TCC/录屏和签名/公证/发布均为 **MANUAL_PENDING**，在已授权本机或自托管环境按上述命令补充证据，不以 mock 报告替代。

---

## 常见问题

**"我"那一行出现了对方说的话**：你在用外放，麦克风把对方的声音也录进去了。程序会自动去掉重复的内容，但很短的话（比如"可以吗"）识别结果差一个字时可能去不掉，戴耳机效果最好。

**系统声音没有转写**：
- macOS：检查"屏幕与系统录音"权限，授权后要重启应用。
- 看转写区顶部"对方"后面的音量条：有声音时会动。不动说明没采到声音。

**断句太碎或者太慢**：调整 设置 → 停顿多久算说完。一句话被切成几段就调长，出字和回答太慢就调短。监听中修改立即生效。

**噪声被当成说话，或者小声说话没反应**：调整 设置 → 收音灵敏度。环境吵就调低，说话声音小就调高。

**某一句显示"转写失败，点击重试"**：多半是网络、余额或 Key 的问题，窗口底部有具体原因。处理好后点那一行就能重新转写。只保留最近 20 条失败的录音，存在内存里，退出应用就没了。失败的句子不会发给 AI。

**自动回答太频繁**：关掉助手页的"自动"开关，需要时按快捷键手动生成。

**导入 PDF 提示"没有读到文字"**：扫描件或图片 PDF 里没有文字层，需要先用 OCR 工具转成文字再导入。旧版 `.doc` 请在 Word 里另存为 `.docx`。

**选文件的窗口会被共享出去吗**：会。系统的选文件窗口不受防录屏保护，建议在共享屏幕前导入资料。

**模型名报错**：DeepSeek 的模型名会更新，在 设置 → 模型 里改成官方文档里的新名字。

**怎么更新**：可在设置关闭启动检查，或点击“本次停用更新”停止本次运行的下载/安装。更新来自 `a8851625/quietcue`，下载与安装分别需要点击确认；失败可重试检查或打开下载页。macOS 自更新还需要稳定签名和人工批准的构建开关，本轮默认关闭；Windows 便携版与无更新资格的包打开下载页。失败不安装，不绕过签名/完整性校验。人工回滚/停用方案见 [发布清单](docs/release-checklist.md)。

---

## 使用须知

- 监听时，说话的声音片段会上传到你选的转写服务；转写出来的文字和背景资料会发给 DeepSeek。
- 录制他人声音前，请告知对方并征得同意，遵守当地法律法规。
- 请遵守公司、学校、考试和面试的相关规定。

---

## 开发

```
src/
  main.js              主进程协调：悬浮窗、防录屏、快捷键、托盘、权限、DeepSeek / 转写接口
  preload.js           安全桥接（contextIsolation + sandbox）
  renderer/            界面：助手 / 提词 / 记录 / 设置；audio.js 采集；capture-worklet.js 混音；answer-policy.js 回答切换规则
  lib/                 断句 VAD、WAV 编码、文本处理、SSE 解析、提示词（Node 和页面共用）
                       extract.js：导入文件转文字（txt / md / docx / pdf，只在主进程用）
                       sessions.js 会话记录；profiles.js 多套资料；follow.js 语音跟随定位；asr-stream.js 实时转写；update.js 版本比较
                       asr-modes.js 转写模式；stable-text.js 临时文字合并；asr-metrics.js 指标；local-asr-stream.js 本地流式客户端
                       local-asr-bridge.js 本地流式桥；bench.js 基准指标
test/
  lib.test.js          单元测试
  answer-policy.test.js 回答切换规则的单元测试
  extract.test.js      导入文件的单元测试（fixtures/ 里是样例简历）
  e2e-answers.js       端到端测试：隐藏窗口里跑真实界面，检查回答的暂存和切换、转写重试、设置实时生效
  e2e-mock.js          端到端测试：模拟 DeepSeek 接口，用 say 合成语音喂进应用（仅 macOS）
  e2e-import.js        端到端测试：往设置页拖入 PDF / Word，检查导入和保存
  e2e-features.js      端到端测试：记录、总结、资料切换、模拟截图成功/拒绝、实时转写、语音跟随（跨平台）
```

```bash
npm test                      # 单元测试
node test/e2e-answers.js      # 端到端测试：回答切换等界面逻辑（不联网、不用麦克风，约 15 秒）
node test/e2e-mock.js         # 端到端测试：转写和回答
node test/e2e-import.js       # 端到端测试：导入背景资料
node test/e2e-first-frame.js  # 真实主进程：浅色冷启动/重启的显示图像（无权限 mock）
npm run asr:server             # 启动本地流式转写服务（可选）
npm run benchmark:asr          # 转写延迟 / RTF / CER 基准
npm run test:e2e              # 跨平台 Features：确定性音频、测试宿主截图，不需要真实录屏权限
npm run dist:mac              # 打包 macOS（Apple 芯片 arm64）
npm run dist:mac:x64          # 打包 macOS（Intel x64）
npm run dist:win              # 打包 Windows（x64，可以在 Mac 上交叉打包）
```

国内网络打包前，先设置镜像：

```bash
export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

Features E2E 默认明确跳过真实录屏，只在测试宿主模拟截图；运行错误/断言失败会失败，不会转成环境跳过。真实录屏需在已授权 macOS 手工执行 `QC_E2E_REAL_SCREEN=1 node test/e2e-features.js`，未授权会仅对真实录屏用例说明 SKIP；mock 结果不能代表真实验证。CI 在现有 E2E job 内实际执行 Features，聚合依赖与权限保持原样。

跟随用例在真实采集/模拟 ASR 链路中检查已读范围与目标字相对引导带的几何位置，等待误差收敛到 2 像素以内，并通过字号控件验证重新换行后仍能对齐；超时会输出定位/滚动诊断并失败。跟随中修改字号或窗口大小时会重新定位当前已识别的字，无需等下一次转写。

默认皮肤的文字/按钮对比度在 `test/experience.test.js` 对三种背景和悬停状态计算 AA；启动主题在阻塞脚本中先同步，再异步读设置，主窗口 backgroundColor 使用同一主题。主进程的默认设置、窗口位置、服务生命周期/诊断与渲染文本/回答改写已拆为独立可测试模块。

启动 E2E 在主进程创建窗口前通过调试器注册观察，记录 ready-to-show，采集 show 和启动完成时的真实窗口图像，检查浅色背景及保存设置后的再次启动；不替换主题、IPC 或权限接口。可传入打包后的可执行文件，命令见[同身份重建说明](docs/local-rebuild.md)。PNG/JSON 和进程退出记录写入指定证据目录；截图不能证明每个中间视频帧，未签名诊断包也不能替代稳定签名、安装和 Key/TCC 验证。CI 在原有 E2E job 中增量运行源码启动测试，并保存冷启动/重启的图像、观察 JSON 与进程日志，保留所有现有门禁。

### 签名、发布与诊断

`npm run dist:mac` 仍产出 ad-hoc 开发包；所有 `dist:*` 入口均带 `--publish never`。`electron-builder.signed.js` 要求完整 `CSC_NAME=Developer ID Application: … (TEAMID)` 与匹配的公证团队，启用 hardened runtime、固定 entitlements、强制签名/公证，缺凭据明确非零退出，签名失败不回退。由操作者安全注入 `CSC_NAME`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` 后人工执行 `npm run dist:mac:signed`，不在命令行/日志写密码或提交证书。当前版本仍为 `1.2.1`、appId 仍为 `local.quietcue.app`；本轮不改版本、不创建 tag/Release、不上传产物。

```bash
npm run check:delivery                         # 无凭据配置校验；不是签名证据
node test/e2e-delivery.js ../evidence/delivery  # 真实 main/IPC + 合成秘密/保存对话框 fixture
node scripts/local-validation.js --mode device-plan \
  --checklist docs/manual-acceptance.example.json --output ../evidence/manual-plan.json
```

设置 → 服务与诊断 → **导出脱敏诊断**，由用户选择本地 JSON。仅导出应用/版本/平台、权限查询结果、引擎/服务状态、更新状态和最多 80 条分类事件；未知权限保留 unknown，识别质量保留 UNMEASURED。不会导出 Key/token、完整设置/环境、原始错误/堆栈、URL、音频、截图、会话或资料正文，也不发送远程遥测。启动异常的有限分类记录保存在 userData 下 `diagnostics/events.json`，UI 无法启动时可人工取得；不覆盖原始系统日志。目录不可写时仍需系统日志辅助定位。

hosted CI 增量执行诊断接线 E2E 和 **无签名 macOS 目录包结构/启动检查**，验证 bundle id/版本、权限说明、entitlements 配置、ASAR 与 Mach-O。它不证明真实签名、公证、真实模型或设备权限。真实模型/屏幕验证入口及两次同身份安装步骤见 [本机重建与验证](docs/local-rebuild.md)，发布文件/哈希、更新启用、失败/停用/人工回滚见 [发布清单](docs/release-checklist.md)。M1 签名与替换、M2 真机模型/音频/权限、M3 正式发布/更新均为 **MANUAL_PENDING**，不阻断工程自动交付；没有这些实操证据，不宣称生产可用。

调试用的环境变量：`QC_NO_PROTECT=1` 关闭防录屏，`QC_DEMO=1` 载入演示数据（这两个只在源码运行时生效，打包后的应用会忽略），`QC_USER_DATA=目录` 使用独立的设置目录。

---

## 许可证

[MIT](LICENSE)
