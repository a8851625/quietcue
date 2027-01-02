# 本机轻量 ASR MVP

本机轻量选项使用固定 TinyASR API v10、单线程 SIMD WASM 和每通道独立 Node Worker。源码和二进制修订、模型修订、下载大小与压缩 SHA256 在 `src/vendor/tinyasr/source.json`；许可文本和归属随应用资源分发。默认配置仍保留原引擎，Qwen/FunASR 保留为可选或显式兜底路径。当前没有真实语音质量结论，不宣称替代 Qwen3 或生产可用。

设置 → 转写服务 → 本机轻量 tinyasr；引导也可选择本机轻量。首次依次安装 Silero VAD、tinylid、中文模型，之后断网可识别，无需 ASR 地址/Key、Rust 或本机服务。仅离线转写时关闭“自动回答”，即可在未填写 LLM Key 时开始监听；语音跟随始终无需 LLM Key。AI 回答仍需单独配置 LLM，开启自动回答的监听会检查该配置。简体/繁体使用同一中文模型；英文需额外下载 en-ru-uk 模型。本 MVP 只提供中文与英文入口，不打包所有语言。模型压缩参考：中文约 35.5 MiB、tinylid 约 3.7 MiB、VAD 约 1.8 MiB、tinypar 约 0.7 MiB；实际解压占用以界面为准。上游“约 120 MiB 常驻”不是 QuietCue 双通道测量。

下载只访问清单中的固定 Hugging Face 修订。离线导入用原始官方 `zh.tzf.gz`、`silero_vad.onnx.gz`、`tinylid.bin.gz`（可选 `en-ru-uk.tzf.gz` / `tinypar.tpar.gz`），不要重压缩；版本/大小/SHA256 不匹配会拒绝。下载和导入先有界解压到临时目录，再原子激活索引，失败清理临时文件、保留旧安装。gzip 是单文件，不接受 zip/tar 或归档路径；模型存在时还校验解压文件哈希。下载可取消；监听/跟随占用时更新与删除被拒绝。新模型版本由后续源码更新固定清单，不从不可信远端清单加载运行时代码。

选择 Qwen 或 FunASR 兜底后，在高级设置配置对应兼容服务/引擎地址及认证。缺失/损坏模型、加载失败会显示原因与实际降级引擎。只在未输出任何文字时重放最多 30 秒 PCM；输出过 partial 后失败会停止本路，避免重复。没有兜底时明确停止，修复模型后重新监听。原 `asrFallback` 云端选择不变。

`commit` 映射为确认文字；`partial` 更新临时文字；`replace` 修正当前会话全文与词级时间戳，已触发回答不再次触发。EOU 只辅助断句，确认文字仍等待现有 pauseMs/场景策略，再经过只答对方、噪声/回声、未确认与重复过滤。跟随用同一本机入口，词级时间戳随 IPC 保留。背景资料最多 6000 字符传给上下文偏置；切换语言后重新应用。

API v10 每次识别必须锁定一种语言。自动模式用 Silero 过滤语音，再按上游 1/2/5/10/20 秒、0.85/0.75/0.6/0.6/0.6 置信门槛调用 tinylid；已确认语言需至少 0.8 才切换。候选只包括已安装模型，中文只选一种书写变体。切换时丢弃旧会话并重放首次最多 30 秒，用全文修正隔离重复结果；超过重放界限需要重新监听。中英混说仍受模型训练影响，语言检测不证明混说质量。

诊断区分模型存在/完整性、加载成功与真实识别未测；显示 Worker 加载耗时、WASM 线性内存容量、Worker JS heap 和本次首字/最终延迟。缺指标显示未知，WASM 内存容量包含分配器预留，进程 RSS 包含 Electron/其他 Worker，不能当单引擎占用。

## 迭代六决策与真实证据

**KEEP_DEFAULT / MANUAL_PENDING**：当前工作区没有任务提供的授权真实音频、固定模型缓存或真实后端运行证据，未执行真实语音实验。保持 `asrProvider=deepseek`、`asrAdapter=qwen`、`tinyasrFallback=''`；设置与引导将 tinyasr 标为离线/低资源可选、非默认。低资源是使用定位，尚无 CPU、常驻内存或耗电优势结论。中文、英文、中英混说、远场/噪声与术语 CER、首字/最终延迟、RTF、失败率、双通道资源均为 UNMEASURED。没有据此修改冷 Worker、SIMD、语言切换重放或默认引擎。

仓库只保存执行方案、固定目标与确定性回归测试。协议 fixture、生成音、静音 WASM smoke 不证明真实识别质量；新增策略测试使用内存中的策略样例，不调用真实模型，不生成可发布的真实结果。

## 可复现基准（本地 / self-hosted）

所有 `LOCAL_*` 为操作者自行替换的仓库外路径或版本，以下命令是计划，**不是已执行证据**。音频、清单、授权说明、参考/识别转写、完整报告、stdout 与后台日志仅留本机，不提交 Git，不进入安装包。认证使用 `ASR_API_KEY` / `QWEN_API_KEY` 环境变量，避免写入命令行。

