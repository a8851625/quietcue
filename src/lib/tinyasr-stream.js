'use strict';
// Shared application entry: model leases + adapter + the existing local-stream interface.
const { createAsrAdapter } = require('./asr-adapter');
const { requiredModels } = require('./tinyasr-models');
const { floatToPcm16 } = require('./asr-stream');
async function openTinyAsrStream({ manager, language = 'zh-Hans', paragraph = false, context = '', tinyFallback = '', onStart = () => {}, onText = () => {}, onEou = () => {}, onStatus = () => {}, onMetrics = () => {}, onError = () => {}, onClose = () => {}, ...options }) {
  let lease, error;
  try {
    const ids = requiredModels(language, paragraph);
    if (language === 'auto') {
      const state = await manager.status();
      if (state.models.some(m => m.id === 'en' && m.status === 'installed')) ids.push('en');
    }
    lease = await manager.acquire(ids);
  } catch (err) { error = err; }
  if (error && !tinyFallback) throw error;
  let closed = false, finishPromise, actualAdapter = 'tinyasr';
  const close = () => { if (closed) return; closed = true; adapter.cancel(); lease?.release(); onClose(); };
  const start = performance.now(); let firstAudio = null, firstText = null, finalAt = null, audioEnd = null;
  const adapter = createAsrAdapter({ ...options, adapter: 'tinyasr', tinyFallback, models: lease?.models || {}, language, context,
    onEvent: ev => {
      if (closed) return;
      if (ev.type === 'error') { onError(ev.message); close(); }
      else if (ev.type === 'status') { actualAdapter = ev.adapter || actualAdapter; onStatus({ ...ev, ...(error ? { message: `${error.message}；${ev.message}` } : {}) }); }
      else if (ev.type === 'metrics') onMetrics(ev);
      else if (ev.type === 'eou') onEou(ev);
      else if (['partial', 'final', 'replace'].includes(ev.type)) {
        if (ev.text && firstText === null && firstAudio !== null) firstText = performance.now() - firstAudio;
        if (ev.final || ev.type === 'final') finalAt = performance.now();
        onText({ ...ev, adapter: ev.adapter || actualAdapter, final: ev.type !== 'partial', replace: ev.type === 'replace' });
      }
    },
  });
  adapter.ready.then(info => {
    if (!closed) { onStart({ adapter: actualAdapter, capabilities: info }); onMetrics({ ...info, loadMs: performance.now() - start, firstDeltaMs: null, finalLatencyMs: null }); }
  }, err => { if (!closed) { onError(err.message); close(); } });
  return {
    push(samples) { if (closed) return; if (firstAudio === null && samples.some(s => Math.abs(s) > .005)) firstAudio = performance.now(); adapter.pushPcm16(floatToPcm16(samples)); },
    configure(opts) { if (!closed) adapter.setOptions({ ...opts, language: opts.language, context: opts.context }); },
    finish() {
      if (finishPromise) return finishPromise; audioEnd = performance.now();
      finishPromise = adapter.finish().then(() => { onMetrics({ firstDeltaMs: firstText, finalLatencyMs: finalAt === null ? null : Math.max(0, finalAt - audioEnd) }); }, err => { if (!closed) onError(err.message); }).finally(close);
      return finishPromise;
    },
    close,
  };
}
module.exports = { openTinyAsrStream };
