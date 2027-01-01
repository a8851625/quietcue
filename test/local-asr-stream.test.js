'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openLocalAsrStream } = require('../src/lib/local-asr-stream');

class FakeSocket extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.sent = [];
    this.closed = false;
    FakeSocket.last = this;
  }
  send(data) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.dispatchEvent(new Event('open'));
  }
  message(obj) {
    this.dispatchEvent(new MessageEvent('message', { data: typeof obj === 'string' ? obj : JSON.stringify(obj) }));
  }
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

test('本地流式客户端：连上之前先存声音，ready 后按顺序发送并启动', async () => {
  const events = [];
  let started = 0;
  const stream = openLocalAsrStream({
    url: 'ws://127.0.0.1:8041/v1/asr/stream',
    token: 't',
    model: 'qwen3-asr',
    WebSocketImpl: FakeSocket,
    onStart: () => started++,
    onText: (e) => events.push(['text', e]),
  });
  const ws = FakeSocket.last;
  const samples = new Float32Array(1600);
  samples[0] = 0.5;
  stream.push(samples);
  ws.open();
  const start = JSON.parse(ws.sent[0]);
  assert.equal(start.type, 'start');
  assert.equal(start.sampleRate, 16000);
  assert.equal(start.token, 't');
  ws.message({ type: 'ready' });
  assert.equal(started, 1);
  assert.equal(ws.sent.length, 2);
  assert.ok(ws.sent[1] instanceof Buffer);
  assert.equal(ws.sent[1].length, 3200);
  stream.push(new Float32Array(800));
  assert.equal(ws.sent.length, 3);
  ws.message({ type: 'partial', text: '你', beginMs: 0, endMs: 500 });
  ws.message({ type: 'final', text: '你好。', beginMs: 0, endMs: 900 });
  assert.equal(events[0][1].final, false);
  assert.equal(events[1][1].final, true);
  assert.equal(events[1][1].text, '你好。');
  stream.close();
  assert.equal(ws.closed, true);
});

test('本地流式客户端：finish 发送收尾，服务端 final/closed 正常收尾', async () => {
  let closes = 0;
  let errors = [];
  const stream = openLocalAsrStream({
    url: 'ws://127.0.0.1:8041/v1/asr/stream',
    WebSocketImpl: FakeSocket,
    onError: (m) => errors.push(m),
    onClose: () => closes++,
  });
  const ws = FakeSocket.last;
  ws.open();
  ws.message({ type: 'ready' });
  stream.finish();
  assert.equal(JSON.parse(ws.sent.at(-1)).type, 'finish');
  ws.message({ type: 'final', text: '最后一句' });
  ws.message({ type: 'closed' });
  assert.equal(closes, 1);
  assert.deepEqual(errors, []);
});

test('本地流式客户端：地址非法、服务端错误、断线都会通知', async () => {
  const errors = [];
  const bad = openLocalAsrStream({ url: 'ws://192.168.1.2:8041/x', WebSocketImpl: FakeSocket, onError: (m) => errors.push(m) });
  bad.push(new Float32Array(10));
  const stream = openLocalAsrStream({ url: 'ws://127.0.0.1:8041/x', WebSocketImpl: FakeSocket, onError: (m) => errors.push(m) });
  const ws = FakeSocket.last;
  ws.open();
  ws.message({ type: 'error', message: '服务端失败' });
  for (let i = 0; i < 20 && !errors.some((m) => m.includes('只允许')); i += 1) await wait(5);
  assert.ok(errors.some((m) => m.includes('只允许')));
  assert.ok(errors.includes('服务端失败'));
  assert.equal(stream.finish(), undefined);
});
test('local stream: ready/status capabilities, live strategy, backpressure and closed-event confirmation', () => {
  const errors = [], texts = [], statuses = []; let ready;
  const stream = openLocalAsrStream({ url: 'ws://127.0.0.1:8041/x', WebSocketImpl: FakeSocket,
    onStart: ev => ready = ev, onStatus: ev => statuses.push(ev), onText: ev => texts.push(ev), onError: e => errors.push(e) });
  const ws = FakeSocket.last; ws.open(); ws.message({ type: 'ready', adapter: 'funasr', capabilities: { streaming: true } });
  ws.message({ type: 'status', degraded: true, adapter: 'qwen' });
  assert.equal(ready.capabilities.streaming, true); assert.equal(statuses[0].adapter, 'qwen');
  stream.configure({ pauseMs: 900, sensitivity: 0.45, partialMs: 800, maxTailMs: 12000 });
  assert.deepEqual(JSON.parse(ws.sent.at(-1)), { type: 'config', pauseMs: 900, sensitivity: 0.45, partialMs: 800, maxTailMs: 12000 });
  ws.bufferedAmount = 960000; stream.push(new Float32Array(10)); assert.match(errors[0], /背压/);
  ws.message({ type: 'partial', text: 'late' }); assert.deepEqual(texts, []);
  const finishing = openLocalAsrStream({ url: 'ws://127.0.0.1:8041/x', WebSocketImpl: FakeSocket, onError: e => errors.push(e) });
  const last = FakeSocket.last; last.open(); last.message({ type: 'ready' }); finishing.finish(); last.dispatchEvent(new Event('close'));
  assert.match(errors.at(-1), /最终结果未确认/);
});
