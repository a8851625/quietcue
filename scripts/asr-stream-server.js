#!/usr/bin/env node
'use strict';
// QuietCue 本地流式转写服务：
//   ws://127.0.0.1:8041/v1/asr/stream
// 协议：客户端连上后发 {type:"start", format:"pcm", sampleRate:16000, ...}，
// 收到 {type:"ready"} 后持续发送 16k 单声道 PCM16 二进制帧，结束时发 {type:"finish"}。
// 服务端返回 {type:"partial"|"final", text, beginMs, endMs}，最后发 {type:"closed"}。
// 当前桥接后端是本地 Qwen3-ASR 的 OpenAI 兼容 HTTP 接口（滑动窗口 + 断句），
// 对 QuietCue 提供真正的持续音频流接口；以后可以替换成 FunASR/sherpa 等流式模型。

const http = require('http');
const { WebSocketServer } = require('ws');
const { createLocalAsrBridge } = require('../src/lib/local-asr-bridge');
const { getMode } = require('../src/lib/asr-modes');

function parseArg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v == null ? fallback : v;
}

function startServer({
  host = '127.0.0.1',
  port = 8041,
  qwenUrl = 'http://127.0.0.1:8000/v1/audio/transcriptions',
  apiKey = '',
  token = '',
  model = 'qwen3-asr',
  log = () => {},
} = {}) {
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(req.url === '/health' ? { service: 'quietcue-asr-stream', bridge: 'ready', backend: 'not-tested' } : { error: 'not found' }));
  });
  const wss = new WebSocketServer({ server, maxPayload: 2 * 1024 * 1024 });

  wss.on('connection', (ws) => {
    let bridge = null;
    let started = false;
    const send = (ev) => {
      if (ws.readyState === 1) ws.send(JSON.stringify(ev));
    };

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (bridge) bridge.pushPcm16(Buffer.isBuffer(data) ? data : Buffer.from(data));
        return;
      }
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch (_) {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'start') {
        if (started) return;
        started = true;
        if (token && String(msg.token || '') !== token) {
          send({ type: 'error', message: '本地流式服务 token 不对' });
          ws.close();
          return;
        }
        const mode = getMode(msg.mode);
        try {
          bridge = createLocalAsrBridge({
            endpoint: qwenUrl,
            apiKey,
            model: String(msg.model || model || 'qwen3-asr'),
            language: String(msg.language || ''),
            pauseMs: Number(msg.pauseMs) || 700,
            sensitivity: Number.isFinite(Number(msg.sensitivity)) ? Number(msg.sensitivity) : 0.5,
            partialIntervalMs: Number(msg.partialMs) || mode.streamPartialMs,
            maxTailMs: Number(msg.maxTailMs) || mode.streamMaxTailMs,
            onEvent: (ev) => { send(ev); if (ev.type === 'error') log('后端转写请求失败：检查模型、认证与后端日志'); },
          });
          send({ type: 'ready' });
        } catch (err) {
          send({ type: 'error', message: String((err && err.message) || err) });
          ws.close();
        }
      } else if (msg.type === 'finish') {
        if (!bridge) return ws.close();
        const b = bridge;
        bridge = null;
        b.finish()
          .then(() => {
            send({ type: 'closed' });
            ws.close();
          })
          .catch((err) => {
            send({ type: 'error', message: String((err && err.message) || err) });
            send({ type: 'closed' });
            ws.close();
          });
      } else if (msg.type === 'config') {
        if (bridge) bridge.setOptions({ pauseMs: msg.pauseMs, sensitivity: msg.sensitivity });
      } else if (msg.type === 'cancel') {
        if (bridge) bridge.cancel();
        bridge = null;
        ws.close();
      }
    });

    ws.on('close', () => {
      if (bridge) bridge.cancel();
      bridge = null;
    });
    ws.on('error', () => {
      if (bridge) bridge.cancel();
      bridge = null;
    });
  });

  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    wss.once('error', onError);
    server.once('error', onError);
    server.listen(port, host);
    wss.once('listening', () => {
      wss.removeListener('error', onError);
      server.removeListener('error', onError);
      const addr = server.address();
      log(`[quietcue-asr-stream] listening on ws://${host}:${addr.port}/v1/asr/stream`);
      resolve({
        wss,
        host,
        port: addr.port,
        close: () =>
          new Promise((done) => {
            for (const client of wss.clients) {
              try {
                client.terminate();
              } catch (_) {
                /* ignore */
              }
            }
            wss.close(() => server.close(() => done()));
          }),
      });
    });
  });
}

if (require.main === module) {
  const host = parseArg('--host', process.env.ASR_STREAM_HOST || '127.0.0.1');
  const port = Number(parseArg('--port', process.env.ASR_STREAM_PORT || '8041'));
  const qwenUrl = parseArg(
    '--qwen-url',
    process.env.QWEN_ASR_URL || 'http://127.0.0.1:8000/v1/audio/transcriptions'
  );
  const apiKey = parseArg('--api-key', process.env.QWEN_API_KEY || process.env.ASR_API_KEY || '');
  const token = parseArg('--token', process.env.ASR_STREAM_TOKEN || '');
  const model = parseArg('--model', process.env.QWEN_ASR_MODEL || 'qwen3-asr');
  if (!apiKey) console.warn('[quietcue-asr-stream] 警告：没有提供 --api-key 或 QWEN_API_KEY，上游可能返回 401');
  startServer({ host, port, qwenUrl, apiKey, token, model, log: console.log }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
  const stop = () => process.exit(0);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { startServer };