1. 在目标硬件上准备获授权真实的 16k 单声道 PCM16 WAV。输入 JSON 顶层为 `evidence: {kind: "real", authorized: true}` 和 `files`；每文件有唯一 `id`、相对 `path`、非空 `reference`、`source`、`license`、匿名 `speakers` 数组、`language`（`zh-Hans` / `zh-Hant` / `en` / `auto`）与 `tags`。标签覆盖 `zh`、`en`、`mixed`、`noise`/`noisy`/`far-field` 至少一种，以及 `terminology`；可多标签。使用实际授权记录，勿沿用模板文本或把生成音标为真实。准备脚本验证 WAV 与元数据，添加 SHA256；执行器再次校验 SHA256。授权真实性仍需人工确认。
2. **跑测前**审阅并固定 `docs/tinyasr-thresholds.json`。目标保持 CER ≤ 0.20、失败率 0、首字 p95 ≤ 1500ms、最终 p95 ≤ 2500ms、平均 RTF ≤ 1、每通道 WASM 容量 p95 ≤ 256 MiB。复制 `docs/tinyasr-confirmation.example.json` 到本机，填入规范化 JSON SHA256、UTC `confirmedAt` 并显式设置 `accepted=true`。确认覆盖策略（示例：每组至少两个不同音频、两个匿名说话人、10 秒，每配置至少三次）；重复同一音频或改 ID 不增加样本数。不能在跑测后确认、放宽门槛或缩小覆盖。Qwen/FunASR 使用各自提前确认的门槛文件，保留相同通用目标，移除 tinyasr 专属 WASM 指标。
3. 使用同一清单、同一机器/电源状态、语言/上下文、`balanced`、100ms chunk、实时送入，顺序运行三引擎。模型/后端实际版本和启动参数保留在本机。固定 tinyasr 版本/压缩 SHA256/许可归属不变。缓存状态未观测则写 UNMEASURED；不把修改条件标签当成环境一致。清单中上下文/段落偏置仅 tinyasr 支持，三方比较先统一禁用；`low` / `accurate` 仅 WS 后端支持，tinyasr 固定 beam=1，拒绝用未实现的模式标注跑测。

```sh
npm run benchmark:plan -- --output LOCAL_PLAN.json
npm run benchmark:corpus -- LOCAL_INPUT.json LOCAL_MANIFEST.json
# 将输出填到本机确认文件；每个门槛文件分别计算，确认时间须早于跑测
node -e "console.log(require('./src/lib/asr-evidence').digest(require('./docs/tinyasr-thresholds.json')))"

npm run benchmark:asr -- --engine tinyasr --model-dir LOCAL_MODEL_CACHE \
  --manifest LOCAL_MANIFEST.json --runs 3 --mode balanced --chunk-ms 100 \
  --thresholds docs/tinyasr-thresholds.json --confirmation LOCAL_TINY_CONFIRMATION.json \
  --output LOCAL_TINY.json --summary LOCAL_TINY_SUMMARY.json
```

先以 Qwen 配置现有 `npm run asr:server` 桥接，指向实际 Qwen3 REST 服务；完成后重启为 FunASR 2pass 配置，保留启动命令/版本。下面是应用 PCM 路径比较，Qwen 后端仍是 REST 快照。`LOCAL_BACKEND_PROFILE.json` 为 `{schemaVersion:1, hardware:{platform,os,arch,cpu,memory}}`，记录后端所在主机的实际硬件；与执行器硬件字段/值一致才可比较响应。该记录由操作者提供，不能证明后端 CPU/RSS 或缓存状态。未提供时后端硬件为 UNMEASURED。

```sh
npm run benchmark:asr -- --engine qwen --transport ws \
  --url ws://127.0.0.1:8041/v1/asr/stream \
  --engine-version ACTUAL_QWEN_RUNTIME --model-version ACTUAL_QWEN_MODEL \
  --backend-profile LOCAL_BACKEND_PROFILE.json --manifest LOCAL_MANIFEST.json --runs 3 \
  --thresholds LOCAL_QWEN_THRESHOLDS.json --confirmation LOCAL_QWEN_CONFIRMATION.json \
  --output LOCAL_QWEN.json --summary LOCAL_QWEN_SUMMARY.json

npm run benchmark:asr -- --engine funasr --transport ws \
  --url ws://127.0.0.1:8041/v1/asr/stream \
  --engine-version ACTUAL_FUNASR_RUNTIME --model-version ACTUAL_FUNASR_MODELS \
  --backend-profile LOCAL_BACKEND_PROFILE.json --manifest LOCAL_MANIFEST.json --runs 3 \
  --thresholds LOCAL_FUNASR_THRESHOLDS.json --confirmation LOCAL_FUNASR_CONFIRMATION.json \
  --output LOCAL_FUNASR.json --summary LOCAL_FUNASR_SUMMARY.json

npm run benchmark:decision -- LOCAL_TINY.json LOCAL_QWEN.json LOCAL_FUNASR.json
# 可单独比较；不兼容/未测任何比较部分都会非零退出，但完整报告仍写入
npm run benchmark:asr -- --engine tinyasr --model-dir LOCAL_MODEL_CACHE \
  --manifest LOCAL_MANIFEST.json --runs 3 --thresholds docs/tinyasr-thresholds.json \
  --confirmation LOCAL_TINY_CONFIRMATION.json --compare LOCAL_QWEN.json --output LOCAL_COMPARE.json
```

