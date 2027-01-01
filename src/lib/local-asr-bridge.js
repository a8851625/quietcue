'use strict';
// 本地流式转写桥：接收持续 PCM，内部用 Segmenter 断句，再调用本地 Qwen3-ASR（OpenAI 兼容）接口。
// 对外提供协议：ready / partial / final / error / closed。
// Qwen REST adapter 的兜底实现；真流式引擎由 asr-adapter.js 接入。

const { Segmenter } = require('./segmenter');
const { encodeWav } = require('./wav');
const { createSSEParser } = require('./sse');
const { createTranscriptionCollector } = require('./transcribe-stream');
const { cleanTranscript } = require('./text');

const SAMPLE_RATE = 16000;

function pcm16ToFloat32(buf) {
  const n = Math.floor(buf.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

function multipart(fields, file) {
  const boundary = '----QuietCueStream' + Math.random().toString(16).slice(2);
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`
    )
  );
  parts.push(file.data);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

function createLocalAsrBridge({
  endpoint,
  apiKey = '',
  model = 'qwen3-asr',
  language = '',
  pauseMs = 700,
  sensitivity = 0.5,
  partialIntervalMs = 800,
  maxTailMs = 12000,
  minPartialMs = 350,
  maxAudioMs = 12000,
  requestTimeoutMs = 15000,
  maxQueuedMs = 30000,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  onEvent = () => {},
}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持 fetch');
  if (!endpoint) throw new Error('缺少本地转写地址');

  const segmenter = new Segmenter({
    sampleRate: SAMPLE_RATE,
    sensitivity,
    maxSilenceMs: pauseMs,
    maxSegmentMs: Math.min(20000, Math.max(4000, maxAudioMs)),
  });

  let totalSamples = 0;
  let closed = false;
  let lastPartialAt = 0;
  let partialBusy = false;
  let partialAbort = null;
  let finalPending = 0;
  let partialText = '';
  let finalChain = Promise.resolve();
  let partialTask = Promise.resolve();
  let queuedSamples = 0;
  let finishing = false;
  const controllers = new Set();

  const emit = (event) => {
    if (!closed) onEvent(event);
  };

  async function readText(samples, { signal, onDelta } = {}) {
    const wav = Buffer.from(encodeWav(samples, SAMPLE_RATE));
    const fields = { model, response_format: 'json', stream: 'true' };
    if (language) fields.language = language;
    const { body, contentType } = multipart(fields, { name: 'speech.wav', type: 'audio/wav', data: wav });
    const headers = { 'Content-Type': contentType };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetchImpl(endpoint, { method: 'POST', headers, body, signal });
    if (!res.ok) {
      let detail = '';
      try {
        detail = String(await res.text()).slice(0, 200);
      } catch (_) {
        /* ignore */
      }
      const err = new Error(`HTTP ${res.status}${detail ? ' ' + detail : ''}`);
      err.status = res.status;
      throw err;
    }
    const type = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
    if (!type.includes('text/event-stream')) {
      const raw = await res.text();
      let json;
      try {
        json = JSON.parse(raw);
      } catch (_) {
        throw new Error('转写服务返回了无法识别的内容');
      }
      if (json && json.error) throw new Error(typeof json.error === 'string' ? json.error : json.error.message || '转写失败');
      return json && typeof json.text === 'string' ? json.text : '';
    }
    if (!res.body) throw new Error('转写服务没有返回内容');
    const collector = createTranscriptionCollector((delta, full) => {
      if (onDelta) onDelta(delta, full);
    });
    const parser = createSSEParser((data) => collector.onData(data));
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) parser.push(decoder.decode(value, { stream: true }));
      }
      parser.push(decoder.decode());
      parser.end();
    } finally {
      try {
        reader.releaseLock();
      } catch (_) {
        /* ignore */
      }
    }
    if (collector.error) throw new Error(collector.error);
    return collector.text;
  }

  async function requestText(samples, options = {}) {
    const timeout = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
    const timer = setTimeout(() => timeout.abort(new Error('转写请求超时')), requestTimeoutMs);
    let abort;
    try {
      return await Promise.race([
        Promise.resolve().then(() => { signal.throwIfAborted(); return readText(samples, { ...options, signal }); }),
        new Promise((_, reject) => { abort = () => reject(signal.reason || new Error('已取消')); if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true }); }),
      ]);
    } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
  }

  function startPartial(samples) {
    if (partialBusy || finalPending > 0 || closed) return;
    const endMs = Math.round(totalSamples / 16);
    const beginMs = Math.max(0, endMs - Math.round(samples.length / 16));
    const controller = new AbortController();
    partialBusy = true;
    partialAbort = controller;
    controllers.add(controller);
    partialTask = requestText(samples, {
      signal: controller.signal,
      onDelta: (_delta, full) => {
        if (controller.signal.aborted || closed) return;
        const text = cleanTranscript(full || '');
        if (text && text !== partialText) {
          partialText = text;
          emit({ type: 'partial', text, beginMs, endMs });
        }
      },
    })
      .then((raw) => {
        if (controller.signal.aborted || closed) return;
        const text = cleanTranscript(raw || '');
        if (text && text !== partialText) {
          partialText = text;
          emit({ type: 'partial', text, beginMs, endMs });
        }
      })
      .catch(() => {
        /* 临时结果失败不打断连接，静默等下一次或最终结果 */
      })
      .finally(() => {
        controllers.delete(controller);
        if (partialAbort === controller) {
          partialBusy = false;
          partialAbort = null;
        }
      });
  }

  function enqueueFinal(samples, beginMs, endMs) {
    if (closed) return;
    if (queuedSamples + samples.length > SAMPLE_RATE * maxQueuedMs / 1000) {
      emit({ type: 'error', message: '本地转写背压超过 30 秒，停止本路以避免积压', recoverable: false });
      cancel(); return;
    }
    queuedSamples += samples.length;
    if (partialAbort) partialAbort.abort();
    partialBusy = false; partialAbort = null; finalPending++;
    // Wait for the cancelled partial to settle before starting the final request.
    finalChain = finalChain.then(() => partialTask).then(() => transcribeFinal(samples, beginMs, endMs))
      .catch(() => {}).finally(() => { queuedSamples -= samples.length; finalPending = Math.max(0, finalPending - 1); });
  }

  async function transcribeFinal(samples, beginMs, endMs) {
    if (closed) return;
    const controller = new AbortController();
    controllers.add(controller);
    try {
      const raw = await requestText(samples, {
        signal: controller.signal,
        onDelta: (_delta, full) => {
          if (controller.signal.aborted || closed) return;
          const text = cleanTranscript(full || '');
          if (text) emit({ type: 'partial', text, beginMs, endMs });
        },
      });
      const text = cleanTranscript(raw || '');
      partialText = '';
      emit({ type: 'final', text, beginMs, endMs });
    } catch (err) {
      if (!controller.signal.aborted && !closed) {
        const fatal = err && (err.status === 401 || err.status === 403);
        emit({ type: 'error', message: `本地流式转写失败：${err.message || err}`, recoverable: !fatal });
        emit({ type: 'final', text: '', beginMs, endMs });
      }
    } finally {
      controllers.delete(controller);
    }
  }

  function pushPcm16(input) {
    if (closed || finishing) return;
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
    const samples = pcm16ToFloat32(buf);
    if (!samples.length) return;
    totalSamples += samples.length;
    const segments = segmenter.push(samples);
    for (const seg of segments) {
      const endMs = Math.max(0, Math.round(totalSamples / 16) - (seg.lagMs || 0));
      const beginMs = Math.max(0, endMs - seg.durationMs);
      enqueueFinal(seg.samples, beginMs, endMs);
    }
    if (segmenter.isSpeaking() && !partialBusy && finalPending === 0) {
      const t = now();
      if (!lastPartialAt || t - lastPartialAt >= partialIntervalMs) {
        const tail = segmenter.tail(maxTailMs);
        if (tail && tail.length >= Math.round((SAMPLE_RATE * minPartialMs) / 1000)) {
          lastPartialAt = t;
          startPartial(tail);
        }
      }
    }
  }

  function finish() {
    if (closed) return Promise.resolve();
    if (finishing) return finalChain;
    finishing = true;
    const tail = segmenter.flush();
    if (tail) {
      const endMs = Math.round(totalSamples / 16);
      const beginMs = Math.max(0, endMs - tail.durationMs);
      enqueueFinal(tail.samples, beginMs, endMs);
    }
    return finalChain.then(() => {
      closed = true;
    });
  }

  function cancel() {
    closed = true;
    for (const c of controllers) {
      try {
        c.abort();
      } catch (_) {
        /* ignore */
      }
    }
    controllers.clear();
  }

  return {
    pushPcm16,
    finish,
    cancel,
    setOptions({ pauseMs, sensitivity, partialIntervalMs: interval, maxTailMs: tail } = {}) {
      if (pauseMs != null) segmenter.setMaxSilence(Number(pauseMs));
      if (sensitivity != null) segmenter.setSensitivity(Number(sensitivity));
      if (Number.isFinite(interval)) partialIntervalMs = Math.max(200, Math.min(2000, interval));
      if (Number.isFinite(tail)) maxTailMs = Math.max(1000, Math.min(20000, tail));
    },
    get speaking() {
      return segmenter.isSpeaking();
    },
  };
}

module.exports = { createLocalAsrBridge, pcm16ToFloat32 };
