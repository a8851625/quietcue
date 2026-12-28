'use strict';

const { ensureRepoRoot, git, ghBin, run, fail, pass } = require('./common');

const PREFIX = 'PREFLIGHT FAIL';

function main() {
  const problems = [];

  try {
    ensureRepoRoot();
  } catch (err) {
    problems.push(err.message);
  }

  try {
    const major = Number(process.versions.node.split('.')[0]);
    if (major < 22) problems.push(`Node 版本过低: ${process.version}（需要 22+）`);
  } catch (_) {
    problems.push('无法读取 Node 版本');
  }

  for (const cmd of ['git', 'npm']) {
    const result = run(cmd, ['--version']);
    if (!result.ok) problems.push(`缺少命令 ${cmd}: ${result.stderr || result.stdout}`);
  }

  const gh = run(ghBin(), ['--version']);
  if (!gh.ok) problems.push(`缺少 gh 或 gh 不可用: ${gh.stderr || gh.stdout}`);

  try {
    const top = git('rev-parse', '--show-toplevel');
    pass(`PREFLIGHT OK: repo=${top} node=${process.version}`);
  } catch (err) {
    problems.push(`无法读取 Git 仓库: ${err.message}`);
  }

  if (problems.length) {
    fail(PREFIX, problems.join('; '));
  }
}

try {
  main();
} catch (err) {
  fail(PREFIX, err && err.message ? err.message : String(err));
}
