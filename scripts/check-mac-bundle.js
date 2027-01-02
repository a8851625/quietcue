'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const asar = require('@electron/asar');
const { version } = require('../package.json');
const { validateConfig } = require('./delivery-config');
function checkBundle(appPath) {
  if (!appPath) throw new Error('Usage: node scripts/check-mac-bundle.js PATH/QuietCue.app');
  validateConfig();
  const contents = path.join(appPath, 'Contents');
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(contents, 'Info.plist')], { encoding: 'utf8' }));
  if (plist.CFBundleIdentifier !== 'local.quietcue.app' || plist.CFBundleShortVersionString !== version || plist.CFBundleVersion !== version) throw new Error('包 bundle id/version 不一致');
  for (const key of ['NSMicrophoneUsageDescription', 'NSAudioCaptureUsageDescription', 'NSScreenCaptureUsageDescription']) if (!plist[key]?.trim()) throw new Error(`包缺少 ${key}`);
  if (plist.CFBundleExecutable !== 'QuietCue') throw new Error('可执行文件不一致');
  const binary = path.join(contents, 'MacOS', plist.CFBundleExecutable);
  fs.accessSync(binary, fs.constants.X_OK);
  const executableType = execFileSync('/usr/bin/file', [binary], { encoding: 'utf8' });
  if (!executableType.includes('Mach-O')) throw new Error('不是 macOS 可执行文件');
  const archive = path.join(contents, 'Resources', 'app.asar');
  const files = asar.listPackage(archive).map(f => f.replace(/^\//, ''));
  for (const file of ['package.json', 'src/main.js', 'src/preload.js', 'src/renderer/index.html', 'src/renderer/app.js', 'src/renderer/audio.js', 'src/lib/update.js', 'src/lib/diagnostic-export.js', 'src/lib/asr-adapter.js', 'src/lib/tinyasr-worker.js', 'src/vendor/tinyasr/tinyasr.wasm', 'scripts/asr-stream-server.js']) {
    if (!files.includes(file) || !asar.extractFile(archive, file).length) throw new Error(`app.asar 缺少 ${file}`);
  }
  const metadata = JSON.parse(asar.extractFile(archive, 'package.json'));
  if (metadata.version !== version || metadata.main !== 'src/main.js' || metadata.signedBuild !== false || metadata.releaseUpdatesEnabled !== false) throw new Error('诊断包元数据不一致');
  return { result: 'PASS', scope: 'unsigned bundle structure only', version, appId: plist.CFBundleIdentifier, signing: 'MANUAL_PENDING' };
}
if (require.main === module) { try { console.log(JSON.stringify(checkBundle(process.argv[2]))); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { checkBundle };
