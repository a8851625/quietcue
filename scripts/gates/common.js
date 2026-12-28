'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const OWNER_REPO = 'a8851625/quietcue';

function workspace() {
  return (process.env.AGENTFLOW_WORKSPACE || '').trim() || process.cwd();
}

function repoName() {
  return (process.env.AGENTFLOW_REPOSITORY_NAME || '').trim() || 'quietcue';
}

function baseBranch() {
  return (process.env.AGENTFLOW_BASE_BRANCH || '').trim() || 'main';
}

function workBranch() {
  const env = (process.env.AGENTFLOW_WORK_BRANCH || '').trim();
  if (env) return env;
  try {
    return git('rev-parse', '--abbrev-ref', 'HEAD');
  } catch (_) {
    return '';
  }
}

function run(command, args, options = {}) {
  try {
    const stdout = execFileSync(command, args, {
      cwd: options.cwd || process.cwd(),
      env: options.env || process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: options.timeoutMs || 60000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout: String(stdout || '').trim(), stderr: '' };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err.stdout || '').trim(),
      stderr: String(err.stderr || err.message || '').trim(),
      status: typeof err.status === 'number' ? err.status : 1,
    };
  }
}

function mustRun(command, args, options = {}) {
  const result = run(command, args, options);
  if (!result.ok) {
    throw new Error(`${command} ${args.join(' ')} 失败: ${result.stderr || result.stdout || 'unknown error'}`);
  }
  return result.stdout;
}

function git(...args) {
  return mustRun('git', args);
}

function gitResult(...args) {
  return run('git', args);
}

function ensureRepoRoot() {
  const top = git('rev-parse', '--show-toplevel');
  const cwd = fs.realpathSync(process.cwd());
  const topReal = fs.realpathSync(top);
  if (cwd !== topReal) {
    throw new Error(`门禁必须在 Git 仓库根目录执行: cwd=${cwd} top=${topReal}`);
  }
}

function ensureClean() {
  const status = git('status', '--porcelain');
  if (status) {
    throw new Error(`工作区不干净:\n${status}`);
  }
}

function diffFiles(base) {
  const out = git('diff', '--name-only', `${base}...HEAD`);
  return out.split('\n').map((s) => s.trim()).filter(Boolean).sort();
}

function checkDiff(base) {
  const result = gitResult('diff', '--check', `${base}...HEAD`);
  if (!result.ok) {
    throw new Error(`git diff --check 失败:\n${result.stdout || result.stderr}`);
  }
}

function parseTokens(line) {
  const tokens = {};
  const re = /([a-zA-Z0-9_-]+)=("(?:[^"\\]|\\.)*"|\S+)/g;
  let match;
  while ((match = re.exec(line)) !== null) {
    let value = match[2];
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    tokens[match[1]] = value;
  }
  return tokens;
}

function findLine(text, key) {
  const re = new RegExp(`^${key}\\s+(.+)$`, 'gm');
  const matches = [];
  let match;
  while ((match = re.exec(text)) !== null) matches.push(parseTokens(match[1]));
  return matches;
}

function parseChecks(text) {
  return findLine(text, 'CHECK').map((tokens) => ({
    name: tokens.name || '',
    result: tokens.result || '',
    evidence: tokens.evidence || '',
  }));
}

function readWorkspaceFile(name) {
  const file = path.join(workspace(), name);
  if (!fs.existsSync(file)) throw new Error(`缺少 ${name}: ${file}`);
  return fs.readFileSync(file, 'utf8');
}

function ghBin() {
  const dir = (process.env.AGENTFLOW_WORKSPACE_GIT_BINS || '').trim();
  if (dir) {
    const candidate = path.join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'gh';
}

function ghApi(endpoint) {
  const result = run(ghBin(), ['api', endpoint], {
    env: { ...process.env, GH_HOST: 'github.com' },
    timeoutMs: 60000,
  });
  if (!result.ok) {
    throw new Error(`gh api ${endpoint} 失败: ${result.stderr || result.stdout}`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch (err) {
    throw new Error(`gh api ${endpoint} 返回非 JSON: ${result.stdout.slice(0, 200)}`);
  }
}

function latestCheckRuns(sha) {
  const data = ghApi(`repos/${OWNER_REPO}/commits/${sha}/check-runs?per_page=100`);
  const map = new Map();
  for (const run of data.check_runs || []) {
    map.set(run.name, run);
  }
  return map;
}

function requireCheckRuns(map, names) {
  const missing = [];
  for (const name of names) {
    const run = map.get(name);
    if (!run) {
      missing.push(`${name} (missing)`);
      continue;
    }
    if (run.status !== 'completed' || run.conclusion !== 'success') {
      missing.push(`${name} (status=${run.status}, conclusion=${run.conclusion})`);
    }
  }
  if (missing.length) {
    throw new Error(`必需 CI 检查未全部 completed+success: ${missing.join('; ')}`);
  }
}

function fail(prefix, message) {
  console.error(`${prefix}: ${message}`);
  process.exit(1);
}

function pass(message) {
  console.log(message);
}

module.exports = {
  OWNER_REPO,
  workspace,
  repoName,
  baseBranch,
  workBranch,
  run,
  mustRun,
  git,
  gitResult,
  ensureRepoRoot,
  ensureClean,
  diffFiles,
  checkDiff,
  parseTokens,
  findLine,
  parseChecks,
  readWorkspaceFile,
  ghBin,
  ghApi,
  latestCheckRuns,
  requireCheckRuns,
  fail,
  pass,
};
