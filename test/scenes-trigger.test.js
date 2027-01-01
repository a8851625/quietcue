'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PRESETS, resolveScene, createSceneSelector } = require('../src/lib/scenes');
const { evaluateTrigger } = require('../src/lib/auto-trigger');
const { createDefaults } = require('../src/lib/default-settings');
const { normalizeSettings } = require('../src/lib/settings');
const { buildExport, parseImport } = require('../src/lib/settings-transfer');
test('scenes: normalized defaults, four presets, manual precedence, stable automatic selection', () => {
  const { DEFAULTS } = createDefaults();
  assert.equal(normalizeSettings({ asrScene: 'invalid', asrAdapter: 'unknown' }, DEFAULTS).asrScene, 'default');
  assert.equal(resolveScene(DEFAULTS).pauseMs, 700);
  for (const name of Object.keys(PRESETS)) {
    const effective = resolveScene({ ...DEFAULTS, asrScene: name }, 'noisy');
    assert.equal(effective.pauseMs, PRESETS[name].pauseMs); assert.equal(effective.scene, name);
    const imported = normalizeSettings(parseImport(JSON.stringify(buildExport({ ...DEFAULTS, asrScene: name }))).settings, DEFAULTS);
    assert.equal(imported.asrScene, name);
  }
  let clock = 0; const selector = createSceneSelector({ now: () => clock }); const auto = { ...DEFAULTS, asrScene: 'auto' };
  assert.equal(selector.observe(auto, { text: '你好' }), 'default');
  for (let i = 0; i < 3; i++) selector.observe(auto, { text: '请自我介绍' });
  assert.equal(selector.current, 'interview');
  for (let i = 0; i < 3; i++) selector.observe(auto, { noiseRatio: 0.9 });
  assert.equal(selector.current, 'interview'); clock = 11000;
  assert.equal(selector.observe(auto, { noiseRatio: 0.9 }), 'noisy');
  assert.equal(selector.observe({ asrScene: 'meeting' }, { noiseRatio: 1 }), 'meeting');
  selector.reset(); assert.equal(selector.current, 'default');
});
test('new settings: bounded values and export/import/restart normalization', () => {
  const { DEFAULTS } = createDefaults();
  const settings = normalizeSettings({ asrScene: 'interview', autoTrigger: 'conservative', asrAdapter: 'funasr', asrEngineUrl: 'file://bad', contextBudgetTokens: Infinity, contextMaxChars: -10, transcriptMaxChars: 99999, vadSensitivity: 2 }, DEFAULTS);
  assert.equal(settings.asrEngineUrl, DEFAULTS.asrEngineUrl); assert.equal(settings.contextBudgetTokens, 48000); assert.equal(settings.contextMaxChars, 0); assert.equal(settings.transcriptMaxChars, 30000); assert.equal(settings.vadSensitivity, 1);
  const imported = normalizeSettings(parseImport(JSON.stringify(buildExport(settings))).settings, DEFAULTS);
  assert.equal(imported.autoTrigger, 'conservative'); assert.equal(imported.asrAdapter, 'funasr'); assert.equal(imported.asrScene, 'interview');
});
test('automatic trigger: mixed language, short explicit questions, narration, groups, rhetorical, duplicate/stale/echo/noise', () => {
  const check = (text, options = {}, extra = {}) => evaluateTrigger({ who: 'them', text, id: 2, resolvedAt: 1000, ...extra }, { now: 1000, ...options }).trigger;
  for (const text of ['你呢？', '你可以吗？', '请介绍一下你的项目', 'Can you explain 这个 API？', '你觉得这个方案怎么样？']) assert.equal(check(text, { scene: 'meeting', policy: 'conservative' }), true, text);
  for (const text of ['难道这不是显而易见的吗？', '大家有什么问题？', '接下来有请小王介绍一下', '小王，你怎么看？', '张三，你怎么看？', 'Alice, can you explain?', 'Hey Alice, can you explain?', '我先介绍一下为什么这样设计？', 'Who doesn\'t want success?', 'Any questions?', '谢谢大家的观看']) assert.equal(check(text), false, text);
  assert.equal(check('请问，你怎么看？'), true);
  assert.equal(check('什么时候上线？', { scene: 'meeting' }), false);
  assert.equal(check('什么时候上线？'), true);
  assert.equal(check('你呢？', {}, { who: 'me' }), false); assert.equal(check('你呢？', {}, { pending: true }), false);
  assert.equal(check('你呢？', {}, { echo: true }), false); assert.equal(check('你呢？', { now: 20000 }), false);
  assert.equal(check('你呢？', { recent: [{ id: 1, who: 'them', text: '你呢？', resolvedAt: 900, autoAnswered: true }] }), false);
});
