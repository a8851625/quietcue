# 发布、更新与人工恢复清单（M3）

当前版本 `1.2.1`、appId `local.quietcue.app`、目标仓库 `a8851625/quietcue` 保持现有版本策略。本轮不升版、不打 tag、不创建 Release、不上传 DMG/ZIP、不启用正式更新或部署。清单、脚本及测试是工程能力；正式发布、稳定签名更新及回滚实操均 **MANUAL_PENDING（不阻断自动交付）**。

## 发布前，由操作者核对

- 选定源码 SHA，确认 PR 精确 head 上全部 Unit/E2E/macOS Bundle/Gate/Delivery required jobs completed+success；另保留 M1 稳定签名、公证/stapling、同身份替换和 M2 真机模型/音频/权限证据。pending/skipped/失败不作通过。
- 人工批准新版本后同步 package.json 与 lockfile 版本；发布 tag 必须为 `v版本号`，独立 release notes 的第一行标题为 `# v版本号`，列出具体变更、已知限制及未验证项，不用未完成 Unreleased 冒充完成。
- 以同一 Developer ID、TeamIdentifier、bundle id 构建 DMG/ZIP，保留 codesign/notarytool/stapler/spctl 的真实命令/退出码/结果。签名失败停止，不退回 ad-hoc；证书/密码/token 不进仓库、报告或公开日志。
- 每个架构对应 DMG、ZIP、ZIP.blockmap 与 latest-mac.yml；核对安装路径、版本、签名身份，ZIP 中应用与已核验应用一致。双架构发布时使用 builder 合并的最终 metadata，逐架构核对，不让后一次单架构构建覆盖另一个架构的 feed。
- 本地脚本检查文件、SHA256/SHA512、metadata 版本/路径/大小与 blockmap 字节覆盖，并输出可审阅清单。它不验证 blockmap 内部块校验和、真实 Apple 签名或公证，不授予发布批准。合并 feed 可在每个架构的隔离目录使用对应单架构 metadata 校验；最终合并 feed 的全部路径/哈希还须人工核对。

```bash
node scripts/release-manifest.js dist v1.2.1 ../private-release/notes.md arm64 ../evidence/release-manifest.json
```

缺文件、tag/notes 不一致、metadata/哈希/大小/blockmap 覆盖错误必须非零退出；没有真实产物时不可造一份成功清单。发布脚本不调用 GitHub API、不上传、不读取 token。发布说明和 manifest 分别绑定 notes 哈希与每个文件哈希。blockmap 的完整安全校验与差分失败回退由 electron-updater 保持；人工还需实测完整/差分更新。

Windows 如发布，核对 `QuietCue-Setup.exe`、其 `.blockmap`、`latest.yml` 的真实签名与哈希以及便携包；本轮 macOS 清单脚本不声称验证 Windows Authenticode，不改变其既有配置。

## 正式更新启用与失败处理

源地址固定为 `https://github.com/a8851625/quietcue/releases/latest`，builder provider 同仓库。macOS 仅在已打包、`signedBuild=true` 且 `releaseUpdatesEnabled=true` 时允许自更新；签名配置默认后者为 false。需要启用时，操作者先批准 feed、身份和发布策略，在不提交秘密的本地 `electron-builder.local.cjs` 中继承 signed 配置并显式设置两项 metadata，再人工构建、公证和实测：

```js
'use strict';
const signed = require('./electron-builder.signed');
module.exports = { ...signed, extraMetadata: { signedBuild: true, releaseUpdatesEnabled: true } };
```

该本地文件已忽略；agent 不创建或执行此正式启用配置。仍使用 `--publish never`。首个从 ad-hoc/本地开发身份转换的安装需要人工替换，不能用更新器绕过签名。

启动检查可在设置关闭；手动检查仍可使用。下载与安装各需用户点击，不自动下载、不在退出时自动安装。检查/下载超时、网络/认证/版本/哈希/签名错误显示受控类别，允许重新检查或打开下载页；原始错误不进入诊断包。ZIP 下载后 macOS 原生 Squirrel 必须完成签名验证才显示“重启并更新”，随后显式调用原生安装；真实身份和更新成功仍需 M3 实测。不得通过关闭签名校验、改写 sha512 或修改 installer 强行成功。

“本次停用更新”取消活动下载并忽略迟到结果，禁止本次运行继续下载/安装；重启恢复原检查设置。长期停用时关闭启动检查，并由操作者批准构建 `releaseUpdatesEnabled=false` 的同身份包/撤回不良发布；不自动修改已发布 feed。Windows 保留安装版更新资格、便携版手动下载规则。

## 人工恢复与证据

保留上一个已核验的同身份 DMG/ZIP、manifest 与版本。更新异常时停止当前更新，退出应用，操作者确认旧版与当前 userData 格式兼容、备份本机资料后手工替换到原路径，并复测 Key 解密/认证、麦克风/系统音频/截图/TCC。不自动降级、不引入数据迁移、不清除 Keychain/TCC。旧版数据兼容性未经验证时停止恢复并由维护者判断。

复制 [人工清单模板](manual-acceptance.example.json)，在 M3 记录源码 SHA、tag/版本、notes/manifest 哈希、实际签名/公证结果、审批人、上传清单、源/目标版本、更新命令或 UI 操作、退出码/观察、失败/停用/恢复结果与限制。未实际执行项保持 MANUAL_PENDING；本地合成单测和 hosted mock 不替代发布证据。
