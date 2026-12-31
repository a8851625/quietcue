# macOS 同身份重建与验证（人工执行）

本轮提供稳定本地签名的可审阅配置方案。仓库默认 `dist:mac` 仍是 ad-hoc；这里的步骤尚未在本轮执行，不代表签名、安装或权限链路已验证。现有正式签名并公证入口保持原样；不自动 tag、Release、公证、上传或更新。

拥有稳定的 Developer ID Application 身份后，由操作者在本机准备证书，在仓库根目录另建临时的 `electron-builder.local.cjs`（不要提交本地配置、证书或凭据）：

```js
'use strict';
const { build } = require('./package.json');
if (!process.env.CSC_NAME || process.env.CSC_NAME === '-') {
  throw new Error('请指定稳定的 Developer ID Application 签名身份 CSC_NAME');
}
module.exports = {
  ...build,
  forceCodeSigning: true,
  publish: null,
  extraMetadata: { signedBuild: false }, // 本地签名不授予应用内自动更新资格
  mac: {
    ...build.mac,
    identity: process.env.CSC_NAME,
    hardenedRuntime: true,
    entitlements: 'assets/entitlements.mac.plist',
    entitlementsInherit: 'assets/entitlements.mac.plist',
    notarize: false,
  },
};
```

操作者确认配置后执行 `CSC_NAME='Developer ID Application: … (TEAMID)' npx electron-builder --config electron-builder.local.cjs --mac --arm64 --publish never`；Intel 使用 `--x64`。保持 `appId=local.quietcue.app`、证书身份和安装路径不变。签名失败必须修复，不退回 ad-hoc；本地未公证安装仍可能需要在访达右键打开。不要在输出或记录中包含 Key、证书密码。

1. 记录提交 SHA、应用版本、macOS 版本、构建命令与退出码。运行 `codesign --verify --deep --strict --verbose=2 dist/mac-arm64/QuietCue.app` 和 `codesign -dv --verbose=4 dist/mac-arm64/QuietCue.app`，记录 Identifier、TeamIdentifier 与 Authority；不要将未公证的 Gatekeeper 拒绝解释成签名成功。路径按构建实际输出调整。
2. 退出旧实例，手工替换安装至同一路径。打开应用，填 API Key，使用测试连接确认能读取与认证；使用两步引导授权并试音，再真实监听麦克风与系统声音，验证真实截图。首次从 ad-hoc 切换稳定身份可能仍需重新授权/填 Key。
3. 用同一身份再次构建并退出、替换安装。重新打开后检查 Key 无解密警告、测试连接成功、TCC 已授权状态及实际音频/截图可用，记录是否再次弹窗。不要重置 TCC 或删除钥匙串来制造结果。
4. 保存浅色设置后退出重启，观察首个可见帧；在两块显示器间移动/退出/重启，拔掉一块或改变工作区，检查窗口可见与记忆回退。源码或 mock 结果不能代替此安装验证。

### 自动采集打包后的启动图像

以下为无需签名身份的诊断构建，不用于验证签名或替换正式安装。输出目录使用工作区证据目录，不提交构建产物。由仓库根目录运行：

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --arm64 --dir --publish never \
  --config.mac.identity=null --config.directories.output=../evidence/macos-startup/package
node test/e2e-first-frame.js ../evidence/macos-startup/frames \
  ../evidence/macos-startup/package/mac-arm64/QuietCue.app/Contents/MacOS/QuietCue
```

测试使用打包应用的真实 main、preload 和页面，以隔离的空 Key 设置启动，通过主进程调试器在窗口创建前注册观察；不启用 QC_DEV、不模拟权限、不请求系统录屏或麦克风。记录 ready-to-show，分别保存冷启动和同设置重启的 show/settled PNG、背景色、应用路径、图像亮色占比与进程退出码。只在应用按原逻辑显示窗口后截图，避免提前采集隐藏内容改变 Chromium 的 capturer count 和显示事件。它检查窗口显示时的实际图像，不能证明两个截图之间的每个视频帧，不冒充逐帧录屏。人工安装后的视觉观察仍需保留。

### 稳定签名记录

“已授权”只说明可开展人工操作。验收记录须绑定实际源码 SHA、稳定身份及同一安装路径，并保留两次构建和 codesign 命令的真实退出码/输出。首次安装记录 Key 测试连接、麦克风/系统声音/截图的实际结果；同身份二次构建替换后，记录 Key 是否能解密和认证、这三项是否仍可用、是否再次弹出授权。仅有权限状态、桥接健康或 mock 不足以通过。记录中不要包含 API Key、证书内容或密码。缺少这些实操记录时，稳定重建仍是未验证。

真实 Qwen3-ASR / 本机 LLM 另行记录端点、模型名、服务版本与结果（不含密钥）。一键诊断中的桥接健康、静音接口测试和真实语音质量是不同证据。此流程为人工补充验证，未执行项须保留“未验证”，不能据此宣称完整迭代已交付。
