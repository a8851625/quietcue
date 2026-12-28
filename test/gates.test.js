'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTokens, findLine, parseChecks } = require('../scripts/gates/common');

test('parseTokens 支持带引号与转义的值', () => {
  const tokens = parseTokens('name="e2e-answers" result=pass evidence="node test/e2e-answers.js: 89/89 \\"ok\\""');
  assert.deepEqual(tokens, {
    name: 'e2e-answers',
    result: 'pass',
    evidence: 'node test/e2e-answers.js: 89/89 "ok"',
  });
});

test('findLine 只匹配行首机器行并返回多个', () => {
  const text = [
    'CHANGED_FILE repo=quietcue path=src/main.js',
    'CHANGED_FILE repo=quietcue path=test/e2e-answers.js',
    '说明 CHANGED_FILE 不应匹配',
  ].join('\n');
  const lines = findLine(text, 'CHANGED_FILE');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].path, 'src/main.js');
  assert.equal(lines[1].path, 'test/e2e-answers.js');
});

test('parseChecks 解析 TESTED 报告中的 CHECK 行', () => {
  const text = [
    'TESTED repo=quietcue pr=12 sha=0123456789012345678901234567890123456789 base=main result=PASS',
    'CHECK name="unit" result=pass evidence="npm test: 132/132"',
    'CHECK name="github-actions" result=pass evidence="https://github.com/a8851625/quietcue/actions/runs/1"',
  ].join('\n');
  const checks = parseChecks(text);
  assert.deepEqual(checks, [
    { name: 'unit', result: 'pass', evidence: 'npm test: 132/132' },
    { name: 'github-actions', result: 'pass', evidence: 'https://github.com/a8851625/quietcue/actions/runs/1' },
  ]);
});
