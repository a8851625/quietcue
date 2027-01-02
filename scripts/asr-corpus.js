#!/usr/bin/env node
'use strict';
// Prepare a reproducible manifest from authorized LOCAL audio; never downloads models or recordings.
const fs = require('node:fs');
const path = require('node:path');
const { hash, pcmWav } = require('../src/lib/asr-regression');
function prepare(inputPath, outputPath) {
  const manifest = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error('缺少语料');
  if (manifest.evidence?.kind === 'real' && manifest.evidence.authorized !== true) throw new Error('真实语料需要操作者确认授权；不下载或推断授权');
  const ids = new Set();
  for (const file of manifest.files) {
    if (!file.id || ids.has(file.id) || !file.source || !file.license || /REPLACE/i.test(file.source + file.license) || !file.reference || !Array.isArray(file.tags) || !file.tags.length) throw new Error('需要唯一 id、参考、来源、授权和标签（替换模板占位内容）');
    ids.add(file.id);
    if (manifest.evidence?.kind === 'real' && (!Array.isArray(file.speakers) || !file.speakers.length || file.speakers.some(s => typeof s !== 'string' || !s.trim()) || !['zh-Hans', 'zh-Hant', 'en', 'auto'].includes(file.language))) throw new Error('真实语料需要匿名 speakers 与明确 language；混说可显式选择 auto');
    const audioPath = path.resolve(path.dirname(inputPath), file.path);
    const data = fs.readFileSync(audioPath); pcmWav(data);
    file.sha256 = hash(data); file.path = path.relative(path.dirname(outputPath), audioPath);
  }
  fs.writeFileSync(outputPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
}
if (require.main === module) {
  try { if (process.argv.length !== 4) throw new Error('用法：node scripts/asr-corpus.js local-input.json local-manifest.json'); prepare(process.argv[2], process.argv[3]); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
module.exports = { prepare };
