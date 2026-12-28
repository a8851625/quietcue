#!/usr/bin/env node
'use strict';
// 本地 / 云端 OpenAI 兼容转写基准：
//   node scripts/asr-benchmark.js --url http://127.0.0.1:8000/v1/audio/transcriptions --key xxx \
//     --files a.wav,b.wav --runs 3 --reference "参考答案"
// 也可以设置 QWEN_API_KEY。--stream 会额外统计首字延迟。

const fs = require('fs');
const path = require('path');
const os = require('os');
const { wavDurationMs, cer, summarize } = require('../src/lib/bench');
const { createSSEParser } = require('../src/lib/sse');
const { createTranscriptionCollector } = require('../src/lib/transcribe-stream');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    if (key === 'stream') {
      out.stream = true;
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
  let firstDeltaMs = 0;
  const boundary = '----QuietCueBench' + Math.random().toString(16).slice(2);
  const fields = { model, response_format: 'json' };
  if (stream) fields.stream = 'true';
  if (language) fields.language = language;
  const body = multipart(fields, { name: path.basename(filePath), type: 'audio/wav', data: fileData }, boundary);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    },
    body,
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    throw new Error(`HTTP ${res.status} ${detail}`);
  }
  const type = String(res.headers.get('content-type') || '').toLowerCase();
  let text = '';
  if (type.includes('text/event-stream')) {
    const collector = createTranscriptionCollector(() => {
      if (!firstDeltaMs) firstDeltaMs = Math.round(performance.now() - started);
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
    text = collector.text;
  } else {
    const json = await res.json();
    text = typeof json.text === 'string' ? json.text : '';
  }
  return { text, latencyMs: Math.round(performance.now() - started), firstDeltaMs: firstDeltaMs || Math.round(performance.now() - started) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const url = args.url || 'http://127.0.0.1:8000/v1/audio/transcriptions';
  const key = args.key || process.env.QWEN_API_KEY || process.env.ASR_API_KEY || '';
  const model = args.model || 'qwen3-asr';
  const language = args.language || '';
  const runs = Math.max(1, Number(args.runs) || 1);
  const stream = Boolean(args.stream);
  const ref = args.reference || '';
  const defaultSample = path.join(os.homedir(), 'models/sensevoice-small/tests/sample.wav');
  const files = (args.files ? args.files.split(',') : [defaultSample]).map((p) => p.trim()).filter(Boolean);
  if (!key) {
    console.error('缺少 --key 或 QWEN_API_KEY');
    process.exit(2);
  }
  if (!files.length) {
    console.error('没有输入文件');
    process.exit(2);
  }
  const latencies = [];
  const rtf = [];
  let failures = 0;
  let lastText = '';
  for (const file of files) {
    if (!fs.existsSync(file)) {
      console.error('文件不存在：', file);
      failures++;
      continue;
    }
    const data = fs.readFileSync(file);
    const durationMs = wavDurationMs(data);
    for (let i = 0; i < runs; i++) {
      try {
        const r = await transcribeFile({ url, key, model, language, stream, filePath: file, fileData: data });
        lastText = r.text;
        latencies.push(r.latencyMs);
        if (durationMs) rtf.push(r.latencyMs / durationMs);
        console.log(
          `${path.basename(file)} #${i + 1}: ${r.latencyMs}ms 首字 ${r.firstDeltaMs}ms 时长 ${durationMs}ms RTF ${
            durationMs ? (r.latencyMs / durationMs).toFixed(3) : '-'
          } -> ${JSON.stringify(r.text.slice(0, 80))}`
        );
      } catch (err) {
        failures++;
        console.error(`${path.basename(file)} #${i + 1} 失败: ${err.message}`);
      }
    }
  }
  const s = summarize(latencies);
  const rtAvg = rtf.length ? rtf.reduce((a, b) => a + b, 0) / rtf.length : 0;
  console.log(
    `\n汇总：成功 ${latencies.length} 失败 ${failures} 延迟 avg ${s.avg}ms p50 ${s.p50}ms p95 ${s.p95}ms max ${s.max}ms` +
      (rtf.length ? ` · RTF avg ${rtAvg.toFixed(3)}` : '')
  );
  if (lastText) console.log(`最后一次结果：${lastText}`);
  if (ref && lastText) console.log(`CER：${(cer(lastText, ref) * 100).toFixed(1)}%`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
