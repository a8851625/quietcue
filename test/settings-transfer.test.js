'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildExport, parseImport, EXPORT_FORMAT, EXPORT_VERSION } = require('../src/lib/settings-transfer');

const sample = {
  deepseekKey: 'enc:aaa',
  asrKey: 'enc:bbb',
  rtKey: '',
  opacity: 0.82,
  theme: 'auto',
  fontSize: 18,
  onboarded: true,
  bounds: { x: 10, y: 20, width: 440, height: 640 },
  profiles: [
    { id: 'default', name: '默认', context: '背景资料', customPrompt: '额外要求', ignored: 'x' },
    { id: 'p2', name: '第二套', context: '第二份', customPrompt: '' },
  ],
  activeProfile: 'p2',
  shortcuts: { ask: 'CommandOrControl+Shift+Enter' },
};

test('buildExport：默认不导出 API Key 和窗口位置', () => {
  const doc = buildExport(sample, { getSecret: (k) => (k === 'deepseekKey' ? 'sk-plain' : ''), appVersion: '1.2.1' });
  assert.equal(doc.format, EXPORT_FORMAT);
  assert.equal(doc.version, EXPORT_VERSION);
  assert.equal(doc.includesSecrets, false);
  assert.equal(doc.appVersion, '1.2.1');
  assert.equal('deepseekKey' in doc.settings, false);
  assert.equal('asrKey' in doc.settings, false);
  assert.equal('rtKey' in doc.settings, false);
  assert.equal('bounds' in doc.settings, false);
  assert.equal(doc.settings.opacity, 0.82);
  assert.equal(doc.settings.theme, 'auto');
  assert.equal(doc.settings.activeProfile, 'p2');
  assert.deepEqual(doc.settings.profiles, [
    { id: 'default', name: '默认', context: '背景资料', customPrompt: '额外要求' },
    { id: 'p2', name: '第二套', context: '第二份', customPrompt: '' },
  ]);
});

test('buildExport：勾选包含 API Key 时导出明文', () => {
  const doc = buildExport(sample, {
    includeSecrets: true,
    getSecret: (k) => ({ deepseekKey: 'sk-plain', asrKey: 'asr-plain', rtKey: '' }[k] || ''),
  });
  assert.equal(doc.includesSecrets, true);
  assert.equal(doc.settings.deepseekKey, 'sk-plain');
  assert.equal(doc.settings.asrKey, 'asr-plain');
  assert.equal(doc.settings.rtKey, '');
});

test('parseImport：拒绝非法 JSON、错误格式和版本', () => {
  assert.throws(() => parseImport('{'), /不是有效的 JSON/);
  assert.throws(() => parseImport('[]'), /格式不对/);
  assert.throws(() => parseImport(JSON.stringify({ format: 'other', version: 1, settings: {} })), /不是 QuietCue/);
  assert.throws(() => parseImport(JSON.stringify({ format: EXPORT_FORMAT, version: 99, settings: {} })), /不支持的配置版本/);
  assert.throws(() => parseImport(JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, settings: null })), /缺少设置内容/);
});

test('导出后再解析：设置和背景资料完整保留', () => {
  const doc = buildExport(sample, { includeSecrets: true, getSecret: (k) => ({ deepseekKey: 'sk-plain', asrKey: 'asr-plain' }[k] || '') });
  const parsed = parseImport(JSON.stringify(doc));
  assert.deepEqual(parsed.settings.profiles, doc.settings.profiles);
  assert.equal(parsed.settings.deepseekKey, 'sk-plain');
  assert.equal(parsed.settings.shortcuts.ask, 'CommandOrControl+Shift+Enter');
});
