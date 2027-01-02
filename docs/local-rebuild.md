# macOS 同身份重建与本机/self-hosted 验证

本文件是人工执行方案，M1/M2/M3 均为 **MANUAL_PENDING（不阻断自动交付）**。本轮自动化检查证明配置、协议、诊断和无签名包结构，不证明 Apple 签名、公证、Keychain/TCC、真实语音或生产发布。保持 appId `local.quietcue.app`、现有版本策略和原安装路径；不重置 TCC、不删除钥匙串、不模拟权限制造成功。

## 1. 稳定签名与公证（M1，人工执行）

操作者在已授权 macOS 上安装同一 Developer ID Application 证书，或通过安全环境注入 `CSC_LINK`/`CSC_KEY_PASSWORD`。另安全注入以下变量：完整 `CSC_NAME=Developer ID Application: 名称 (10位TEAMID)`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。不将变量值写进 shell 命令历史、配置、报告或日志，不开启 `set -x`，不提交证书/密码/Key/token。配置只报缺少的变量名。

```bash
npm ci
npm run check:delivery                  # 合成身份配置检查，不签名
node scripts/delivery-config.js --credentials  # 仅人工检查所需变量，不检查证书可用性
npm run dist:mac:signed                 # 人工批准后执行，arm64，--publish never
# Intel 由操作者选择：
npx electron-builder --config electron-builder.signed.js --mac --x64 --publish never
```

`electron-builder.signed.js` 固定 hardened runtime、`assets/entitlements.mac.plist`（JIT、audio-input）、forceCodeSigning 和 notarize；完整身份与公证团队必须一致。builder 自己选择 Developer ID Application 证书类型，配置传入去掉类型前缀的完整名称及团队后缀，避免 builder 拒绝带前缀的 qualifier。缺证书或签名/公证错误必须停止，不能改为 `identity=-`、禁用签名或继续发布。本轮不执行上述人工命令。默认 `dist:mac` 的 ad-hoc 包仅供开发，不作为稳定身份或公证证据。

构建成功后，对真实产物执行并逐条记录命令、退出码和脱敏输出（x64 调整实际路径）：

```bash
QC_APP=dist/mac-arm64/QuietCue.app
codesign --verify --deep --strict --verbose=2 "$QC_APP"
codesign -dv --verbose=4 "$QC_APP"
codesign -d --entitlements :- "$QC_APP"
xcrun stapler validate "$QC_APP"
spctl --assess --type execute --verbose=4 "$QC_APP"
xcrun stapler validate dist/QuietCue-mac-arm64.dmg
```

核对 Identifier=`local.quietcue.app`、Authority、TeamIdentifier、runtime、entitlements；保留 builder 内部真实 codesign/notarytool 的命令与脱敏结果及公证 submission id/Accepted。需要额外 stapling 时由操作者执行 `xcrun stapler staple` 再 validate。notarytool 不成功、缺 stapling 或 Gatekeeper 拒绝均不算通过。不把无签名结构检查或单独 codesign verify 冒充公证成功。

## 2. 两次同身份构建与原路径替换（M1）

1. 记录 A 的源码 SHA、版本、macOS/硬件、完整签名身份/TeamIdentifier、appId、原安装路径以及上述每条命令的结果。退出旧实例，由操作者替换原路径（通常为 `/Applications/QuietCue.app`），不得移动到另一安装路径后声称同路径验证。
2. 首次从 ad-hoc 切换稳定身份可能重新授权/填 Key。正常启动应用，确认 safeStorage/Keychain 无解密警告，使用“测试连接”完成 API Key 认证；不要导出 Key 或完整 settings。分别试音并真实监听麦克风、播放已授权音频验证系统声音，再真实截图提问；记录屏幕/TCC 状态、是否弹窗及实际采集结果。权限状态、桥接健康和静音接口结果不能代替采集。
3. 保留 A 的已知良好签名包，选定 B 的源码 SHA，以**同一身份、appId、原路径**再次构建、公证和核验。退出应用并替换，保留原 userData/Keychain/TCC，不删除缓存来制造成功。
4. B 启动后不重新输入 Key，先检查解密状态与 API Key 再认证。复测麦克风、系统声音、截图/录屏，记录 TCC 是否再次弹窗、是否需要重启及实际结果。任一项未操作保留 MANUAL_PENDING；失败按实记录 FAIL，不通过重置权限修饰结果。
5. 保存浅色主题、重启观察首个可见帧；在两块显示器间移动/重启，拔屏或改变工作区检查可见性与位置恢复。这是安装后的补充观察，源码截图不能替代。

复制 [人工清单模板](manual-acceptance.example.json) 到仓库外，将 A/B 的每条真实命令、exitCode、脱敏 observation、applicationVersion、osHardware、identityTeam、installationPath 填入 M1 的 evidence，并填写实际 sourceSha。A/B 可分别保留独立证据记录；模板只有完整实操后才改 PASS。缺少记录保持 MANUAL_PENDING。

## 3. 无签名包结构与启动（自动路径）

以下显式禁用签名/公证与发布，在隔离证据目录生成目录包，不替换真实安装：

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --config electron-builder.unsigned.js \
  --mac --arm64 --dir --publish never --config.directories.output=../evidence/macos/package
node scripts/check-mac-bundle.js ../evidence/macos/package/mac-arm64/QuietCue.app
node test/e2e-first-frame.js ../evidence/macos/frames \
  ../evidence/macos/package/mac-arm64/QuietCue.app/Contents/MacOS/QuietCue
