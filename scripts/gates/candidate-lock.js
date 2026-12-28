'use strict';

const fs = require('fs');
const path = require('path');
const {
  workspace,
  repoName,
  baseBranch,
  workBranch,
  ensureRepoRoot,
  ensureClean,
  diffFiles,
  checkDiff,
  findLine,
  git,
  fail,
  pass,
} = require('./common');

const PREFIX = 'IMPLEMENT GATE FAIL';

function main() {
  ensureRepoRoot();
  ensureClean();

  const repo = repoName();
  const base = baseBranch();
  const branch = workBranch();
  const head = git('rev-parse', 'HEAD');
  const ws = workspace();
  const implPath = path.join(ws, 'implementation.md');
  if (!fs.existsSync(implPath)) {
    fail(PREFIX, `缺少 implementation.md: ${implPath}`);
  }
  const text = fs.readFileSync(implPath, 'utf8');

  const candidates = findLine(text, 'CANDIDATE');
  if (candidates.length !== 1) {
    fail(PREFIX, `implementation.md 必须恰好有一行 CANDIDATE，当前 ${candidates.length} 行`);
  }
  const candidate = candidates[0];
  if (candidate.repo !== repo) fail(PREFIX, `CANDIDATE repo 应为 ${repo}，实际 ${candidate.repo || '(空)'}`);
  if (candidate.base !== base) fail(PREFIX, `CANDIDATE base 应为 ${base}，实际 ${candidate.base || '(空)'}`);
  if (candidate.branch !== branch) fail(PREFIX, `CANDIDATE branch 应为 ${branch}，实际 ${candidate.branch || '(空)'}`);
  if (!/^[0-9a-fA-F]{40}$/.test(candidate.sha || '')) {
    fail(PREFIX, `CANDIDATE sha 不是 40 位提交 SHA: ${candidate.sha || '(空)'}`);
  }
  if (candidate.sha.toLowerCase() !== head.toLowerCase()) {
    fail(PREFIX, `CANDIDATE sha 与 HEAD 不一致: candidate=${candidate.sha} head=${head}`);
  }

  const changedLines = findLine(text, 'CHANGED_FILE');
  if (!changedLines.length) fail(PREFIX, 'implementation.md 缺少 CHANGED_FILE 行');
  const changed = [];
  for (const item of changedLines) {
    if (item.repo !== repo) fail(PREFIX, `CHANGED_FILE repo 应为 ${repo}，实际 ${item.repo || '(空)'}`);
    if (!item.path) fail(PREFIX, 'CHANGED_FILE 缺少 path');
    changed.push(item.path);
  }

  const actual = diffFiles(base);
  if (!actual.length) fail(PREFIX, `${base}...HEAD 没有实际改动`);
  const expectedSet = new Set(changed);
  const actualSet = new Set(actual);
  const missing = actual.filter((file) => !expectedSet.has(file));
  const extra = changed.filter((file) => !actualSet.has(file));
  if (missing.length) fail(PREFIX, `implementation.md 缺少实际改动文件: ${missing.join(', ')}`);
  if (extra.length) fail(PREFIX, `implementation.md 多出未改动文件: ${extra.join(', ')}`);

  const banned = changed.filter((file) =>
    file.startsWith('node_modules/') ||
    file.startsWith('dist/') ||
    file.startsWith('.agentflow/') ||
    /(^|\/)\.env(\.|$)/.test(file) ||
    /\.(dmg|zip|log)$/i.test(file)
  );
  if (banned.length) fail(PREFIX, `禁止提交构建产物/缓存/日志/密钥文件: ${banned.join(', ')}`);

  checkDiff(base);
  pass(`IMPLEMENT GATE PASS: ${repo} HEAD=${head} files=${changed.length}`);
}

try {
  main();
} catch (err) {
  fail(PREFIX, err && err.message ? err.message : String(err));
}
