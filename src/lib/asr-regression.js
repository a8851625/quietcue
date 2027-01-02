'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { wavDurationMs, normalizeText, editDistance, percentile } = require('./bench');
const { openLocalAsrStream } = require('./local-asr-stream');
const WebSocket = require('ws');

const hash = data => crypto.createHash('sha256').update(data).digest('hex');
function pcmWav(data) {
  if (wavDurationMs(data) <= 0) throw new Error('不是有效 WAV');
  let offset = 12, pcm;
  let format;
  while (offset + 8 <= data.length) {
    const id = data.toString('ascii', offset, offset + 4), size = data.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > data.length) throw new Error('WAV 不完整');
    if (id === 'fmt ' && size >= 16) format = [data.readUInt16LE(start), data.readUInt16LE(start + 2), data.readUInt32LE(start + 4), data.readUInt16LE(start + 14)];
    if (id === 'data') pcm = data.subarray(start, start + size);
    offset = start + size + size % 2;
  }
  if (!format || format.join() !== '1,1,16000,16' || !pcm?.length || pcm.length % 2) throw new Error('WS 回归要求 16k 单声道 PCM16 WAV');
  return pcm;
}
async function transcribeWs({ url, key = '', fileData, realtime = true, chunkMs = 100, timeoutMs = 60000, model = 'qwen3-asr', language = '', mode = 'balanced', expectAdapter = '' }) {
  const pcm = pcmWav(fileData);
  if (!Number.isFinite(chunkMs) || chunkMs < 20 || chunkMs > 1000) throw new Error('chunkMs 必须为 20~1000');
  return new Promise((resolve, reject) => {
    let started = null, first = null, finalAt = null, audioEnd = null, cancelled = false, text = '', timer, actualAdapter = null;
    const wallStart = performance.now();
    const done = error => {
      if (cancelled) return;
      cancelled = true; clearTimeout(timer); stream.close();
      if (error || !text.trim() || audioEnd === null) return reject(error || new Error('没有最终识别结果'));
      resolve({ text, actualAdapter, latencyMs: performance.now() - wallStart, firstDeltaMs: first, finalLatencyMs: finalAt === null ? null : Math.max(0, finalAt - audioEnd) });
    };
    const stream = openLocalAsrStream({ url, token: key, model, language, mode, WebSocketImpl: WebSocket,
      onStatus: ev => { if (ev.degraded) done(new Error('引擎降级，本次不能作为指定引擎回归')); },
      onText: ev => {
        if (ev.text && started !== null && first === null) first = Math.max(0, performance.now() - started);
        if (ev.final && (ev.text || ev.replace)) { text = ev.sessionText ?? (ev.replace ? ev.text : text + ev.text); finalAt = performance.now(); }
      },
      onError: message => done(new Error(message)), onClose: () => done(),
      onStart: async info => {
        actualAdapter = info.adapter || 'UNMEASURED';
        if (expectAdapter && actualAdapter !== expectAdapter) return done(new Error('实际 adapter 与指定引擎不一致'));
        try {
          const chunkBytes = Math.max(32, Math.floor(chunkMs * 32 / 2) * 2);
          const sendStart = performance.now();
          for (let offset = 0; offset < pcm.length && !cancelled; offset += chunkBytes) {
            if (realtime) await new Promise(r => setTimeout(r, Math.max(0, sendStart + offset / 32 - performance.now())));
            if (cancelled) return;
            const part = pcm.subarray(offset, offset + chunkBytes), samples = new Float32Array(part.length / 2);
            let voiced = false;
            for (let i = 0; i < samples.length; i++) { samples[i] = part.readInt16LE(i * 2) / 32768; if (Math.abs(samples[i]) > 0.005) voiced = true; }
            if (voiced && started === null) started = performance.now();
            stream.push(samples, voiced);
          }
          if (cancelled) return;
          if (realtime) await new Promise(r => setTimeout(r, Math.max(0, sendStart + pcm.length / 32 - performance.now())));
          audioEnd = performance.now(); stream.finish();
        } catch (err) { done(err); }
      },
    });
    timer = setTimeout(() => done(new Error('回归超时')), timeoutMs);
  });
}
function stats(values) {
  const v = values.filter(Number.isFinite);
  return v.length ? { count: v.length, avg: v.reduce((a, b) => a + b, 0) / v.length, p50: percentile(v, 0.5), p95: percentile(v, 0.95) } : null;
}
function aggregate(rows) {
  const ok = rows.filter(r => r.status === 'success');
  const measured = ok.filter(r => Number.isFinite(r.errors));
  const chars = measured.reduce((n, r) => n + r.referenceChars, 0);
  return { attempts: rows.length, successes: ok.length, failures: rows.length - ok.length,
    failureRate: rows.length ? (rows.length - ok.length) / rows.length : null,
    cer: chars ? measured.reduce((n, r) => n + r.errors, 0) / chars : null, cerAttempts: measured.length,
    firstDeltaMs: stats(ok.map(r => r.firstDeltaMs)), finalLatencyMs: stats(ok.map(r => r.finalLatencyMs)),
    loadMs: stats(ok.map(r => r.loadMs)), wasmMemoryBytes: stats(ok.map(r => r.wasmMemoryBytes)), workerHeapBytes: stats(ok.map(r => r.workerHeapBytes)), workerCpuMs: stats(ok.map(r => r.workerCpuMs)), processCpuMs: stats(ok.map(r => r.processCpuMs)), processRssBytes: stats(ok.map(r => r.processRssBytes)),
    latencyMs: stats(ok.map(r => r.latencyMs)), rtf: stats(ok.map(r => r.rtf)),
  };
}
function metric(summary, name) { return name.split('.').reduce((v, k) => v?.[k], summary); }
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
function assess(report, thresholds = {}, baseline = null) {
  let comparison = { status: 'UNMEASURED', reason: '未配置基线' };
  if (baseline) {
    const compatible = JSON.stringify(canonical(baseline.conditions)) === JSON.stringify(canonical(report.conditions));
    const identified = ['engine', 'engineVersion', 'modelVersion'].every(k => report.conditions?.[k] && report.conditions[k] !== 'UNMEASURED');
    comparison = !compatible ? { status: 'INCOMPATIBLE', reason: '语料/引擎/参数/硬件/重复次数不一致' }
      : !identified ? { status: 'UNMEASURED', reason: '引擎或模型版本缺少可比较标识' }
      : { status: 'MEASURED', deltas: Object.fromEntries(['cer', 'failureRate', 'firstDeltaMs.p95', 'finalLatencyMs.p95', 'rtf.avg'].map(k => {
        const a = metric(report.summary, k), b = metric(baseline.summary, k);
        return [k, Number.isFinite(a) && Number.isFinite(b) ? a - b : null];
      })) };
  }
  const checks = Object.entries(thresholds).map(([name, limit]) => {
    const value = name.startsWith('delta.') ? comparison.deltas?.[name.slice(6)] : metric(report.summary, name);
    return { name, value: value ?? null, limit, status: !Number.isFinite(value) || !Number.isFinite(limit) ? 'UNMEASURED' : value <= limit ? 'PASS' : 'FAIL' };
  });
  return { checks, comparison, status: checks.some(c => c.status !== 'PASS') || (baseline && comparison.status !== 'MEASURED') ? 'FAIL' : checks.length ? 'PASS' : 'UNMEASURED' };
}

