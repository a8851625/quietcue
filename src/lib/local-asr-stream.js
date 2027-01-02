'use strict';
// 本地流式转写客户端：持续发送 PCM16，接收 ready / partial / final / closed 事件。
// 只在主进程用，WebSocket 实现可注入，方便单测。

const { floatToPcm16 } = require('./asr-stream');
const { validateAsrStreamUrl } = require('./asr-stream-url');

const START_TIMEOUT_MS = 8000;
const FINISH_TIMEOUT_MS = 20000;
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
  onStatus = () => {},
  onEou = () => {},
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
    close(state === 'finishing' ? '本地流式收尾前断开，最终结果未确认' : '本地流式连接断开了');
  });
  ws.addEventListener('message', (e) => {
    if (state === 'closed' || typeof e.data !== 'string') return;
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
      try {
        for (const chunk of queue) {
          if ((ws.bufferedAmount || 0) + chunk.length > MAX_QUEUE_BYTES) return close('本地流式音频背压超过 30 秒');
          ws.send(chunk);
        }
      } catch (_) { return close('本地流式发送失败'); }
      queue = [];
      queued = 0;
      onStart(msg);
    } else if (msg.type === 'status') {
      onStatus(msg);
    } else if (msg.type === 'partial' && state !== 'connecting') {
      onText({ words: msg.words, replace: msg.type === 'replace', sessionText: msg.sessionText, text: String(msg.text || ''), final: false, beginMs: Number(msg.beginMs) || 0, endMs: Number(msg.endMs) || 0 });
    } else if ((msg.type === 'final' || msg.type === 'commit' || msg.type === 'replace') && state !== 'connecting') {
      onText({ words: msg.words, replace: msg.type === 'replace', sessionText: msg.sessionText, text: String(msg.text || ''), final: true, beginMs: Number(msg.beginMs) || 0, endMs: Number(msg.endMs) || 0 });
    } else if (msg.type === 'eou') {
      onEou(msg);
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
        if ((ws.bufferedAmount || 0) + chunk.length > MAX_QUEUE_BYTES) return close('本地流式音频背压超过 30 秒');
        try { ws.send(chunk); } catch (_) { close('本地流式发送失败'); }
        return;
      }
      queue.push(chunk);
      queued += chunk.length;
      if (queued > MAX_QUEUE_BYTES) close('本地流式音频队列超过 30 秒');
    },
    finish() {
      if (state === 'connecting') return close();
      if (state !== 'running') return;
      state = 'finishing';
      try { ws.send(JSON.stringify({ type: 'finish' })); } catch (_) { return close('本地流式收尾发送失败'); }
      timer = setTimeout(() => close('本地流式收尾超时'), FINISH_TIMEOUT_MS);
    },
    configure(opts = {}) {
      if (state !== 'running') return;
      try {
        ws.send(JSON.stringify({ type: 'config', pauseMs: opts.pauseMs, sensitivity: opts.sensitivity, partialMs: opts.partialMs, maxTailMs: opts.maxTailMs }));
      } catch (_) {
        /* ignore */
      }
    },
    close: () => close(),
  };
}

module.exports = { openLocalAsrStream };
