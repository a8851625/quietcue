#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { decideDefault, publicSummary } = require('../src/lib/asr-evidence');
function decision(paths) {
  if (paths.length !== 3) throw new Error('用法：npm run benchmark:decision -- LOCAL_TINY.json LOCAL_QWEN.json LOCAL_FUNASR.json');
  const reports = paths.map(p => JSON.parse(fs.readFileSync(p, 'utf8')));
  if (new Set(reports.map(r => r.conditions?.engine)).size !== 3) throw new Error('需要不同的 tinyasr / qwen / funasr 报告');
  return { ...decideDefault(reports), reports: reports.map(publicSummary) };
}
if (require.main === module) {
  try { console.log(JSON.stringify(decision(process.argv.slice(2)), null, 2)); }
  catch (_) { console.error('决策缺少有效的三引擎本地报告；保持默认 MANUAL_PENDING'); process.exitCode = 1; }
}
module.exports = { decision };
