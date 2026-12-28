'use strict';
// 本地流式转写客户端：持续发送 PCM16，接收 ready / partial / final / closed 事件。
// 只在主进程用，WebSocket 实现可注入，方便单测。

const { floatToPcm16 } = require('./asr-stream');
const { validateAsrStreamUrl } = require('./asr-stream-url');

const START_TIMEOUT_MS = 8000;
const FINISH_TIMEOUT_MS = 6000;
const MAX_QUEUE_BYTES = 16000 * 2 * 30;

function openLocalAsrStream({
  url,
  token = '',
  model,
  language,
  mode,
  pauseMs,
  sensitivity,
  partialMs,
  maxTailMs,
  WebSocketImpl = globalThis.WebSocket,
  onStart = () => {},
  onText = () => {},
  onError = () => {},
  onClose = () => {},
}) {
  const bad = validateAsrStreamUrl(url);
  let state = 'connecting'; // connecting → running → finishing → closed
  let queue = [];
  let queued = 0;
  let timer = null;
  let ws;

  const close = (error) => {
    if (state === 'closed') return;
    state = 'closed';
    clearTimeout(timer);
    queue = [];
    queued = 0;
    try {
      if (ws) ws.close();
    } catch (_) {
      /* 已经关了 */
    }
    if (error) onError(error);
    onClose();
  };

  if (bad) {
    setImmediate(() => close(bad));
    return { push() {}, finish() {}, close: () => close() };
  }
  if (typeof WebSocketImpl !== 'function') {
    setImmediate(() => close('当前环境不支持 WebSocket'));
    return { push() {}, finish() {}, close: () => close() };
  }

  try {
    ws = new WebSocketImpl(url);
  } catch (err) {
    setImmediate(() => close(`本地流式连接失败：${err.message}`));
    return { push() {}, finish() {}, close: () => close() };
  }
  ws.binaryType = 'arraybuffer';
  timer = setTimeout(() => close('本地流式连接超时，检查本地流式服务是否启动'), START_TIMEOUT_MS);

  ws.addEventListener('open', () => {
    try {
      ws.send(
        JSON.stringify({
          type: 'start',
          format: 'pcm',
          sampleRate: 16000,
          channels: 1,
          model: model || 'qwen3-asr',
          language: language || '',
          mode: mode || 'balanced',
          pauseMs: pauseMs || 700,
          sensitivity: sensitivity == null ? 0.5 : sensitivity,
          partialMs,
          maxTailMs,
          token: token || '',
        })
      );
    } catch (err) {
      close(`本地流式启动失败：${err.message}`);
    }
  });
  ws.addEventListener('error', () => close('本地流式连接失败，检查地址和本地流式服务'));
  ws.addEventListener('close', () => {
    if (state === 'closed') return;
    close(state === 'finishing' ? '' : '本地流式连接断开了');
  });
  ws.addEventListener('message', (e) => {
    if (typeof e.data !== 'string') return;
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready' && state === 'connecting') {
      clearTimeout(timer);
      state = 'running';
      for (const chunk of queue) ws.send(chunk);
      queue = [];
      queued = 0;
      onStart();
    } else if (msg.type === 'partial') {
      onText({ text: String(msg.text || ''), final: false, beginMs: Number(msg.beginMs) || 0, endMs: Number(msg.endMs) || 0 });
    } else if (msg.type === 'final' || msg.type === 'commit') {
      onText({ text: String(msg.text || ''), final: true, beginMs: Number(msg.beginMs) || 0, endMs: Number(msg.endMs) || 0 });
    } else if (msg.type === 'error') {
      close(String(msg.message || '本地流式转写失败'));
    } else if (msg.type === 'closed') {
      close('');
    }
  });

  return {
    push(samples, voiced = false) {
      if (state !== 'connecting' && state !== 'running') return;
      if (!samples || !samples.length) return;
      const chunk = floatToPcm16(samples);
      if (state === 'running') {
        ws.send(chunk);
        return;
      }
      queue.push(chunk);
      queued += chunk.length;
      while (queued > MAX_QUEUE_BYTES) queued -= queue.shift().length;
    },
    finish() {
      if (state === 'connecting') return close();
      if (state !== 'running') return;
      state = 'finishing';
      ws.send(JSON.stringify({ type: 'finish' }));
      timer = setTimeout(() => close(), FINISH_TIMEOUT_MS);
    },
    configure(opts = {}) {
      if (state !== 'running') return;
      try {
        ws.send(JSON.stringify({ type: 'config', pauseMs: opts.pauseMs, sensitivity: opts.sensitivity }));
      } catch (_) {
        /* ignore */
      }
    },
    close: () => close(),
  };
}

module.exports = { openLocalAsrStream };