`npm run verify:local -- --mode real-model` 也支持 `--transport`（Qwen/FunASR 默认 ws）、`--confirmation`、`--compare`、`--backend-profile`、`--language`、`--chunk-ms`、`--asr-mode` 和 `--baseline`。公开验证报告仅导出脱敏汇总，完整 benchmark 写入旁边的 `.private-benchmark.json`。缺少语料的基准入口返回非零、MANUAL_PENDING 和 null 指标；缺模型/损坏/空文字/超时/实际 adapter 不符计失败尝试，不能成为真实模型通过。未确认门槛或覆盖不足可完成指标采集，但 `evidence` 保持 MANUAL_PENDING；入口退出 0 本身不等于真实证据通过。

## 比较口径、摘要与判定

逐尝试、逐文件、标签组和固定场景组保留加权 CER（忽略大小写、空白、标点/符号）、失败率、首字/最终 p50/p95、RTF、加载、事件数量和资源汇总。统计缺值为 null，缺失观测不能按 0 或用部分样本代替全量门槛。全量及每组均检查预设目标，单样例、单语言、身份占位、降级、mock、未确认/迟确认门槛、脏源码身份或覆盖不足不能支持更换默认。

`--baseline` 是严格同引擎同条件；`--compare` 按部分给出 MEASURED / INCOMPATIBLE / UNMEASURED：

- 质量要求同清单哈希、重复次数、语言、上下文和模式。不同引擎/模型身份分别保留。
- 首字/最终响应再要求同硬件、后端硬件、送入节奏、chunk、SSE 与计时边界。tinyasr/WS 从 ready 后首个有声 PCM 到首文字，最终从音频送完到最后 final（已在送完前 final 则下限为 0）；直接 REST/SSE 从上传起点计时，JSON-only 首字未测，不能和 PCM 流混比。REST 身份仅为操作者声明；WS 核对实际 adapter，并拒绝降级。
- 端到端 RTF 含连接/加载/实时等待，tinyasr 每次冷 Worker，WS 外部服务生命周期不同，且 OS/服务缓存未观测。因此即使质量/响应可比，也拒绝直接给出三方端到端 RTF 性能结论。
- 进程 CPU 为每尝试 delta（ms），RSS 为 50ms 及结束采样峰值（bytes，非连续硬件峰值）；tinyasr 进程包含 ASR，WS/REST 客户端不含后端。Worker heap/WASM 为运行时快照，WASM 是容量而非常驻内存，CPU 线程接口不可用为 null。外部后端 CPU/RSS、热模型复用、语言切换次数和耗电保持 UNMEASURED；握手耗时不当后端模型加载耗时。partial/final/replace 计数辅助人工观察，不代表质量或实时承诺。

`--summary LOCAL_SUMMARY.json` 使用白名单生成可审计脱敏摘要：源码 SHA、清单/门槛/硬件/语言与外部版本哈希、tinyasr 固定修订、分组样本数量/时长、指标、判定、脱敏命令模板和实际退出码。SHA 对应脏工作区时不能当提交证据。完整命令与原始报告留本机；公开摘要不含路径、文件 ID、正文、授权来源/姓名、凭据、URL 或原始错误。摘要写入后由操作者审阅，再选择性提交聚合文件；本轮未提交真实报告。

`benchmark:decision` 重新核验三份报告的真实来源、门槛确认、完整目标和全部场景覆盖，按可比较的质量/响应评估。缺数据/目标失败/条件不符返回 KEEP_DEFAULT；充分证据且两类指标均不逊于双方才返回 EVIDENCE_SUPPORTS_TINYASR_REVIEW，供人工产品审阅和后续默认配置变更使用，命令不修改用户设置。当前没有充分证据支持任何语言/场景的质量或性能推荐。

`node scripts/tinyasr-smoke.js MODEL_CACHE` 可补充真实模型静音、上下文、双通道加载和释放证据，`--download` 显式下载固定模型；这不验证语音质量。本轮不触发模型下载、不扩展原生多平台打包、不改发布或签名配置。

## 人工验收（不阻断自动交付）

MANUAL_PENDING：目标设备上的真实识别质量、混说/噪声/术语、应用内下载/断网、真实麦克风/系统声音的双通道内存/CPU/电量，以及签名、公证、Keychain/TCC、录屏权限和发布验证。WASM/真实模型的静音加载 smoke 不代表真实识别质量。
