'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const modes = require('../src/lib/asr-modes');
const { mergePartialText } = require('../src/lib/stable-text');
const { createAsrMetrics } = require('../src/lib/asr-metrics');
const { validateAsrStreamUrl, isUsableAsrStreamUrl } = require('../src/lib/asr-stream-url');
const { normalizeAsrMode, normalizeAsrFallback, normalizeSettings } = require('../src/lib/settings');

test('转写模式：三档参数递增，未知值回退到均衡', () => {
  assert.deepEqual(modes.ORDER, ['low', 'balanced', 'accurate']);
  assert.ok(modes.getMode('low').partialIntervalMs < modes.getMode('balanced').partialIntervalMs);
  assert.ok(modes.getMode('balanced').partialTailMs < modes.getMode('accurate').partialTailMs);
  assert.equal(modes.normalizeMode('weird'), 'balanced');
  assert.equal(modes.getMode(undefined).name, 'balanced');
});

test('临时文字合并：扩展保留，短前缀不擦掉，全新假设可纠正', () => {
  assert.equal(mergePartialText('', '你好'), '你好');
  assert.equal(mergePartialText('你好', '你好世界'), '你好世界');
  assert.equal(mergePartialText('你好世界', '你好'), '你好世界');
  assert.equal(mergePartialText('你好世界', '你好世界啊'), '你好世界啊');
  assert.equal(mergePartialText('你好世界', '您好世界'), '您好世界');
});

test('转写指标：统计请求、取消、分位数和重置', () => {
  const m = createAsrMetrics();
  m.record('batch', true, 100);
  m.record('batch', true, 300);
  m.record('batch', false, 50, { cancelled: true });
  m.record('batch', false, 200);
  m.bump('partialEvents', 3);
  m.bump('fallbacks');
  const s = m.snapshot();
  assert.equal(s.requests, 4);
  assert.equal(s.ok, 2);
  assert.equal(s.cancelled, 1);
  assert.equal(s.errors, 1);
  assert.equal(s.partialEvents, 3);
  assert.equal(s.fallbacks, 1);
  assert.equal(s.p50Ms, 100);
  assert.equal(s.p95Ms, 300);
  assert.equal(s.maxMs, 300);
  m.reset();
  assert.equal(m.snapshot().requests, 0);
});

test('本地流式地址：只允许本机 ws 或任意 wss', () => {
  assert.equal(validateAsrStreamUrl('ws://127.0.0.1:8041/v1/asr/stream'), '');
  assert.equal(validateAsrStreamUrl('ws://localhost:8041/x'), '');
  assert.equal(validateAsrStreamUrl('ws://[::1]:8041/x'), '');
  assert.equal(validateAsrStreamUrl('wss://asr.example.com/stream'), '');
  assert.match(validateAsrStreamUrl('ws://192.168.1.2:8041/x'), /只允许/);
  assert.match(validateAsrStreamUrl('http://127.0.0.1:8041'), /ws:\/\//);
  assert.equal(isUsableAsrStreamUrl(''), false);
  assert.equal(isUsableAsrStreamUrl('ws://127.0.0.1:8041/x'), true);
});

test('设置归一：asrMode 和 asrFallback 只接受已知值', () => {
  assert.equal(normalizeAsrMode('low'), 'low');
  assert.equal(normalizeAsrMode('accurate'), 'accurate');
  assert.equal(normalizeAsrMode('bad'), 'balanced');
  assert.equal(normalizeAsrFallback('deepseek'), 'deepseek');
  assert.equal(normalizeAsrFallback('openai'), 'openai');
  assert.equal(normalizeAsrFallback('realtime'), '');
  const out = normalizeSettings({ asrMode: 'bad', asrFallback: 'bad' }, { asrMode: 'balanced', asrFallback: '' });
  assert.equal(out.asrMode, 'balanced');
  assert.equal(out.asrFallback, '');
});
