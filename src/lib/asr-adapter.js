'use strict';
// Session contract: ready, pushPcm16, finish, cancel, setOptions. Recognition models stay in the userData cache or external services.
const { randomUUID } = require('node:crypto');
const WebSocket = require('ws');
const { createLocalAsrBridge } = require('./local-asr-bridge');
const { cleanTranscript } = require('./text');

const MAX_BYTES = 16000 * 2 * 30;
const CAPABILITIES = {
  tinyasr: { streaming: true, input: 'pcm16', recognition: 'not-tested', protocol: 'tinyasr WASM Worker' },
  qwen: { streaming: false, input: 'pcm16', recognition: 'not-tested', protocol: 'REST snapshots' },
  funasr: { streaming: true, input: 'pcm16', recognition: 'not-tested', protocol: 'FunASR 2pass WebSocket' },
};
function engineUrl(raw) {
  const u = new URL(raw);
  if (!['ws:', 'wss:'].includes(u.protocol) || u.username || u.password) throw new Error('FunASR 地址必须是 ws/wss 且不含凭据');
  return u.href;
}
async function probeAdapter({ adapter = 'qwen', engineUrl: url, timeoutMs = 2500 } = {}) {
  if (adapter === 'tinyasr') return { adapter, ...CAPABILITIES.tinyasr, reachable: null, capability: 'model loading required' };
  if (adapter === 'qwen') return { adapter, ...CAPABILITIES.qwen, reachable: null };
  if (adapter !== 'funasr') return { adapter, streaming: false, reachable: false, error: '不支持的 adapter' };
  try {
    return await new Promise((resolve) => {
      const ws = new WebSocket(engineUrl(url));
      let done = false;
      const end = (reachable) => { if (done) return; done = true; clearTimeout(timer); ws.terminate(); resolve({ adapter, ...CAPABILITIES.funasr, reachable, capability: 'configured; handshake only' }); };
      const timer = setTimeout(() => end(false), timeoutMs);
      ws.once('open', () => end(true)); ws.once('error', () => end(false)); ws.once('close', () => end(false));
    });
  } catch (_) { return { adapter, ...CAPABILITIES.funasr, reachable: false, error: '检查引擎地址/认证/服务' }; }
}