```

测试使用打包应用的真实 main、preload 和页面，以隔离的空 Key 设置启动，通过主进程调试器在窗口创建前注册观察；不启用 QC_DEV、不模拟权限、不请求系统录屏或麦克风。记录 ready-to-show，分别保存冷启动和同设置重启的 show/settled PNG、背景色、应用路径、图像亮色占比与进程退出码。只在应用按原逻辑显示窗口后截图，避免提前采集隐藏内容改变 Chromium 的 capturer count 和显示事件。它检查窗口显示时的实际图像，不能证明两个截图之间的每个视频帧，不冒充逐帧录屏。人工安装后的视觉观察仍需保留。

macOS hosted CI 的 `Gate / macOS Bundle (unsigned structure)` 实际执行这三步并纳入 Gate/Delivery 聚合。该包标记 `signedBuild=false`、`releaseUpdatesEnabled=false`，不得分发。无证书结构校验不调用 codesign/notarytool；无权限运行 Electron 时如实保留非零退出与限制，继续可运行单测，由 CI 执行界面检查。测试用 QC_NO_SANDBOX 仅作用于测试启动参数，不改正式应用权限/沙箱配置。

## 4. 本机/self-hosted 回归入口（M2）

入口不安装真实引擎、不下载私有语料、不自动授权。操作者部署真实 Qwen3/FunASR，准备已授权的 16k 单声道 PCM16 WAV 清单/参考/哈希和本机门槛。Key 只从 `QWEN_API_KEY`/`ASR_API_KEY` 安全环境取得。使用已有 tinyasr 模型缓存可补充真实 tinyasr；真实加载或静音不等于语音质量通过。

```bash
# hosted/本地 fixture：只标 MOCK_PASS
node scripts/local-validation.js --mode mock --output ../evidence/mock-report.json
# 真 Qwen3 REST（参数中的版本必须替换为实际值）
node scripts/local-validation.js --mode real-model --engine qwen \
  --manifest ../private-corpus/manifest.json --thresholds ../private-corpus/thresholds.json \
  --engine-version ACTUAL_RUNTIME --model-version ACTUAL_MODEL \
  --url http://127.0.0.1:8000/v1/audio/transcriptions --runs 3 --output ../evidence/qwen.json
# 真 FunASR 增量 PCM，通过已配置 FunASR 的桥接，降级不得算成功
node scripts/local-validation.js --mode real-model --engine funasr \
  --manifest ../private-corpus/manifest.json --thresholds ../private-corpus/thresholds.json \
  --engine-version ACTUAL_RUNTIME --model-version ACTUAL_MODEL \
  --url ws://127.0.0.1:8041/v1/asr/stream --runs 3 --output ../evidence/funasr.json
# 真实 tinyasr 缓存/模型，作为补充
node scripts/local-validation.js --mode real-model --engine tinyasr \
  --manifest ../private-corpus/manifest.json --thresholds ../private-corpus/thresholds.json \
  --model-dir ../private-model-cache --runs 3 --output ../evidence/tinyasr.json
# 已授权 macOS 的真实截图：保持系统权限/捕获接口，LLM 为 mock，不测试真实音频
node scripts/local-validation.js --mode real-screen --output ../evidence/screen.json
# 校验人工清单格式并导出待办，不执行权限/设备操作
node scripts/local-validation.js --mode device-plan \
  --checklist docs/manual-acceptance.example.json --output ../evidence/device-plan.json
```

入口输出源码 SHA、应用版本、OS/CPU/内存、脱敏命令、真实子命令退出码、状态与限制。模型报告仅在授权语料、非空门槛、成功尝试/实际版本齐全且评估通过时标 MODEL_THRESHOLD_PASS；入口的真实引擎声明与部署版本由操作者负责核对，不能从协议响应自动证明底层模型身份，M2 仍需人工证据；没有质量阈值、缺模型/音频/版本或降级须非零退出，不能标真实 PASS。截图跳过也非零退出，SCREEN_CAPTURE_PASS 只证明该次捕获，不证明全程录屏排除、Keychain/TCC 保留或真实音频。`*.private-benchmark.json` 含逐文件转写/参考和输入信息，必须留在受控本机，不能作为公开 CI artifact 或提交。入口摘要不复制这些正文；人工补充引擎部署版本、语料授权/哈希、基线、条件与限制。

真麦克风/系统音频及 TCC 由 M1/M2 操作者在原安装应用中分别执行：确认输入设备，录入已授权语句并观察转写；播放已授权音频并单独开启系统声音；截图提问和实际会议共享/系统录屏查看窗口排除效果。记录命令或具体 UI 操作、真实结果、版本/硬件/权限与再授权情况；不采集私人会议或为了报告保存音频/截图。self-hosted 机器运行同一入口并保留本机证据，无需将证书或私有语料注入 hosted CI。

## 5. 更新、发布与回滚（M3）

参见 [发布清单](release-checklist.md)。签名包默认 `releaseUpdatesEnabled=false`，身份稳定仍不能自动授予正式 feed/发布资格；正式启用由操作者批准并真实验证。M3 未完成时保持 MANUAL_PENDING，不创建 tag/Release、不上传 DMG/ZIP。签名/公证/设备/发布缺少外部实操证据不阻断本轮代码自动交付。
