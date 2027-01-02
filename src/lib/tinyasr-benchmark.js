'use strict';
const { createModelManager, source } = require('./tinyasr-models');
const { openTinyAsrStream } = require('./tinyasr-stream');
const { pcmWav } = require('./asr-regression');
const { compareEngines } = require('./asr-evidence');
async function transcribeTiny({ fileData, modelDir, manager = createModelManager({ root: modelDir }), language = 'zh-Hans', context = '', paragraph = false, chunkMs = 100, realtime = true, timeoutMs = 60000, openStream = openTinyAsrStream }) {
  const pcm = pcmWav(fileData);
  if (!Number.isFinite(chunkMs) || chunkMs < 20 || chunkMs > 1000) throw new Error('chunkMs 必须为 20~1000');
  const started = performance.now(), cpuStart = process.cpuUsage();
  let stream, text = '', adapter = null, metrics = {}, failed, timer;
  let partialEvents = 0, finalEvents = 0, replaceEvents = 0;
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; }); ready.catch(() => {});
  try {
    stream = await openStream({ manager, language, context, paragraph,
      onStart: info => { adapter = info.adapter; if (adapter !== 'tinyasr') rejectReady(new Error('实际 adapter 与 tinyasr 不一致')); else resolveReady(); },
      onText: ev => { if (ev.final) { finalEvents++; if (ev.replace) replaceEvents++; text = ev.sessionText ?? (ev.replace ? ev.text : text + ev.text); } else partialEvents++; },
      onStatus: ev => { if (ev.degraded) { failed = new Error('引擎降级，不能作为 tinyasr 回归'); rejectReady(failed); } },
      onMetrics: ev => { metrics = { ...metrics, ...ev }; },
      onError: message => { failed = new Error(message); rejectReady(failed); },
    });
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { failed = new Error('tinyasr 回归超时'); stream.close(); reject(failed); }, timeoutMs); });
    await Promise.race([ready, timeout]);
    await Promise.race([(async () => {
      const sendStart = performance.now(), chunk = Math.floor(chunkMs * 32 / 2) * 2;
      for (let offset = 0; offset < pcm.length; offset += chunk) {
        if (failed) throw failed;
        if (realtime) await new Promise(r => setTimeout(r, Math.max(0, sendStart + offset / 32 - performance.now())));
        const part = pcm.subarray(offset, offset + chunk), samples = new Float32Array(part.length / 2);
        for (let i = 0; i < samples.length; i++) samples[i] = part.readInt16LE(i * 2) / 32768;
        stream.push(samples);
      }
      if (realtime) await new Promise(r => setTimeout(r, Math.max(0, sendStart + pcm.length / 32 - performance.now())));
      await stream.finish(); if (failed) throw failed;
    })(), timeout]);
    if (!text.trim()) throw new Error('没有最终识别结果');
    const processCpu = process.cpuUsage(cpuStart);
    return { text, actualAdapter: adapter, runtimeVersion: source.apiVersion, modelVersion: source.modelRevision, loadPolicy: 'cold-worker-per-attempt; OS cache may be warm', hotLoadMs: null, partialEvents, finalEvents, replaceEvents, languageSwitches: null,
      latencyMs: performance.now() - started, firstDeltaMs: metrics.firstDeltaMs ?? null, finalLatencyMs: metrics.finalLatencyMs ?? null, loadMs: metrics.loadMs ?? null,
      wasmMemoryBytes: metrics.wasmMemoryBytes ?? null, workerHeapBytes: metrics.workerHeapBytes ?? null,
      workerCpuMs: metrics.cpu ? (metrics.cpu.user + metrics.cpu.system) / 1000 : null, processCpuMs: (processCpu.user + processCpu.system) / 1000, processRssBytes: process.memoryUsage().rss };
  } finally { clearTimeout(timer); stream?.close(); }
}
module.exports = { transcribeTiny, compareEngines };