async function runRegression({ manifest, baseDir = '.', runs = 1, recognize, conditions = {}, thresholds = {}, baseline = null, command = [] }) {
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error('语料清单缺少 files');
  if (!Number.isInteger(runs) || runs < 1 || runs > 100) throw new Error('runs 必须为 1~100');
  const ids = new Set();
  for (const file of manifest.files) {
    const id = file?.id || file?.path;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) throw new Error('语料需要唯一 id（旧 --files 输入使用路径）');
    ids.add(id);
  }
  const rows = [];
  for (const file of manifest.files) for (let run = 1; run <= runs; run++) {
    const row = { id: file.id || file.path, tags: file.tags || [], run, status: 'failure' };
    try {
      if (!file.source || !file.license || /REPLACE/i.test(file.source + file.license) || !Array.isArray(file.tags) || !file.tags.length) throw new Error('语料缺少来源/授权/标签或仍包含模板占位内容');
      const filePath = path.resolve(baseDir, file.path), fileData = fs.readFileSync(filePath);
      row.sha256 = hash(fileData);
      if (!/^[a-f0-9]{64}$/.test(file.sha256 || '') || file.sha256 !== row.sha256) throw new Error('语料 SHA256 缺失或不匹配');
      row.durationMs = wavDurationMs(fileData); if (!row.durationMs) throw new Error('WAV 无有效音频');
      const result = await recognize({ filePath, fileData, file });
      if (!result.text?.trim()) throw new Error('识别结果为空');
      Object.assign(row, result, { status: 'success', rtf: Number.isFinite(result.latencyMs) ? result.latencyMs / row.durationMs : null });
      const ref = Array.from(normalizeText(file.reference));
      row.referenceChars = ref.length;
      row.errors = ref.length ? editDistance(Array.from(normalizeText(result.text)), ref) : null;
      row.cer = ref.length ? row.errors / ref.length : null;
    } catch (err) { row.error = err.message; }
    rows.push(row);
  }
  let headSha = null; try { headSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch (_) { /* not a checkout */ }
  const report = { schemaVersion: 1, headSha, command, corpusHash: hash(JSON.stringify(manifest)),
    conditions: { ...conditions, corpusHash: hash(JSON.stringify(manifest)), runs },
    measurement: { firstDelta: 'WS: first nonempty text relative to first voiced PCM chunk, chunkMs granularity; REST/SSE: relative to upload start; JSON-only: unmeasured', finalLatency: 'last nonempty final relative to end of audio delivery; REST end is upload start', rtf: 'wall time / audio duration; WS includes connection and realtime pacing' },
    rows, summary: aggregate(rows), files: Object.fromEntries([...new Set(rows.map(r => r.id))].map(id => [id, aggregate(rows.filter(r => r.id === id))])), groups: Object.fromEntries([...new Set(rows.flatMap(r => r.tags))].map(tag => [tag, aggregate(rows.filter(r => r.tags.includes(tag)))])),
  };
  report.assessment = assess(report, thresholds, baseline);
  report.exitCode = report.summary.failures || report.assessment.status === 'FAIL' ? 1 : 0;
  return report;
}
module.exports = { hash, pcmWav, transcribeWs, aggregate, assess, runRegression };
