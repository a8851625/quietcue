'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTranscriptionCollector } = require('../src/lib/transcribe-stream');
const { createSSEParser } = require('../src/lib/sse');

test('转写流：累计 delta，并在 done 时给出最终文本', () => {
  const deltas = [];
  const c = createTranscriptionCollector((delta, full) => deltas.push([delta, full]));
  c.onData(JSON.stringify({ type: 'transcript.text.delta', delta: '你' }));
  c.onData(JSON.stringify({ type: 'transcript.text.delta', delta: '好' }));
  c.onData(JSON.stringify({ type: 'transcript.text.done', text: '你好。' }));
  assert.deepStrictEqual(deltas, [['你', '你'], ['好', '你好'], ['。', '你好。']]);
  assert.equal(c.text, '你好。');
  assert.equal(c.error, '');
});

test('转写流：SSE 跨块、多行和 [DONE] 都能处理', () => {
  const deltas = [];
  const c = createTranscriptionCollector((delta, full) => deltas.push([delta, full]));
  const parser = createSSEParser((data) => c.onData(data));
  parser.push('data: {"type":"transcript.text.delta","delta":"A"}\n\ndata: {"type":"transcript.text.delta","delta":"B"}\n');
  parser.push('\n');
  parser.push('data: [DONE]\n\n');
  parser.end();
  assert.deepStrictEqual(deltas, [['A', 'A'], ['B', 'AB']]);
  assert.equal(c.text, 'AB');
});

test('转写流：只有 done 没有 delta 时直接得到完整文本', () => {
  const deltas = [];
  const c = createTranscriptionCollector((delta, full) => deltas.push([delta, full]));
  c.onData(JSON.stringify({ type: 'transcript.text.done', text: '完整一句。' }));
  assert.deepStrictEqual(deltas, [['完整一句。', '完整一句。']]);
  assert.equal(c.text, '完整一句。');
});

test('转写流：服务端错误事件被记录下来', () => {
  const c = createTranscriptionCollector(() => {});
  c.onData(JSON.stringify({ error: { message: 'model busy' } }));
  assert.equal(c.error, 'model busy');
  const c2 = createTranscriptionCollector(() => {});
  c2.onData(JSON.stringify({ type: 'error', message: 'bad audio' }));
  assert.equal(c2.error, 'bad audio');
});

test('转写流：忽略非 JSON 的心跳 / 注释数据', () => {
  const c = createTranscriptionCollector(() => {});
  c.onData('keep-alive');
  c.onData('[DONE]');
  assert.equal(c.text, '');
  assert.equal(c.error, '');
});