function createFunAsrAdapter({ engineUrl: url, onEvent = () => {}, timeoutMs = 8000, drainMs = 300, partialIntervalMs = 800, maxQueueBytes = MAX_BYTES, WebSocketImpl = WebSocket } = {}) {
  const ws = new WebSocketImpl(engineUrl(url));
  const name = randomUUID();
  let state = 'connecting', queue = [], bytes = 0, samples = 0, committedEnd = 0, partial = '', finishPromise;
  let readyResolve, readyReject, finishResolve, finishReject, timer = null, drainTimer = null, finalReceived = false;
  const finals = new Set();
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  ready.catch(() => {});
  const emit = ev => { if (state !== 'closed') onEvent(ev); };
  function clearWatch() { clearTimeout(timer); timer = null; }
  function stop(err) {
    if (state === 'closed') return;
    state = 'closed'; clearWatch(); clearTimeout(drainTimer); queue = []; bytes = 0;
    readyReject(err || new Error('已取消')); if (finishReject) finishReject(err || new Error('已取消'));
    ws.terminate();
    if (err) onEvent({ type: 'error', message: `FunASR：${err.message}`, recoverable: false });
  }
  function arm() { clearWatch(); timer = setTimeout(() => stop(new Error('引擎连接/结果超时')), timeoutMs); }
  function complete() {
    if (state !== 'finishing') return;
    state = 'closed'; clearWatch(); clearTimeout(drainTimer); ws.close(); finishResolve();
  }
  function send(data) {
    try { ws.send(data, err => { if (err) stop(new Error('发送音频/控制失败')); }); }
    catch (_) { stop(new Error('发送音频/控制失败')); }
  }
  function sendPcm(buf) {
    if ((ws.bufferedAmount || 0) + buf.length > maxQueueBytes) return stop(new Error('音频背压超过上限'));
    send(buf);
    // Silence alone need not produce a model result. Watch from the first voiced input.
    if (!timer && state === 'running') {
      for (let i = 0; i < buf.length; i += 2) if (Math.abs(buf.readInt16LE(i)) > 164) { arm(); break; }
    }
  }
  function config(interval) {
    const chunk = interval <= 500 ? 5 : interval >= 1200 ? 15 : 10;
    return { chunk_size: [5, chunk, 5], chunk_interval: chunk };
  }
  arm();
  ws.on('open', () => {
    if (state !== 'connecting') return;
    send(JSON.stringify({ mode: '2pass', ...config(partialIntervalMs), audio_fs: 16000, wav_name: name, wav_format: 'pcm', is_speaking: true, itn: true }));
    if (state === 'closed') return;
    state = 'running'; clearWatch();
    for (const buf of queue) { if (state !== 'running') break; sendPcm(buf); }
    queue = []; bytes = 0;
    if (state !== 'closed') readyResolve(CAPABILITIES.funasr);
  });
  ws.on('error', () => stop(new Error('连接失败：检查服务/认证')));
  ws.on('close', () => {
    if (state === 'finishing' && finalReceived) complete();
    else if (state !== 'closed') stop(new Error('引擎断开'));
  });
  ws.on('message', data => {
    if (!['running', 'finishing'].includes(state)) return;
    let msg; try { msg = JSON.parse(String(data)); } catch (_) { return stop(new Error('引擎响应不符合协议')); }
    if (!msg || typeof msg !== 'object' || msg.error || !['online', '2pass-online', '2pass-offline'].includes(msg.mode) || typeof msg.text !== 'string') return stop(new Error('引擎不支持 2pass 流式协议或返回错误'));
    if (msg.wav_name && msg.wav_name !== name) return;
    clearWatch();
    const offline = msg.mode === '2pass-offline';
    const timestamps = Array.isArray(msg.timestamp) ? msg.timestamp.flat().filter(Number.isFinite) : [];
    const endMs = timestamps.length ? Math.max(...timestamps) : Math.round(samples / 16);
    const beginMs = timestamps.length ? Math.min(...timestamps) : committedEnd;
    const text = cleanTranscript(msg.text);
    if (text.length > 30000) return stop(new Error('引擎文字超过上限'));
    if (offline) {
      const key = timestamps.length ? `${beginMs}:${endMs}:${text}` : `${endMs}:${text}`;
      // Timestamps identify committed utterances. Without them, suppress identical finals.
      if ((endMs > committedEnd || (!timestamps.length && text)) && !finals.has(key)) {
        emit({ type: 'final', text, beginMs, endMs }); finals.add(key);
        if (finals.size > 128) finals.delete(finals.values().next().value);
      }
      committedEnd = Math.max(committedEnd, endMs); partial = '';
    } else if (text && endMs > committedEnd && !(state === 'finishing' && finalReceived)) {
      partial = cleanTranscript(partial + msg.text);
      if (partial.length > 30000) return stop(new Error('未收尾文字超过上限'));
      emit({ type: 'partial', text: partial, beginMs: committedEnd, endMs });
    }
    if (state === 'finishing') {
      if (offline) {
        finalReceived = true;
        // FunASR servers differ in is_final semantics. Drain late offline refinements
        // after finish instead of interpreting an utterance flag as a session ACK.
        clearTimeout(drainTimer); drainTimer = setTimeout(complete, drainMs);
      }
      arm();
    } else if (!offline && partial) arm();
  });
  return {
    ready,
    pushPcm16(input) {
      if (!['connecting', 'running'].includes(state)) return;
      const buf = Buffer.from(input); if (!buf.length) return;
      if (buf.length % 2) return stop(new Error('PCM16 帧长度必须为偶数'));
      samples += buf.length / 2;
      if (state === 'running') sendPcm(buf);
      else { bytes += buf.length; if (bytes > maxQueueBytes) return stop(new Error('音频队列超过上限')); queue.push(buf); }
    },
    finish() {
      if (finishPromise) return finishPromise;
      finishPromise = ready.then(() => new Promise((resolve, reject) => {
        if (state === 'closed') return reject(new Error('已关闭'));
        finishResolve = resolve; finishReject = reject; state = 'finishing'; arm();
        send(JSON.stringify({ is_speaking: false }));
        if (!samples) { clearTimeout(drainTimer); drainTimer = setTimeout(complete, drainMs); }
      }));
      return finishPromise;
    },
    cancel: () => stop(),
    // Acoustic VAD and language belong to the deployed FunASR models. The
    // application VAD still controls capture indicators and REST fallback.
    setOptions(value = {}) { if (state === 'running' && Number.isFinite(value.partialIntervalMs)) send(JSON.stringify(config(value.partialIntervalMs))); },
  };
}

