'use strict';

const {
  OWNER_REPO,
  repoName,
  baseBranch,
  ensureRepoRoot,
  findLine,
  readWorkspaceFile,
  ghApi,
  latestCheckRuns,
  requireCheckRuns,
  fail,
  pass,
} = require('./common');

const PREFIX = 'DELIVERY GATE FAIL';
const REQUIRED_MAIN_JOBS = ['Gate / Gate Passed (aggregated)', 'Delivery Passed (aggregated)'];

function main() {
  ensureRepoRoot();

  const repo = repoName();
  const base = baseBranch();
  const text = readWorkspaceFile('delivery.md');
  const deliveredLines = findLine(text, 'DELIVERED');
  if (deliveredLines.length !== 1) {
    fail(PREFIX, `delivery.md 必须恰好有一行 DELIVERED，当前 ${deliveredLines.length} 行`);
  }
  const delivered = deliveredLines[0];
  if (delivered.repo !== repo) fail(PREFIX, `DELIVERED repo 应为 ${repo}，实际 ${delivered.repo || '(空)'}`);
  if (delivered.base !== base) fail(PREFIX, `DELIVERED base 应为 ${base}，实际 ${delivered.base || '(空)'}`);
  if (delivered.result !== 'MERGED') fail(PREFIX, `DELIVERED result 必须为 MERGED，实际 ${delivered.result || '(空)'}`);
  if (!/^\d+$/.test(delivered.pr || '')) fail(PREFIX, `DELIVERED pr 无效: ${delivered.pr || '(空)'}`);
  if (!/^[0-9a-fA-F]{40}$/.test(delivered.head_sha || '')) fail(PREFIX, `DELIVERED head_sha 无效: ${delivered.head_sha || '(空)'}`);
  if (!/^[0-9a-fA-F]{40}$/.test(delivered.merge_sha || '')) fail(PREFIX, `DELIVERED merge_sha 无效: ${delivered.merge_sha || '(空)'}`);

  const pull = ghApi(`repos/${OWNER_REPO}/pulls/${delivered.pr}`);
  if (pull.state !== 'closed' || !pull.merged) {
    fail(PREFIX, `PR #${delivered.pr} 尚未合并: state=${pull.state} merged=${pull.merged}`);
  }
  if (pull.base?.ref !== base) fail(PREFIX, `PR #${delivered.pr} base 不是 ${base}: ${pull.base?.ref}`);
  if (pull.head?.sha !== delivered.head_sha) {
    fail(PREFIX, `PR head 与 delivery.md 不一致: pr=${pull.head?.sha} doc=${delivered.head_sha}`);
  }
  if (pull.merge_commit_sha !== delivered.merge_sha) {
    fail(PREFIX, `PR merge_sha 与 delivery.md 不一致: pr=${pull.merge_commit_sha} doc=${delivered.merge_sha}`);
  }

  const mainRef = ghApi(`repos/${OWNER_REPO}/git/ref/heads/${encodeURIComponent(base)}`);
  if (mainRef.object?.sha !== delivered.merge_sha) {
    fail(PREFIX, `${base} 最新提交与 merge_sha 不一致: main=${mainRef.object?.sha} doc=${delivered.merge_sha}`);
  }

  const checkRuns = latestCheckRuns(delivered.merge_sha);
  requireCheckRuns(checkRuns, REQUIRED_MAIN_JOBS);

  pass(`DELIVERY GATE PASS: ${repo} PR=#${delivered.pr} merge=${delivered.merge_sha}`);
}

try {
  main();
} catch (err) {
  fail(PREFIX, err && err.message ? err.message : String(err));
}
