'use strict';
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const MAX_BYTES = 16000 * 2 * 30;
function wordsText(words) { return words.map((w, i) => `${i && !w.join ? ' ' : ''}${w.text}`).join(''); }
function normalizeWords(words) {
  if (!Array.isArray(words) || words.length > 30000) throw new Error('tinyasr 词级事件无效');
  return words.map(w => { if (!w || typeof w.text !== 'string' || w.text.length > 1000 || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start < 0 || w.end < w.start) throw new Error('tinyasr 词/时间戳无效'); return { text: w.text, start: w.start, end: w.end, join: w.join === true }; });
}
function createTinyAsrAdapter({ models, language = 'zh-Hans', context = '', onEvent = () => {}, timeoutMs = 30000, maxQueueBytes = MAX_BYTES, workerFactory = (file, opts) => new Worker(file, opts) } = {}) {
  let worker, state = 'starting', queued = 0, seq = 0, acknowledged = 0, words = [], lastPartial = '', finishPromise, finishResolve, finishReject;
  const pending = new Map(); let readyResolve, readyReject, timer;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; }); ready.catch(() => {});
  let lastStats = null;
  const emit = ev => { if (state !== 'closed') onEvent({ adapter: 'tinyasr', ...ev }); };
  function stop(err) {
    if (state === 'closed') return;
    state = 'closed'; clearTimeout(timer); pending.clear(); queued = 0;
    worker?.terminate(); readyReject(err || new Error('已取消')); finishReject?.(err || new Error('已取消'));
    if (err) onEvent({ type: 'error', adapter: 'tinyasr', message: `tinyasr：${err.message}`, recoverable: false });
  }
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => stop(new Error('Worker 加载/推理超时')), timeoutMs); };
  function send(type, data = {}, bytes = 0) {
    if (state === 'closed') return;
    if (queued + bytes > maxQueueBytes || pending.size >= 512) return stop(new Error('音频/控制背压超过上限'));
    queued += bytes; pending.set(++seq, bytes); arm();
    try { worker.postMessage({ type, seq, ...data }); } catch (err) { stop(err); }
  }
  function mapEvents(events, reset) {
    if (!Array.isArray(events) || events.length > 30000) throw new Error('tinyasr 返回的事件无效');
    // A language replay resets the entire session, even when the replay has only partial words.
    if (reset) {
      words = []; lastPartial = '';
      for (const ev of events) if (ev.type === 'commit') words.push(...normalizeWords(ev.words)); else if (ev.type === 'replace') words = normalizeWords(ev.words);
      emit({ type: 'replace', final: true, replace: true, text: wordsText(words), sessionText: wordsText(words), words: [...words], endMs: Math.round((words.at(-1)?.end || 0) * 1000), revision: true });
    }
    for (const ev of events) {
      if (ev.type === 'commit' || ev.type === 'replace') {
        if (reset) continue;
        const next = normalizeWords(ev.words);
        if (ev.type === 'replace') {
          if (JSON.stringify(words) === JSON.stringify(next)) continue;
          words = next;
        } else {
          // Ignore duplicated / late committed word ranges, while preserving distinct words in a range.
          const end = words.at(-1)?.end || 0;
          const keys = new Set(words.map(w => `${w.start}:${w.end}:${w.text}`));
          const fresh = next.filter(w => w.end >= end && !keys.has(`${w.start}:${w.end}:${w.text}`));
          if (!fresh.length) continue;
          words.push(...fresh);
          emit({ type: 'final', final: true, text: wordsText(fresh), sessionText: wordsText(words), words: fresh, beginMs: Math.round(fresh[0].start * 1000), endMs: Math.round(fresh.at(-1).end * 1000) });
        }
        lastPartial = '';
        if (ev.type === 'replace') emit({ type: 'replace', final: true, replace: true, text: wordsText(words), sessionText: wordsText(words), words: [...words], beginMs: 0, endMs: Math.round((words.at(-1)?.end || 0) * 1000), revision: true });
      } else if (ev.type === 'partial') {
        const next = [...normalizeWords(ev.open || []), ...normalizeWords(ev.tail || [])];
        const text = wordsText(next); if (text === lastPartial) continue; lastPartial = text;
        emit({ type: 'partial', final: false, text, sessionText: wordsText(words), words: next, beginMs: Math.round((next[0]?.start || 0) * 1000), endMs: Math.round((next.at(-1)?.end || 0) * 1000) });
      } else if (ev.type === 'eou') {
        if (!Number.isFinite(ev.at) || ev.at < 0 || !Number.isFinite(ev.p) || ev.p < 0 || ev.p > 1) throw new Error('tinyasr EOU 无效');
        emit({ type: 'eou', at: ev.at, probability: ev.p, endMs: Math.round(ev.at * 1000) });
      }
      if (words.length > 30000 || wordsText(words).length > 100000) throw new Error('tinyasr 会话文字超过上限，请重新监听');
    }
  }
  try {
    worker = workerFactory(path.join(__dirname, 'tinyasr-worker.js'), { workerData: { models, language, context: String(context).slice(0, 6000) } }); arm();
    worker.on('error', stop);
    worker.on('exit', () => { if (state !== 'closed') stop(new Error('Worker 提前退出')); });
    worker.on('message', msg => {
      if (state === 'closed') return;
      if (msg.type === 'error') return stop(new Error(msg.message || 'Worker 失败'));
      if (msg.type === 'ready' && state === 'starting') {
        state = 'running'; lastStats = msg; clearTimeout(timer); if (pending.size) arm();
        emit({ message: 'tinyasr 模型已加载；真实识别质量未测', ...msg, type: 'status' });
        readyResolve({ streaming: true, input: 'pcm16', protocol: 'tinyasr WASM Worker', recognition: 'not-tested', ...msg });
      } else if (msg.type === 'result' && msg.seq > acknowledged && pending.has(msg.seq)) {
        // Worker messages are ordered; a result acknowledges exactly one queued request.
        queued -= pending.get(msg.seq); pending.delete(msg.seq); acknowledged = msg.seq;
        clearTimeout(timer); if (pending.size) arm(); lastStats = msg;
        try { mapEvents(msg.events, msg.reset); } catch (err) { return stop(err); }
        emit({ type: 'metrics', wasmMemoryBytes: msg.wasmMemoryBytes, workerHeapBytes: msg.workerHeapBytes, cpu: msg.cpu, language: msg.language });
        if (msg.done) { state = 'closed'; clearTimeout(timer); worker.terminate(); finishResolve?.(); }
      }
    });
  } catch (err) { queueMicrotask(() => stop(err)); }
  return {
    ready,
    pushPcm16(input) {
      if (!['starting', 'running'].includes(state)) return;
      const pcm = Buffer.from(input); if (!pcm.length) return;
      if (pcm.length % 2) return stop(new Error('PCM16 帧长度必须为偶数'));
      send('audio', { pcm }, pcm.length);
    },
    finish() {
      if (finishPromise) return finishPromise;
      finishPromise = ready.then(() => new Promise((resolve, reject) => {
        if (state === 'closed') return reject(new Error('tinyasr 已关闭'));
        finishResolve = resolve; finishReject = reject; state = 'finishing'; send('finish');
      })); return finishPromise;
    },
    cancel: () => stop(),
    setOptions(options = {}) { if (['starting', 'running'].includes(state)) send('options', { options: { language: options.language, context: typeof options.context === 'string' ? options.context.slice(0, 6000) : undefined } }); },
    stats: () => lastStats,
  };
}
module.exports = { createTinyAsrAdapter, wordsText, normalizeWords };
