'use strict';
// Binding to the pinned upstream C API (v10). Runs only in a Node Worker.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const source = require('../vendor/tinyasr/source.json');
function instantiate() {
  const wasm = fs.readFileSync(path.join(__dirname, '../vendor/tinyasr/tinyasr.wasm'));
  if (createHash('sha256').update(wasm).digest('hex') !== source.wasmSha256) throw new Error('tinyasr WASM 资源损坏');
  const x = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { now: () => performance.now() / 1000 } }).exports;
  if (x.tinyasr_version() !== source.apiVersion) throw new Error('tinyasr API 版本不匹配');
  return x;
}
function createRuntime({ models = {}, language = 'zh-Hans', context = '', beam = 1 } = {}) {
  const x = instantiate(), loaded = new Map();
  let session = 0, lid = 0, current = language === 'auto' ? 'zh-Hans' : language, auto = language === 'auto';
  let history = [], historySamples = 0, totalSamples = 0, step = 0, confirmed = false, closed = false;
  const steps = [[1, .85], [2, .75], [5, .6], [10, .6], [20, .6]];
  const readString = p => {
    if (!p) return '';
    const mem = new Uint8Array(x.memory.buffer); let end = p;
    while (end < mem.length && end - p < 3 * 1024 * 1024 && mem[end]) end++;
    if (end === mem.length || end - p >= 3 * 1024 * 1024) throw new Error('tinyasr 字符串超过上限');
    return new TextDecoder().decode(mem.subarray(p, end));
  };
  const put = bytes => { const p = x.tinyasr_alloc(bytes.length); if (!p) throw new Error('tinyasr 内存分配失败'); new Uint8Array(x.memory.buffer).set(bytes, p); return [p, bytes.length]; };
  const free = ([p, n]) => x.tinyasr_dealloc(p, n);
  const str = s => put(new TextEncoder().encode(String(s || '') + '\0'));
  function withAudio(audio, fn) {
    const p = x.tinyasr_alloc(audio.length * 4); if (!p) throw new Error('tinyasr 音频内存分配失败');
    new Float32Array(x.memory.buffer, p, audio.length).set(audio);
    try { return fn(p); } finally { x.tinyasr_dealloc(p, audio.length * 4); }
  }
  function checked(fn) {
    const err = x.tinyasr_alloc(512); new Uint8Array(x.memory.buffer).fill(0, err, err + 512);
    try { const p = fn(err); if (!p) throw new Error(readString(err) || 'tinyasr 模型/会话加载失败'); return p; }
    finally { x.tinyasr_dealloc(err, 512); }
  }
  function modelFor(lang) {
    const id = lang === 'en' ? 'en' : /^zh-(Hans|Hant)$/.test(lang) ? 'zh' : '';
    if (!id || !models[id]) throw new Error(`tinyasr 缺少语言 ${lang} 的模型，请下载/导入后重新监听`);
    if (!loaded.has(id)) {
      const asr = put(fs.readFileSync(models[id].path)), vad = put(fs.readFileSync(models['silero-vad'].path));
      try {
        const m = checked(err => x.tinyasr_load(...asr, ...vad, err, 512)); loaded.set(id, m);
        if (models.tinypar) {
          const para = put(fs.readFileSync(models.tinypar.path));
          try { checked(err => x.tinyasr_set_para(m, ...para, err, 512)); } finally { free(para); }
        }
      } finally { free(asr); free(vad); }
    }
    return loaded.get(id);
  }
  function setContext() {
    const description = str(context.slice(0, 6000)), title = str(''), caption = str('');
    try { x.tinyasr_session_set_context(session, title[0], description[0], caption[0], 1.5); }
    finally { free(description); free(title); free(caption); }
  }
  function start(lang) {
    const m = modelFor(lang), l = str(lang);
    try { session = checked(err => x.tinyasr_session_new(m, l[0], x.tinyasr_clock(), beam, 0, err, 512)); }
    finally { free(l); }
    current = lang; setContext();
  }
  function events(p) {
    const result = JSON.parse(readString(p) || '[]');
    if (!Array.isArray(result)) throw new Error('tinyasr 事件格式错误');
    return result;
  }
  function loadLid() {
    if (lid) return;
    if (!models.tinylid || !models['silero-vad']) throw new Error('tinyasr 自动语言检测缺少 tinylid / Silero VAD');
    const b = put(fs.readFileSync(models.tinylid.path));
    try { lid = x.tinylid_load(...b); if (!lid) throw new Error('tinylid 模型损坏'); } finally { free(b); }
    const v = put(fs.readFileSync(models['silero-vad'].path));
    try { if (x.tinylid_set_vad(lid, ...v) !== 0) throw new Error('tinylid Silero VAD 加载失败'); } finally { free(v); }
  }
  function switchLanguage(lang) {
    if (lang === current) return { events: [] };
    modelFor(lang); // Validate before dropping the old session.
    if (totalSamples > 480000) throw new Error('tinyasr 语言切换重放超过 30 秒，请重新监听');
    x.tinyasr_session_free(session); session = 0; start(lang);
    const replayEvents = [];
    for (const audio of history) replayEvents.push(...withAudio(audio, p => events(x.tinyasr_session_push(session, p, audio.length))));
    return { events: replayEvents, reset: true, language: current };
  }
  function detect(final = false) {
    if (!auto || !historySamples || totalSamples > 480000 || !final && step >= steps.length || final && confirmed) return null;
    if (!final && historySamples < steps[step][0] * 16000) return null;
    loadLid();
    const audio = new Float32Array(historySamples); let offset = 0;
    for (const a of history) { audio.set(a, offset); offset += a.length; }
    return withAudio(audio, p => {
      const out = x.tinyasr_alloc(audio.length * 4);
      let speech;
      try { speech = Number(x.tinylid_speech(lid, p, audio.length, out)); } finally { x.tinyasr_dealloc(out, audio.length * 4); }
      if (speech < (final ? .5 : steps[step][0]) * 16000) return null;
      const minP = final ? .4 : steps[step++][1];
      // Restrict detection to installed, supported models; one Chinese writing variant per detection.
      const candidates = str([current.startsWith('zh-') ? current : 'zh-Hans', ...(models.en ? ['en'] : [])].join(','));
      const lang = x.tinyasr_alloc(32), prob = x.tinyasr_alloc(4);
      try {
        const ok = x.tinylid_detect(lid, p, audio.length, candidates[0], lang, 32, prob);
        const confidence = new Float32Array(x.memory.buffer, prob, 1)[0], picked = readString(lang);
        if (ok !== 1 || confidence < minP || confirmed && confidence < .8) return null;
        confirmed = true;
        return switchLanguage(picked);
      } finally { free(candidates); x.tinyasr_dealloc(lang, 32); x.tinyasr_dealloc(prob, 4); }
    });
  }
  const stats = () => ({ runtimeVersion: x.tinyasr_version(), language: current, wasmMemoryBytes: x.memory.buffer.byteLength, workerHeapBytes: process.memoryUsage().heapUsed, cpu: process.threadCpuUsage ? process.threadCpuUsage() : null });
  function close() {
    if (closed) return; closed = true;
    if (session) x.tinyasr_session_free(session); session = 0;
    if (lid) x.tinylid_free(lid); lid = 0;
    for (const m of loaded.values()) x.tinyasr_free(m); loaded.clear(); history = [];
  }
  try { start(current); if (auto) loadLid(); } catch (err) { close(); throw err; }
  return {
    stats,
    push(input) {
      if (closed) throw new Error('tinyasr 会话已关闭');
      const pcm = Buffer.from(input), audio = new Float32Array(pcm.length / 2);
      for (let i = 0; i < audio.length; i++) audio[i] = pcm.readInt16LE(i * 2) / 32768;
      totalSamples += audio.length;
      if (historySamples + audio.length <= 480000) { history.push(audio); historySamples += audio.length; }
      const result = withAudio(audio, p => events(x.tinyasr_session_push(session, p, audio.length)));
      const switched = detect();
      return switched?.reset ? switched : { events: result };
    },
    setOptions(opts = {}) {
      if (typeof opts.context === 'string') context = opts.context.slice(0, 6000);
      let result = { events: [] };
      if (['auto', 'zh-Hans', 'zh-Hant', 'en'].includes(opts.language)) {
        auto = opts.language === 'auto'; if (auto) loadLid(); else result = switchLanguage(opts.language);
      }
      if (session) setContext();
      return result;
    },
    finish() { const switched = detect(true); return { events: [...(switched?.events || []), ...events(x.tinyasr_session_finish(session))], reset: !!switched?.reset }; },
    close,
  };
}
module.exports = { instantiate, createRuntime };