function createAsrAdapter(opts = {}) {
  if (opts.adapter === 'tinyasr') return createTinyWithFallback(opts);
  if (!opts.adapter || opts.adapter === 'qwen') {
    return { ...createLocalAsrBridge(opts), ready: Promise.resolve(CAPABILITIES.qwen) };
  }
  if (opts.adapter !== 'funasr') throw new Error('不支持的 ASR adapter');
  let active, recognized = false, closed = false, finishing = false, replay = [], size = 0, fallback = false;
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; }); ready.catch(() => {});
  const emit = ev => { if (!closed) opts.onEvent?.(ev); };
  function degrade() {
    if (closed || fallback) return;
    fallback = true; active?.cancel();
    if (recognized) { emit({ type: 'error', message: 'FunASR 断开；已输出文字，停止本路并由客户端降级以避免重复', recoverable: false }); closed = true; rejectReady(new Error('引擎断开')); return; }
    emit({ type: 'status', adapter: 'qwen', degraded: true, message: 'FunASR 不可用，退回 Qwen REST 快照；真实识别未验证' });
    try { active = createLocalAsrBridge({ ...opts, onEvent: emit }); }
    catch (err) { closed = true; opts.onEvent?.({ type: 'error', message: err.message, recoverable: false }); rejectReady(err); return; }
    for (const buf of replay) active.pushPcm16(buf);
    replay = []; size = 0; resolveReady(CAPABILITIES.qwen);
  }
  try {
    active = createFunAsrAdapter({ ...opts, onEvent: ev => {
      if (ev.type === 'error') return degrade();
      if (ev.text) { recognized = true; replay = []; size = 0; }
      emit(ev);
    } });
    active.ready.then(resolveReady, degrade);
  } catch (_) { degrade(); }
  return {
    ready,
    pushPcm16(buf) {
      if (closed || finishing) return;
      if (!recognized && !fallback) {
        size += buf.length;
        if (size > MAX_BYTES) { emit({ type: 'error', message: '等待引擎结果的音频超过 30 秒', recoverable: false }); closed = true; active.cancel(); return; }
        replay.push(Buffer.from(buf));
      }
      active.pushPcm16(buf);
    },
    async finish() {
      finishing = true; await ready;
      const previous = active;
      try { await previous.finish(); } catch (err) { if (fallback && active !== previous) await active.finish(); else throw err; }
      closed = true;
    },
    cancel() { closed = true; active?.cancel(); replay = []; rejectReady(new Error('已取消')); },
    setOptions: value => active.setOptions(value),
  };
}

function createTinyWithFallback(opts) {
  let active, closed = false, recognized = false, degraded = false, replay = [], bytes = 0, finishing = false;
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; }); ready.catch(() => {});
  const emit = ev => { if (!closed) opts.onEvent?.(ev); };
  function stop(error) {
    if (closed) return;
    emit({ type: 'error', adapter: degraded ? opts.tinyFallback : 'tinyasr', message: error.message, recoverable: false });
    closed = true; active?.cancel(); replay = []; bytes = 0; rejectReady(error);
  }
  function degrade(error) {
    if (closed || degraded) return;
    const message = error?.message || 'tinyasr 引擎不可用';
    if (recognized) return stop(new Error(`${message}；已输出文字，停止本路以避免重复，请恢复模型后重新监听`));
    if (!['qwen', 'funasr'].includes(opts.tinyFallback)) return stop(new Error(`${message}；请下载/离线导入模型，或设置 Qwen/FunASR 兜底`));
    degraded = true; active?.cancel();
    emit({ type: 'status', adapter: opts.tinyFallback, degraded: true, message: `${message}；已降级到 ${opts.tinyFallback}` });
    try {
      active = createAsrAdapter({ ...opts, adapter: opts.tinyFallback, onEvent: ev => {
        if (ev.type === 'error' && !ev.recoverable) return stop(new Error(ev.message));
        emit({ adapter: opts.tinyFallback, ...ev });
      } });
      for (const buf of replay) active.pushPcm16(buf);
      replay = []; bytes = 0; active.ready.then(resolveReady, stop);
    } catch (err) { stop(err); }
  }
  try {
    active = require('./tinyasr-adapter').createTinyAsrAdapter({ ...opts, onEvent: ev => {
      if (ev.type === 'error') return degrade(new Error(ev.message));
      if (ev.text) { recognized = true; replay = []; bytes = 0; }
      emit(ev);
    } });
    active.ready.then(resolveReady, degrade);
  } catch (err) { queueMicrotask(() => degrade(err)); }
  return { ready,
    pushPcm16(input) {
      if (closed || finishing) return;
      const buf = Buffer.from(input);
      if (!recognized && !degraded) {
        bytes += buf.length; if (bytes > MAX_BYTES) return stop(new Error('等待 tinyasr 结果的音频超过 30 秒'));
        replay.push(buf);
      }
      active?.pushPcm16(buf);
    },
    async finish() {
      if (finishing) return; finishing = true; await ready;
      const previous = active;
      try { await previous.finish(); } catch (err) { if (degraded && active !== previous) await active.finish(); else throw err; }
      closed = true;
    },
    cancel() { closed = true; active?.cancel(); replay = []; bytes = 0; rejectReady(new Error('已取消')); },
    setOptions(options) { if (!closed) active?.setOptions(options); },
  };
}

module.exports = { createAsrAdapter, createFunAsrAdapter, probeAdapter, CAPABILITIES };
