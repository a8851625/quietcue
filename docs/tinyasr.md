# 本机轻量 ASR MVP

本机轻量选项使用固定 TinyASR API v10、单线程 SIMD WASM 和每通道独立 Node Worker。源码和二进制修订、模型修订、下载大小与压缩 SHA256 在 `src/vendor/tinyasr/source.json`；许可文本和归属随应用资源分发。默认配置仍保留原引擎，Qwen/FunASR 是高准确或显式兜底选项。当前没有真实语音质量结论，不宣称替代 Qwen3 或生产可用。

设置 → 转写服务 → 本机轻量 tinyasr；引导也可选择本机轻量。首次依次安装 Silero VAD、tinylid、中文模型，之后断网可识别，无需 ASR 地址/Key、Rust 或本机服务。仅离线转写时关闭“自动回答”，即可在未填写 LLM Key 时开始监听；语音跟随始终无需 LLM Key。AI 回答仍需单独配置 LLM，开启自动回答的监听会检查该配置。简体/繁体使用同一中文模型；英文需额外下载 en-ru-uk 模型。本 MVP 只提供中文与英文入口，不打包所有语言。模型压缩参考：中文约 35.5 MiB、tinylid 约 3.7 MiB、VAD 约 1.8 MiB、tinypar 约 0.7 MiB；实际解压占用以界面为准。上游“约 120 MiB 常驻”不是 QuietCue 双通道测量。

下载只访问清单中的固定 Hugging Face 修订。离线导入用原始官方 `zh.tzf.gz`、`silero_vad.onnx.gz`、`tinylid.bin.gz`（可选 `en-ru-uk.tzf.gz` / `tinypar.tpar.gz`），不要重压缩；版本/大小/SHA256 不匹配会拒绝。下载和导入先有界解压到临时目录，再原子激活索引，失败清理临时文件、保留旧安装。gzip 是单文件，不接受 zip/tar 或归档路径；模型存在时还校验解压文件哈希。下载可取消；监听/跟随占用时更新与删除被拒绝。新模型版本由后续源码更新固定清单，不从不可信远端清单加载运行时代码。

选择 Qwen 或 FunASR 兜底后，在高级设置配置对应兼容服务/引擎地址及认证。缺失/损坏模型、加载失败会显示原因与实际降级引擎。只在未输出任何文字时重放最多 30 秒 PCM；输出过 partial 后失败会停止本路，避免重复。没有兜底时明确停止，修复模型后重新监听。原 `asrFallback` 云端选择不变。

`commit` 映射为确认文字；`partial` 更新临时文字；`replace` 修正当前会话全文与词级时间戳，已触发回答不再次触发。EOU 只辅助断句，确认文字仍等待现有 pauseMs/场景策略，再经过只答对方、噪声/回声、未确认与重复过滤。跟随用同一本机入口，词级时间戳随 IPC 保留。背景资料最多 6000 字符传给上下文偏置；切换语言后重新应用。

API v10 每次识别必须锁定一种语言。自动模式用 Silero 过滤语音，再按上游 1/2/5/10/20 秒、0.85/0.75/0.6/0.6/0.6 置信门槛调用 tinylid；已确认语言需至少 0.8 才切换。候选只包括已安装模型，中文只选一种书写变体。切换时丢弃旧会话并重放首次最多 30 秒，用全文修正隔离重复结果；超过重放界限需要重新监听。中英混说仍受模型训练影响，语言检测不证明混说质量。

诊断区分模型存在/完整性、加载成功与真实识别未测；显示 Worker 加载耗时、WASM 线性内存容量、Worker JS heap 和本次首字/最终延迟。缺指标显示未知，WASM 内存容量包含分配器预留，进程 RSS 包含 Electron/其他 Worker，不能当单引擎占用。

## 真实基准（本地 / self-hosted）

先按 README 的语料流程准备获授权的 16k 单声道 PCM16 WAV 和清单，固定门槛后运行：

```sh
npm run benchmark:asr -- --engine tinyasr --model-dir /path/to/userData/tinyasr-models \
  --manifest local-manifest.json --language zh-Hans --runs 3 \
  --thresholds docs/tinyasr-thresholds.json --output local-tinyasr.json
```

门槛为待验证目标：CER ≤ 0.20、失败率 0、首字 p95 ≤ 1500ms、最终 p95 ≤ 2500ms、RTF 平均 ≤ 1、WASM 容量 p95 ≤ 256 MiB/通道。这些不是产品承诺；未测、缺指标或未达门槛保持 UNMEASURED/FAIL。真实中文、英文、混说、远场/噪声与术语准确率结果为 MANUAL_PENDING；没有可随仓库分发的真实语料。确定性测试宿主只证明协议、模型管理、IPC 和汇总。

`node scripts/tinyasr-smoke.js MODEL_CACHE` 可补充真实模型静音、上下文、双通道加载和释放证据，`--download` 显式下载必需文件；这不验证语音识别质量。

每次尝试创建冷 Worker；OS 文件缓存可能已热，热模型复用延迟保持未测。报告包含逐文件/标签/全量加权 CER、所有尝试失败率、首字/最终分位数、RTF、实际引擎与模型版本、加载、WASM 容量/Worker heap、Worker CPU（平台支持 threadCpuUsage 时）和进程 CPU/RSS。RTF 含加载、实时送入等待及推理；`--no-realtime` 可测快速送入，但不能与实时条件直接比较。

`--baseline` 仍严格要求同引擎同条件；`--compare other.json` 是单独跨引擎比较，保留双方身份，要求语料/硬件/送入与计时条件一致，不混用 REST 上传口径。tinyasr stream 与 WS 都按首个有声 PCM/音频送完计时。真实性能若不达标，记录差距后评估原生 sidecar；本任务不扩展原生打包。

## 人工验收（不阻断自动交付）

MANUAL_PENDING：目标设备上的真实识别质量、混说/噪声/术语、应用内下载/断网、真实麦克风/系统声音的双通道内存/CPU/电量，以及签名、公证、Keychain/TCC、录屏权限和发布验证。WASM/真实模型的静音加载 smoke 不代表真实识别质量。
