'use strict';
// 设置和请求管理里的纯逻辑，从 main.js 拆出来方便单测。

const RANGES = {
  pauseMs: [400, 1500],
  vadSensitivity: [0, 1],
  contextBudgetTokens: [4096, 128000],
  contextMaxChars: [0, 100000],
  transcriptMaxChars: [0, 30000],
  answerLineHeight: [1.2, 2],
  answerMaxWidth: [280, 960],
};

const THEMES = ['dark', 'light', 'auto'];
const ASR_MODES = ['low', 'balanced', 'accurate'];
const ASR_FALLBACKS = ['', 'deepseek', 'openai'];

function normalizeTheme(value) {
  return THEMES.includes(value) ? value : 'dark';
}

function normalizeAsrMode(value) {
  return ASR_MODES.includes(value) ? value : 'balanced';
}

function normalizeAsrFallback(value) {
  return ASR_FALLBACKS.includes(value) ? value : '';
}

// 有范围限制的数字夹到范围内，其他原样返回
function clampSetting(key, value) {
  const range = RANGES[key];
  return range ? Math.min(range[1], Math.max(range[0], value)) : value;
}

// 把设置文件里的内容补成完整设置
function normalizeSettings(raw, defaults) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = { ...defaults, ...src, shortcuts: { ...defaults.shortcuts, ...(typeof src.shortcuts === 'object' ? src.shortcuts : {}) } };
  for (const k of Object.keys(RANGES).filter(k => k in defaults)) out[k] = clampSetting(k, Number.isFinite(out[k]) ? out[k] : defaults[k]);
  if ('theme' in defaults) out.theme = normalizeTheme(out.theme);
  if ('asrScene' in defaults) out.asrScene = require('./scenes').normalizeScene(out.asrScene);
  if ('autoTrigger' in defaults) out.autoTrigger = require('./auto-trigger').normalizeTrigger(out.autoTrigger);
  if ('asrAdapter' in defaults) out.asrAdapter = ['qwen', 'funasr', 'tinyasr'].includes(out.asrAdapter) ? out.asrAdapter : 'qwen';
  if ('tinyasrLanguage' in defaults) out.tinyasrLanguage = ['auto', 'zh-Hans', 'zh-Hant', 'en'].includes(out.tinyasrLanguage) ? out.tinyasrLanguage : defaults.tinyasrLanguage;
  if ('tinyasrFallback' in defaults) out.tinyasrFallback = ['', 'qwen', 'funasr'].includes(out.tinyasrFallback) ? out.tinyasrFallback : '';
  if ('tinyasrParagraph' in defaults) out.tinyasrParagraph = typeof out.tinyasrParagraph === 'boolean' ? out.tinyasrParagraph : defaults.tinyasrParagraph;
  if ('asrProvider' in defaults) out.asrProvider = ['deepseek', 'openai', 'realtime', 'tinyasr'].includes(out.asrProvider) ? out.asrProvider : defaults.asrProvider;
  if ('asrEngineUrl' in defaults) {
    try { const u = new URL(out.asrEngineUrl); if (!['ws:', 'wss:'].includes(u.protocol) || u.username || u.password) throw new Error(); out.asrEngineUrl = u.href; }
    catch (_) { out.asrEngineUrl = defaults.asrEngineUrl; }
  }
  if ('asrMode' in defaults) out.asrMode = normalizeAsrMode(out.asrMode);
  if ('asrFallback' in defaults) out.asrFallback = normalizeAsrFallback(out.asrFallback);
  if ('serviceManualFields' in defaults) out.serviceManualFields = String(src.serviceManualFields || '').split(',').filter(k => ['asrBaseUrl', 'asrStreamUrl', 'asrModel', 'asrProvider', 'deepseekBaseUrl', 'chatModel'].includes(k)).join(',');
  if ('hudMinimal' in defaults) out.hudMinimal = typeof src.hudMinimal === 'boolean' ? src.hudMinimal : defaults.hudMinimal;
  if ('displayBounds' in defaults) out.displayBounds = require('./window-state').normalizeMemory(src.displayBounds);
  // 加这个字段之前就填过 Key 的是老用户，不用再走新手引导
  if (typeof src.onboarded !== 'boolean') out.onboarded = Boolean(src.deepseekKey || src.asrKey);
  return out;
}

// 发起新回答时要中断哪些进行中的回答；keepId 是要保留的那个
function idsToAbort(activeIds, id, keepId) {
  return [...activeIds].filter((x) => x !== id && !(typeof keepId === 'string' && x === keepId));
}

module.exports = { clampSetting, normalizeSettings, idsToAbort, normalizeTheme, normalizeAsrMode, normalizeAsrFallback };
