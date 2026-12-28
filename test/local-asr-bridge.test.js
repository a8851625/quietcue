'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalAsrBridge, pcm16ToFloat32 } = require('../src/lib/local-asr-bridge');

function speechPcm16(ms, amp = 0.1) {
  const n = Math.round((16000 * ms) / 1000);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.sin((2 * Math.PI * 440 * i) / 16000) * amp;
    buf.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return buf;
}

function silentPcm16(ms) {
  return Buffer.alloc(Math.round((16000 * ms) / 1000) * 2);
}

function sseResponse(text) {
  const body =
    `data: ${JSON.stringify({ type: 'transcript.text.delta', delta: text })}\n\n` +
    `data: ${JSON.stringify({ type: 'transcript.text.done', text })}\n\n`;
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

test('PCM16 转浮点：归一化并处理半个采样', () => {
  const buf = Buffer.alloc(4);
  buf.writeInt16LE(16384, 0);
  buf.writeInt16LE(-16384, 2);
  const f = pcm16ToFloat32(buf);
  assert.equal(f.length, 2);
  assert.ok(Math.abs(f[0] - 0.5) < 0.01);
  assert.ok(Math.abs(f[1] + 0.5) < 0.01);
});

test('本地流式桥：说话中发 partial，停顿后发 final', async () => {
  let clock = 1000;
  const calls = [];
  const events = [];
  const bridge = createLocalAsrBridge({
    endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions',
    apiKey: 'k',
    model: 'qwen3-asr',
    pauseMs: 400,
    partialIntervalMs: 200,
    maxTailMs: 4000,
    now: () => clock,
    fetchImpl: async (_url, opts) => {
      calls.push(opts);
      const text = calls.length === 1 ? '你好' : '你好世界。';
      return sseResponse(text);
    },
    onEvent: (ev) => events.push(ev),
  });
  const speech = speechPcm16(700);
  bridge.pushPcm16(speech.subarray(0, 6400));
  clock += 250;
  bridge.pushPcm16(speech.subarray(6400, 12800));
  await new Promise((r) => setTimeout(r, 20));
  const partials = events.filter((e) => e.type === 'partial');
  assert.ok(partials.length >= 1, JSON.stringify(events));
  assert.equal(partials[0].text, '你好');
  assert.equal(calls.length, 1);
  // 停顿超过 pauseMs 触发断句
  bridge.pushPcm16(silentPcm16(500));
  await bridge.finish();
  const finals = events.filter((e) => e.type === 'final');
  assert.equal(finals.length, 1, JSON.stringify(events));
  assert.equal(finals[0].text, '你好世界。');
  assert.ok(finals[0].endMs >= finals[0].beginMs);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].headers.Authorization === 'Bearer k');
});

test('本地流式桥：结束时 flush 最后一句，取消后不再发事件', async () => {
  const events = [];
  const bridge = createLocalAsrBridge({
    endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions',
    partialIntervalMs: 5000,
    fetchImpl: async () => sseResponse('最后一句'),
    onEvent: (ev) => events.push(ev),
  });
  bridge.pushPcm16(speechPcm16(500));
  await bridge.finish();
  assert.deepEqual(
    events.filter((e) => e.type === 'final').map((e) => e.text),
    ['最后一句']
  );

  const events2 = [];
  const b2 = createLocalAsrBridge({
    endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions',
    partialIntervalMs: 10,
    fetchImpl: () => new Promise(() => {}),
    onEvent: (ev) => events2.push(ev),
  });
  b2.pushPcm16(speechPcm16(500));
  b2.cancel();
  await b2.finish();
  assert.equal(events2.length, 0);
});
