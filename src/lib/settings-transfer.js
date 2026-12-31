'use strict';
// 设置配置的导出 / 导入格式。纯函数，方便单测。

const EXPORT_FORMAT = 'quietcue-settings';
const EXPORT_VERSION = 1;
const SECRET_KEYS = ['deepseekKey', 'asrKey', 'rtKey'];

function buildExport(settings, opts = {}) {
  const src = settings && typeof settings === 'object' ? settings : {};
  const includeSecrets = Boolean(opts.includeSecrets);
  const getSecret = typeof opts.getSecret === 'function' ? opts.getSecret : (k) => src[k];
  const data = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'bounds' || k === 'displayBounds' || k === 'serviceManualFields') continue; // 窗口位置换电脑不一定适用，不导出
    if (SECRET_KEYS.includes(k)) {
      if (includeSecrets) data[k] = String(getSecret(k) || '');
      continue;
    }
    if (k === 'profiles') {
      data.profiles = (Array.isArray(v) ? v : []).map((p) => ({
        id: String((p && p.id) || ''),
        name: String((p && p.name) || ''),
        context: String((p && p.context) || ''),
        customPrompt: String((p && p.customPrompt) || ''),
      }));
    } else if (k === 'shortcuts' && v && typeof v === 'object' && !Array.isArray(v)) {
      data.shortcuts = { ...v };
    } else {
      data[k] = v;
    }
  }
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: (opts.now instanceof Date ? opts.now : new Date()).toISOString(),
    appVersion: String(opts.appVersion || ''),
    includesSecrets: includeSecrets,
    settings: data,
  };
}

function parseImport(text) {
  let doc;
  try {
    doc = JSON.parse(String(text || ''));
  } catch (_) {
    throw new Error('配置文件不是有效的 JSON');
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('配置文件格式不对');
  if (doc.format !== EXPORT_FORMAT) throw new Error('不是 QuietCue 的配置文件');
  if (doc.version !== EXPORT_VERSION) throw new Error(`不支持的配置版本：${doc.version}`);
  if (!doc.settings || typeof doc.settings !== 'object' || Array.isArray(doc.settings)) throw new Error('配置文件缺少设置内容');
  return doc;
}

module.exports = { EXPORT_FORMAT, EXPORT_VERSION, SECRET_KEYS, buildExport, parseImport };
