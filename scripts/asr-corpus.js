#!/usr/bin/env node
'use strict';
// Prepare a reproducible manifest from authorized LOCAL audio; never downloads models or recordings.
const fs = require('node:fs');
const path = require('node:path');
const { hash, pcmWav } = require('../src/lib/asr-regression');
function prepare(inputPath, outputPath) {
  const manifest = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error('缺少语料');
  const ids = new Set();
  for (const file of manifest.files) {
    if (!file.id || ids.has(file.id) || !file.source || !file.license || /REPLACE/i.test(file.source + file.license) || !file.reference || !Array.isArray(file.tags) || !file.tags.length) throw new Error('需要唯一 id、参考、来源、授权和标签（替换模板占位内容）');
    ids.add(file.id);
    const audioPath = path.resolve(path.dirname(inputPath), file.path);
    const data = fs.readFileSync(audioPath); pcmWav(data);
    file.sha256 = hash(data); file.path = path.relative(path.dirname(outputPath), audioPath);
  }
  fs.writeFileSync(outputPath, JSON.stringify(manifest, null, 2) + '\n');
}
if (require.main === module) {
  try { if (process.argv.length !== 4) throw new Error('用法：node scripts/asr-corpus.js local-input.json local-manifest.json'); prepare(process.argv[2], process.argv[3]); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
module.exports = { prepare };
