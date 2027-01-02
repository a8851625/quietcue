#!/usr/bin/env node
'use strict';
// 本地 / 云端 OpenAI 兼容转写基准：
//   node scripts/asr-benchmark.js --url http://127.0.0.1:8000/v1/audio/transcriptions --key xxx \
//     --files a.wav,b.wav --runs 3 --reference "参考答案"
// 也可以设置 QWEN_API_KEY。--stream 会额外统计首字延迟。

const fs = require('fs');
const path = require('path');
const os = require('os');
const { transcribeTiny, compareEngines } = require('../src/lib/tinyasr-benchmark');
const { source } = require('../src/lib/tinyasr-models');
const { runRegression, transcribeWs, hash } = require('../src/lib/asr-regression');
const { createSSEParser } = require('../src/lib/sse');
const { createTranscriptionCollector } = require('../src/lib/transcribe-stream');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    if (key === 'stream' || key === 'no-realtime') {
      out[key] = true;
      continue;
    }
    const val = argv[i + 1];
    out[key] = val == null || val.startsWith('--') ? '' : val;
    if (val != null && !val.startsWith('--')) i++;
  }
  return out;
}

function multipart(fields, file, boundary) {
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
  return Buffer.concat(parts);
}

async function transcribeFile({ url, key, model, language, stream, filePath, fileData }) {
  const started = performance.now();
  let firstDeltaMs = null;
  const boundary = '----QuietCueBench' + Math.random().toString(16).slice(2);
  const fields = { model, response_format: 'json' };
  if (stream) fields.stream = 'true';
  if (language) fields.language = language;
  const body = multipart(fields, { name: path.basename(filePath), type: 'audio/wav', data: fileData }, boundary);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    },
    body,
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}：检查服务/认证`);
  }
  const type = String(res.headers.get('content-type') || '').toLowerCase();
  let text = '';
  if (type.includes('text/event-stream')) {
    const collector = createTranscriptionCollector((_delta, full) => {
      if (firstDeltaMs === null && full) firstDeltaMs = Math.round(performance.now() - started);
    });
    const parser = createSSEParser((data) => collector.onData(data));
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
    if (collector.error) throw new Error(collector.error);
    text = collector.text;
  } else {
    const json = await res.json();
    text = typeof json.text === 'string' ? json.text : '';
  }
  return { text, latencyMs: performance.now() - started, firstDeltaMs, finalLatencyMs: performance.now() - started };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const tiny = args.engine === 'tinyasr';
  const transport = args.transport || (tiny ? 'stream' : 'rest');
  if (!['rest', 'ws', 'stream'].includes(transport) || transport === 'stream' && !tiny) throw new Error('transport 必须为 rest / ws，tinyasr 使用 stream');
  if (tiny && (!args['model-dir'] || transport !== 'stream')) throw new Error('tinyasr 需要 --model-dir 缓存目录，transport=stream');
  const url = args.url || (transport === 'ws' ? 'ws://127.0.0.1:8041/v1/asr/stream' : 'http://127.0.0.1:8000/v1/audio/transcriptions');
  const key = args.key || process.env.QWEN_API_KEY || process.env.ASR_API_KEY || '';
  let manifest, baseDir;
  if (args.manifest) {
    manifest = JSON.parse(fs.readFileSync(args.manifest, 'utf8')); baseDir = path.dirname(path.resolve(args.manifest));
  } else {
    const files = String(args.files || '').split(',').filter(Boolean);
    if (!files.length) throw new Error('请提供 --manifest 或 --files（逐文件参考请使用 manifest）');
    baseDir = process.cwd();
    manifest = { files: files.map(file => ({ path: file, reference: args.reference || '', source: 'legacy --files input', license: 'user supplied', tags: ['legacy'], sha256: fs.existsSync(file) ? hash(fs.readFileSync(file)) : null })) };
  }
  const thresholds = args.thresholds ? JSON.parse(fs.readFileSync(args.thresholds, 'utf8')) : {};
  const baseline = args.baseline ? JSON.parse(fs.readFileSync(args.baseline, 'utf8')) : null;
  const model = args.model || (tiny ? 'tinyasr' : 'qwen3-asr');
  const chunkMs = args['chunk-ms'] === undefined ? 100 : Number(args['chunk-ms']);
  const mode = args.mode || 'balanced';
  const report = await runRegression({ manifest, baseDir, runs: args.runs === undefined ? 1 : Number(args.runs), thresholds, baseline,
    conditions: { transport, model, mode, chunkMs, stream: Boolean(args.stream), engine: args.engine || 'UNMEASURED', engineVersion: tiny ? String(source.apiVersion) : args['engine-version'] || 'UNMEASURED', modelVersion: tiny ? source.modelRevision : args['model-version'] || 'UNMEASURED', timing: transport === 'rest' ? 'upload-start' : 'first-voiced-chunk/audio-delivery-end', loadPolicy: tiny ? 'cold-worker-per-attempt' : 'external-service', realtime: transport !== 'rest' && !args['no-realtime'], language: args.language || '', hardware: { platform: os.platform(), arch: os.arch(), cpu: os.cpus()[0]?.model, memory: os.totalmem() } },
    command: process.argv.slice(2).map((v, i, arr) => arr[i - 1] === '--key' ? '[REDACTED]' : v),
    recognize: tiny ? input => transcribeTiny({ ...input, modelDir: args['model-dir'], language: args.language || input.file.language || 'zh-Hans', chunkMs, realtime: !args['no-realtime'] }) : transport === 'ws' ? input => transcribeWs({ ...input, url, key, model, mode, language: args.language || input.file.language || '', expectAdapter: ['funasr', 'qwen'].includes(args.engine) ? args.engine : '', chunkMs, realtime: !args['no-realtime'] }) : input => transcribeFile({ ...input, url, key, model, language: args.language || input.file.language || '', stream: Boolean(args.stream) }),
  });
  if (args.compare) { report.engineComparison = compareEngines(report, JSON.parse(fs.readFileSync(args.compare, 'utf8'))); if (report.engineComparison.status !== 'MEASURED') report.exitCode = 1; }
  const output = JSON.stringify(report, null, 2);
  if (args.output) fs.writeFileSync(args.output, output + '\n');
  console.log(output);
  process.exitCode = report.exitCode;
}
if (require.main === module) main().catch(err => { console.error(err.message); process.exitCode = 1; });
module.exports = { parseArgs, transcribeFile, main };
