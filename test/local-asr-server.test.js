'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const { startServer } = require('../scripts/asr-stream-server');

function speechPcm16(ms, amp = 0.1) {
  const n = Math.round((16000 * ms) / 1000);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.sin((2 * Math.PI * 440 * i) / 16000) * amp;
    buf.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return buf;
}

function startMockQwen(text) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const body =
        `data: ${JSON.stringify({ type: 'transcript.text.delta', delta: text })}\n\n` +
        `data: ${JSON.stringify({ type: 'transcript.text.done', text })}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(body);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('本地流式服务：持续发送 PCM，收到 partial/final 并正常收尾', async () => {
  const qwen = await startMockQwen('你好世界');
  const srv = await startServer({
    host: '127.0.0.1',
    port: 0,
    qwenUrl: `http://127.0.0.1:${qwen.port}/v1/audio/transcriptions`,
    apiKey: 'test-key',
    token: 'secret',
  });
  const events = [];
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/asr/stream`);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.on('message', (data) => events.push(JSON.parse(String(data))));
  ws.send(JSON.stringify({ type: 'start', format: 'pcm', sampleRate: 16000, token: 'secret', pauseMs: 400, partialMs: 150, maxTailMs: 2000 }));
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (events.some((e) => e.type === 'ready')) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
  });
  ws.send(speechPcm16(400));
  await new Promise((r) => setTimeout(r, 120));
  ws.send(Buffer.alloc(16000)); // 500ms 静音触发断句
  ws.send(JSON.stringify({ type: 'finish' }));
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('等待 closed 超时')), 3000);
    const timer = setInterval(() => {
      if (events.some((e) => e.type === 'closed')) {
        clearInterval(timer);
        clearTimeout(timeout);
        resolve();
      }
    }, 10);
  });
  ws.close();
  await srv.close();
  await new Promise((r) => qwen.server.close(r));
  assert.ok(events.some((e) => e.type === 'partial'), JSON.stringify(events));
  assert.ok(events.some((e) => e.type === 'final' && e.text === '你好世界'), JSON.stringify(events));
  assert.ok(events.some((e) => e.type === 'closed'));
});

test('本地流式服务：token 不对时返回错误并关闭', async () => {
  const srv = await startServer({ host: '127.0.0.1', port: 0, token: 'secret' });
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/asr/stream`);
  const events = [];
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.on('message', (data) => events.push(JSON.parse(String(data))));
  ws.send(JSON.stringify({ type: 'start', token: 'wrong' }));
  await new Promise((resolve) => setTimeout(resolve, 80));
  await srv.close();
  assert.ok(events.some((e) => e.type === 'error' && e.message.includes('token')));
});
