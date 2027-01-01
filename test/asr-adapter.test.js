'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocketServer } = require('ws');
const { createFunAsrAdapter, createAsrAdapter, probeAdapter } = require('../src/lib/asr-adapter');
const { startServer } = require('../scripts/asr-stream-server');
const { openLocalAsrStream } = require('../src/lib/local-asr-stream');
const { bridgeHealth } = require('../src/lib/service-manager');
const WebSocket = require('ws');
const { setTimeout: wait } = require('node:timers/promises');

async function engine(t, handler) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(r => wss.once('listening', r));
  wss.on('connection', ws => { ws.on('error', () => {}); handler(ws); });
  t.after(() => new Promise(r => { for (const ws of wss.clients) ws.terminate(); wss.close(r); }));
  return `ws://127.0.0.1:${wss.address().port}`;
}
async function until(fn) { for (let i = 0; i < 100; i++) { if (fn()) return; await wait(10); } throw new Error('event timeout'); }
function pcm(ms = 200) { const buf = Buffer.alloc(ms * 32); for (let i = 0; i < buf.length; i += 2) buf.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i); return buf; }
test('FunASR: incremental PCM, partial before finish, final preempts late/duplicate partial, session isolation', async t => {
  const received = [], events = [];
  const url = await engine(t, ws => {
    let config;
    ws.on('message', (data, binary) => {
      if (binary) { received.push(Buffer.from(data)); ws.send(JSON.stringify({ mode: '2pass-online', wav_name: config.wav_name, text: received.length === 1 ? '你' : '好' })); }
      else {
        const msg = JSON.parse(String(data));
        if (msg.is_speaking) config = msg;
        else {
          const final = { mode: '2pass-offline', wav_name: config.wav_name, text: '你好', timestamp: [[0, 400]], is_final: false };
          ws.send(JSON.stringify(final)); ws.send(JSON.stringify(final));
          ws.send(JSON.stringify({ mode: '2pass-online', wav_name: 'old-session', text: '过期会话', timestamp: [[400, 600]] }));
          ws.send(JSON.stringify({ mode: '2pass-online', text: '迟到', timestamp: [[0, 300]] }));
          ws.send(JSON.stringify({ mode: '2pass-online', text: '收尾后迟到', timestamp: [[400, 600]] }));
          ws.send(JSON.stringify({ ...final, is_final: true }));
        }
      }
    });
  });
  const adapter = createFunAsrAdapter({ engineUrl: url, onEvent: e => events.push(e) });
  const first = pcm(); adapter.pushPcm16(first); await adapter.ready; adapter.pushPcm16(first);
  await until(() => events.length === 2);
  assert.deepEqual(received, [first, first]); assert.equal(events[1].text, '你好');
  await adapter.finish(); assert.equal(events.filter(e => e.type === 'final').length, 1);
  assert.ok(!events.some(e => e.text === '迟到')); adapter.cancel();
  assert.ok(!events.some(e => /收尾后迟到/.test(e.text)));
  assert.ok(!events.some(e => /过期会话/.test(e.text)));
});
test('FunASR: cancel releases socket, late events suppressed and finish rejects', async t => {
  let socket;
  const url = await engine(t, ws => { socket = ws; });
  const events = [];
  const a = createFunAsrAdapter({ engineUrl: url, onEvent: e => events.push(e) }); await a.ready;
  a.cancel(); socket.send(JSON.stringify({ mode: '2pass-online', text: 'late' }));
  await assert.rejects(a.finish()); await until(() => socket.readyState === 3);
  assert.equal(events.length, 0);
});
test('FunASR: bounded startup/backpressure and invalid PCM error', async t => {
  const url = await engine(t, () => {});
  const events = [];
  const a = createFunAsrAdapter({ engineUrl: url, maxQueueBytes: 2, onEvent: e => events.push(e) });
  a.pushPcm16(pcm()); await assert.rejects(a.ready); assert.match(events[0].message, /队列/);
  const b = createFunAsrAdapter({ engineUrl: url, onEvent: e => events.push(e) }); await b.ready; b.pushPcm16(Buffer.alloc(1));
  assert.match(events.at(-1).message, /偶数/);
  const c = createFunAsrAdapter({ engineUrl: url, maxQueueBytes: 2, onEvent: e => events.push(e) }); await c.ready; c.pushPcm16(pcm());
  assert.match(events.at(-1).message, /背压/);
});
test('FunASR: mode strategy reaches the external engine and can change during capture', async t => {
  const configs = [];
  const url = await engine(t, ws => ws.on('message', (data, binary) => { if (!binary) configs.push(JSON.parse(String(data))); }));
  const a = createFunAsrAdapter({ engineUrl: url, partialIntervalMs: 500 }); await a.ready;
  await until(() => configs.length === 1);
  assert.deepEqual(configs[0].chunk_size, [5, 5, 5]);
  assert.equal(configs[0].audio_fs, 16000);
  a.setOptions({ partialIntervalMs: 800 }); a.setOptions({ partialIntervalMs: 1200 });
  await until(() => configs.length === 3);
  assert.deepEqual(configs.slice(1).map(c => c.chunk_size), [[5, 10, 5], [5, 15, 5]]);
  a.cancel();
});
test('Embedded bridge: slow engine handshake reports bridge reachable and engine unreachable', async t => {
  const http = require('node:http');
  const sockets = [];
  const engineServer = http.createServer(); engineServer.on('upgrade', (_req, socket) => sockets.push(socket));
  await new Promise(r => engineServer.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { for (const socket of sockets) socket.destroy(); engineServer.close(r); }));
  const srv = await startServer({ port: 0, adapter: 'funasr', engineUrl: `ws://127.0.0.1:${engineServer.address().port}` }); t.after(() => srv.close());
  const health = await bridgeHealth(fetch, `ws://127.0.0.1:${srv.port}/v1/asr/stream`);
  assert.equal(health.ok, true); assert.equal(health.engine.reachable, false);
  assert.equal(health.engine.recognition, 'not-tested');
});
test('FunASR: authentication failure is visible and falls back before any text', async t => {
  const http = require('node:http');
  const server = http.createServer(); server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'));
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => new Promise(r => server.close(r)));
  const events = [];
  const a = createAsrAdapter({ adapter: 'funasr', engineUrl: `ws://127.0.0.1:${server.address().port}`, endpoint: 'http://qwen', onEvent: ev => events.push(ev) });
  const ready = await a.ready; assert.equal(ready.streaming, false); assert.ok(events.some(e => e.type === 'status' && e.degraded)); a.cancel();
  const probe = await probeAdapter({ adapter: 'funasr', engineUrl: `ws://127.0.0.1:${server.address().port}` }); assert.equal(probe.reachable, false);
});
test('FunASR: unsupported protocol and result timeout degrade to Qwen before recognized text', async t => {
  for (const unsupported of [true, false]) {
    const url = await engine(t, ws => ws.on('message', (_data, binary) => { if (binary && unsupported) ws.send(JSON.stringify({ mode: 'offline', text: 'unsupported' })); }));
    const events = [], calls = [];
    const a = createAsrAdapter({ adapter: 'funasr', engineUrl: url, timeoutMs: 40, endpoint: 'http://qwen',
      fetchImpl: async (_url, opts) => { calls.push(opts); return new Response('{"text":"兜底"}'); }, onEvent: e => events.push(e) });
    await a.ready; a.pushPcm16(pcm(500)); await until(() => events.some(e => e.type === 'status'));
    await a.finish(); assert.equal(events.filter(e => e.type === 'final').length, 1);
    assert.equal(events.at(-1).text, '兜底'); assert.ok(calls.length > 0); a.cancel();
  }
});
test('FunASR: disconnect after text never replays committed audio; independent channels', async t => {
  const url = await engine(t, ws => ws.on('message', (_data, binary) => { if (binary) { ws.send(JSON.stringify({ mode: '2pass-online', text: '文字' })); setTimeout(() => ws.close(), 10); } }));
  let rest = 0;
  const events = [[], []];
  const streams = events.map(e => createAsrAdapter({ adapter: 'funasr', engineUrl: url, endpoint: 'http://qwen', fetchImpl: () => { rest++; }, onEvent: ev => e.push(ev) }));
  await Promise.all(streams.map(s => s.ready)); streams.forEach(s => s.pushPcm16(pcm()));
  await until(() => events.every(e => e.some(ev => ev.type === 'error')));
  assert.equal(rest, 0); assert.ok(events.every(e => e.filter(ev => ev.type === 'partial').length === 1)); streams.forEach(s => s.cancel());
});
test('Embedded bridge: capability health is handshake only, real adapter partial/final/closed order', async t => {
  const url = await engine(t, ws => ws.on('message', (data, binary) => {
    if (binary) ws.send(JSON.stringify({ mode: '2pass-online', text: 'hello' }));
    else if (JSON.parse(String(data)).is_speaking === false) ws.send(JSON.stringify({ mode: '2pass-offline', text: 'hello', is_final: true }));
  }));
  const capabilities = await probeAdapter({ adapter: 'funasr', engineUrl: url });
  assert.equal(capabilities.reachable, true); assert.equal(capabilities.recognition, 'not-tested');
  const srv = await startServer({ port: 0, adapter: 'funasr', engineUrl: url }); t.after(() => srv.close());
  const health = await (await fetch(`http://127.0.0.1:${srv.port}/health`)).json(); assert.equal(health.engine.streaming, true);
  const events = [];
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('bridge timeout')), 2000);
    const s = openLocalAsrStream({ url: `ws://127.0.0.1:${srv.port}/v1/asr/stream`, WebSocketImpl: WebSocket,
      onStart: info => { assert.equal(info.adapter, 'funasr'); s.push(new Float32Array(1600).fill(0.1)); },
      onText: e => { events.push(e); if (!e.final) s.finish(); },
      onError: reject, onClose: () => { clearTimeout(timeout); resolve(); } });
  });
  assert.deepEqual(events.map(e => e.final), [false, true]);
});
