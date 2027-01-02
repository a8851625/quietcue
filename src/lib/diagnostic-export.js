'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Free-form errors may contain credentials and private bodies. Persist categories only.
function errorSummary(error) {
  const message = String(error?.message || error || '');
  const category = /signature|codesign|certificate|签名/i.test(message) ? 'signature'
    : /checksum|sha512|integrity|校验/i.test(message) ? 'integrity'
    : /timeout|timed out|超时/i.test(message) ? 'timeout'
    : /401|403|auth|认证/i.test(message) ? 'authentication'
    : /network|fetch|ENOTFOUND|ECONN|网络/i.test(message) ? 'network' : 'operation';
  return { category };
}
const choice = (value, allowed) => allowed.includes(value) ? value : 'unknown';
const version = value => /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(value || '') ? value : 'unknown';
function diagnosticBundle(input = {}) {
  const s = input.service || {}, u = input.update || {};
  return {
    schemaVersion: 1, application: 'QuietCue', version: version(input.version),
    platform: choice(input.platform, ['darwin', 'win32', 'linux']), arch: choice(input.arch, ['arm64', 'x64', 'ia32']),
    packaged: input.packaged === true, signedBuild: input.signedBuild === true,
    permissions: Object.fromEntries(['mic', 'screen'].map(k => [k, choice(input.permissions?.[k], ['granted', 'denied', 'restricted', 'not-determined'])])),
    engine: choice(input.engine, ['qwen', 'funasr', 'tinyasr', 'deepseek', 'openai', 'realtime']), recognition: 'UNMEASURED',
    service: { running: s.running === true, healthy: s.healthy === true, source: choice(s.source, ['内嵌', '外部/端口占用', '未配置']),
      port: Number.isInteger(s.port) && s.port > 0 && s.port < 65536 ? s.port : null, adapter: choice(s.engine?.adapter, ['qwen', 'funasr', 'tinyasr']) },
    update: { status: choice(u.status, ['', 'available', 'downloading', 'ready', 'error', 'disabled']), selfUpdate: u.selfUpdate === true },
    events: (Array.isArray(input.events) ? input.events : []).slice(-80).map(e => ({
      time: /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(e.time || '') ? e.time : null,
      scope: choice(e.scope, ['startup', 'service', 'update', 'export']),
      category: choice(e.category, ['started', 'ready', 'operation', 'signature', 'integrity', 'timeout', 'authentication', 'network']),
    })), manualAcceptance: 'MANUAL_PENDING',
  };
}
function createDiagnosticStore(file) {
  let events = [];
  try { events = diagnosticBundle({ events: JSON.parse(fs.readFileSync(file, 'utf8')).events }).events; } catch (_) { /* first start */ }
  function record(scope, error, category) {
    events = diagnosticBundle({ events: [...events, { time: new Date().toISOString(), scope, ...(category ? { category } : errorSummary(error)) }] }).events;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, events }), { mode: 0o600 }); } catch (_) { /* may lack write access */ }
  }
  return { record, snapshot: () => events.map(e => ({ ...e })) };
}
async function exportDiagnostics({ choose, input, write = fs.promises.writeFile }) {
  try {
    const picked = await choose();
    if (picked.canceled || !picked.filePath) return { ok: true, canceled: true };
    await write(picked.filePath, JSON.stringify(diagnosticBundle(input), null, 2) + '\n', { mode: 0o600 });
    return { ok: true };
  } catch (_) { return { ok: false, error: '诊断导出失败：检查保存目录与磁盘空间' }; }
}
module.exports = { errorSummary, diagnosticBundle, createDiagnosticStore, exportDiagnostics };
