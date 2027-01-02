'use strict';
const fs = require('node:fs');
const { build, version, repository, homepage } = require('../package.json');
const OWNER = 'a8851625';
function signedConfig(env = process.env) {
  const required = ['CSC_NAME', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
  const missing = required.filter(k => !env[k]?.trim());
  if (missing.length) throw new Error(`BLOCKED: 缺少签名/公证凭据变量 ${missing.join(', ')}；未执行签名`);
  const identity = /^Developer ID Application: .+ \(([A-Z0-9]{10})\)$/.exec(env.CSC_NAME);
  if (!identity || identity[1] !== env.APPLE_TEAM_ID) throw new Error('BLOCKED: CSC_NAME 必须是与 APPLE_TEAM_ID 相同团队的完整 Developer ID Application 身份；未执行签名');
  return { ...build, forceCodeSigning: true, extraMetadata: { signedBuild: true, releaseUpdatesEnabled: false },
    // electron-builder rejects the certificate-type prefix in its qualifier.
    // It selects Developer ID Application itself; retain full name and team suffix.
    mac: { ...build.mac, identity: env.CSC_NAME.replace(/^Developer ID Application: /, ''), hardenedRuntime: true, entitlements: 'assets/entitlements.mac.plist', entitlementsInherit: 'assets/entitlements.mac.plist', notarize: true } };
}
function validateConfig(config = signedConfig({ CSC_NAME: 'Developer ID Application: Fixture (ABCDEFGHIJ)', APPLE_ID: 'fixture', APPLE_APP_SPECIFIC_PASSWORD: 'fixture', APPLE_TEAM_ID: 'ABCDEFGHIJ' })) {
  if (config.appId !== 'local.quietcue.app' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('bundle id/version 不符合现有策略');
  if (!config.forceCodeSigning || !config.mac.hardenedRuntime || !config.mac.notarize || !/^.+ \([A-Z0-9]{10}\)$/.test(config.mac.identity) || /^Developer ID Application: /.test(config.mac.identity)) throw new Error('签名配置不完整');
  if (config.extraMetadata.signedBuild !== true || config.extraMetadata.releaseUpdatesEnabled !== false) throw new Error('默认更新发布开关不安全');
  for (const key of ['entitlements', 'entitlementsInherit']) {
    if (config.mac[key] !== 'assets/entitlements.mac.plist') throw new Error('entitlements 路径不符合策略');
    const plist = fs.readFileSync(config.mac[key], 'utf8');
    for (const entitlement of ['com.apple.security.cs.allow-jit', 'com.apple.security.device.audio-input']) if (!plist.includes(`<key>${entitlement}</key>\n    <true/>`)) throw new Error('缺少必需 entitlement');
  }
  if (config.publish?.owner !== OWNER || config.publish?.repo !== 'quietcue' || repository.url !== `https://github.com/${OWNER}/quietcue.git` || homepage !== `https://github.com/${OWNER}/quietcue#readme`) throw new Error('仓库/更新来源不一致');
  for (const [name, command] of Object.entries(require('../package.json').scripts)) if (name.startsWith('dist:') && !command.endsWith('--publish never')) throw new Error('打包入口必须禁止自动发布');
  return { result: 'PASS', scope: 'configuration only; no signing/notarization', version, appId: config.appId };
}
if (require.main === module) {
  try { console.log(JSON.stringify(process.argv.includes('--credentials') ? validateConfig(signedConfig()) : validateConfig())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { signedConfig, validateConfig };
