'use strict';

const {
  OWNER_REPO,
  repoName,
  baseBranch,
  ensureRepoRoot,
  ensureClean,
  diffFiles,
  checkDiff,
  findLine,
  parseChecks,
  readWorkspaceFile,
  ghApi,
  latestCheckRuns,
  requireCheckRuns,
  git,
  fail,
  pass,
} = require('./common');

const PREFIX = 'TEST GATE FAIL';

const REQUIRED_CHECKS = ['unit', 'e2e-answers', 'e2e-import', 'e2e-mock-asr', 'github-actions'];
const REQUIRED_CI_JOBS = [
  'Gate / Unit',
  'Gate / E2E Answers',
  'Gate / E2E Import',
  'Gate / E2E Mock ASR',
  'Gate / Gate Passed (aggregated)',
  'Delivery Passed (aggregated)',
];

function main() {
  ensureRepoRoot();
  ensureClean();

  const repo = repoName();
  const base = baseBranch();
  const head = git('rev-parse', 'HEAD');
  const status = git('status', '--porcelain');
  if (status) fail(PREFIX, `工作区不干净:\n${status}`);

  const mrText = readWorkspaceFile('mr-body.md');
  const prLines = findLine(mrText, 'PR');
  if (prLines.length !== 1) fail(PREFIX, `mr-body.md 必须恰好有一行 PR，当前 ${prLines.length} 行`);
  const pr = prLines[0];
  if (pr.repo !== repo) fail(PREFIX, `PR repo 应为 ${repo}，实际 ${pr.repo || '(空)'}`);
  if (pr.base !== base) fail(PREFIX, `PR base 应为 ${base}，实际 ${pr.base || '(空)'}`);
  if (pr.state !== 'OPEN') fail(PREFIX, `PR state 应为 OPEN，实际 ${pr.state || '(空)'}`);
  if (!/^\d+$/.test(pr.number || '')) fail(PREFIX, `PR number 无效: ${pr.number || '(空)'}`);
  if (pr.head !== head) fail(PREFIX, `PR head 与 HEAD 不一致: pr=${pr.head} head=${head}`);

  const reportText = readWorkspaceFile('test-report.md');
  const testedLines = findLine(reportText, 'TESTED');
  if (testedLines.length !== 1) fail(PREFIX, `test-report.md 必须恰好有一行 TESTED，当前 ${testedLines.length} 行`);
  const tested = testedLines[0];
  if (tested.repo !== repo) fail(PREFIX, `TESTED repo 应为 ${repo}，实际 ${tested.repo || '(空)'}`);
  if (tested.base !== base) fail(PREFIX, `TESTED base 应为 ${base}，实际 ${tested.base || '(空)'}`);
  if (tested.sha !== head) fail(PREFIX, `TESTED sha 与 HEAD 不一致: tested=${tested.sha} head=${head}`);
  if (tested.pr !== pr.number) fail(PREFIX, `TESTED pr 与 PR 行不一致: tested=${tested.pr} pr=${pr.number}`);
  if (tested.result !== 'PASS') fail(PREFIX, `TESTED result 必须为 PASS，实际 ${tested.result || '(空)'}`);

  const checks = parseChecks(reportText);
  if (!checks.length) fail(PREFIX, 'test-report.md 缺少 CHECK 机器行');
  const bad = checks.filter((c) => c.result !== 'pass' || !c.evidence);
  if (bad.length) {
    fail(PREFIX, `存在非 pass 或缺少 evidence 的 CHECK: ${bad.map((c) => `${c.name || '?'}=${c.result || '?'}`).join(', ')}`);
  }
  for (const name of REQUIRED_CHECKS) {
    if (!checks.some((c) => c.name === name && c.result === 'pass')) {
      fail(PREFIX, `缺少必需 CHECK name="${name}" result=pass`);
    }
  }

  const actual = diffFiles(base);
  if (!actual.length) fail(PREFIX, `${base}...HEAD 没有实际改动`);
  checkDiff(base);

  const pull = ghApi(`repos/${OWNER_REPO}/pulls/${pr.number}`);
  if (pull.state !== 'open') fail(PREFIX, `PR #${pr.number} 状态不是 open: ${pull.state}`);
  if (pull.merged) fail(PREFIX, `PR #${pr.number} 已经合并`);
  if (pull.draft) fail(PREFIX, `PR #${pr.number} 不能是 draft`);
  if (pull.base?.ref !== base) fail(PREFIX, `PR #${pr.number} base 不是 ${base}: ${pull.base?.ref}`);
  if (pull.head?.sha !== head) fail(PREFIX, `PR #${pr.number} head 不是当前 HEAD: ${pull.head?.sha} vs ${head}`);

  const checkRuns = latestCheckRuns(head);
  requireCheckRuns(checkRuns, REQUIRED_CI_JOBS);

  pass(`TEST GATE PASS: ${repo} PR=#${pr.number} HEAD=${head} jobs=${REQUIRED_CI_JOBS.length}`);
}

try {
  main();
} catch (err) {
  fail(PREFIX, err && err.message ? err.message : String(err));
}
