'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { version } = require('../package.json');
const { errorSummary } = require('../src/lib/diagnostic-export');
const MANUAL_IDS = ['M1', 'M2', 'M3'];
function manualChecklist(input) {
  if (!Array.isArray(input) || input.length !== MANUAL_IDS.length || new Set(input.map(i => i.id)).size !== MANUAL_IDS.length) throw new Error('人工清单需要唯一 M1/M2/M3');
  return MANUAL_IDS.map(id => {
    const row = input.find(i => i.id === id);
    if (!row || !['MANUAL_PENDING', 'PASS', 'FAIL'].includes(row.status)) throw new Error('人工验收状态非法');
    if (row.status !== 'MANUAL_PENDING' && (!/^[a-f0-9]{40}$/.test(row.sourceSha || '') || !Array.isArray(row.evidence) || !row.evidence.length || row.evidence.some(e => typeof e.command !== 'string' || !e.command.trim() || !Number.isInteger(e.exitCode) || typeof e.observation !== 'string' || !e.observation.trim()) || row.status === 'PASS' && row.evidence.some(e => e.exitCode !== 0 || /\b(REPLACE|MANUAL_PENDING|UNMEASURED|SKIP)\b/.test(e.command + ' ' + e.observation)))) throw new Error('人工结果缺少真实 SHA/命令/退出码/观察记录');
    return { id, status: row.status }; // never re-export private observations or commands
  });
}
function parseArgs(argv) {
  const options = {};
  const allowed = ['mode', 'output', 'engine', 'manifest', 'thresholds', 'engine-version', 'model-version', 'url', 'model-dir', 'runs', 'baseline', 'checklist'];
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !allowed.includes(key) || !argv[i + 1] || argv[i + 1].startsWith('--') || key in options) throw new Error('验证入口参数非法/缺失/重复');
    options[key] = argv[i + 1];
  }
  if (!['mock', 'real-model', 'real-screen', 'device-plan'].includes(options.mode) || !options.output) throw new Error('需要 --mode mock|real-model|real-screen|device-plan 和 --output FILE');
  return options;
}
function plan(options) {
  if (options.mode === 'device-plan') return [];
  if (options.mode === 'mock') return ['answers', 'import', 'mock'].map(name => ['node', `test/e2e-${name}.js`]);
  if (options.mode === 'real-screen') return [['node', 'test/e2e-features.js', path.join(path.dirname(options.output), 'real-screen'), 'realScreen']];
  const identified = value => /^[A-Za-z0-9._+-]{1,128}$/.test(value || '') && !/^(REPLACE|ACTUAL|YOUR|UNMEASURED)/i.test(value);
  if (!['qwen', 'funasr', 'tinyasr'].includes(options.engine) || !options.manifest || !options.thresholds || options.engine !== 'tinyasr' && (!identified(options['engine-version']) || !identified(options['model-version'])) || options.engine === 'tinyasr' && !options['model-dir']) throw new Error('真实模型需要引擎、授权清单、门槛、实际版本；tinyasr 需要模型目录');
  const args = ['node', 'scripts/asr-benchmark.js', '--transport', options.engine === 'tinyasr' ? 'stream' : options.engine === 'funasr' ? 'ws' : 'rest'];
  for (const key of ['engine', 'manifest', 'thresholds', 'engine-version', 'model-version', 'url', 'model-dir', 'runs', 'baseline']) if (options[key]) args.push(`--${key}`, options[key]);
  args.push('--output', options.output + '.private-benchmark.json');
  return [args];
}
function safeCommand(command) {
  return command.map((v, i) => /^\w+:\/\//.test(v) || i > 1 && /^(\/|\.\.?\/)/.test(v) || ['--key', '--url', '--manifest', '--thresholds', '--model-dir', '--baseline', '--output'].includes(command[i - 1]) ? '[LOCAL_INPUT]' : v);
}
function run(command, env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, command.slice(1), { cwd: path.resolve(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-2000000); });
    child.once('error', error => resolve({ exitCode: 1, output: '', error: errorSummary(error) }));
    child.once('close', code => resolve({ exitCode: code ?? 1, output }));
  });
}
async function validateLocal(options, execute = run) {
  const commands = plan(options);
  let sourceSha = null; try { sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch (_) { /* no checkout */ }
  const report = { schemaVersion: 1, sourceSha, version, mode: options.mode,
    hardware: { platform: process.platform, arch: process.arch, os: os.release(), cpu: os.cpus()[0]?.model, memoryBytes: os.totalmem() },
    commands: [], status: options.mode === 'device-plan' ? 'MANUAL_PENDING' : 'FAIL',
    manual: MANUAL_IDS.map(id => ({ id, status: 'MANUAL_PENDING' })),
    limitations: options.mode === 'mock' ? 'deterministic fixtures; no real model/device/permissions' : options.mode === 'real-screen' ? 'screen capture with mock LLM; no real ASR/microphone/system audio or installation validation' : 'hardware, Keychain/TCC, signing and release require separate observations; private benchmark contains transcripts and must stay local' };
  if (options.checklist) {
    const checklist = JSON.parse(fs.readFileSync(options.checklist, 'utf8'));
    if (checklist.schemaVersion !== 1) throw new Error('人工清单格式版本非法');
    report.manual = manualChecklist(checklist.items);
  }
  if (options.mode === 'real-screen' && process.platform !== 'darwin') { report.reason = 'real screen requires an authorized macOS host'; return report; }
  for (const command of commands) {
    const result = await execute(command, { ...process.env, ...(options.mode === 'real-screen' ? { QC_E2E_REAL_SCREEN: '1' } : {}) });
    const skipped = options.mode === 'real-screen' && /SKIP realScreen/.test(result.output || '');
    report.commands.push({ command: safeCommand(command), exitCode: result.exitCode, skipped, error: result.error || null });
    if (result.exitCode !== 0 || skipped) return report;
  }
  if (options.mode === 'real-model') {
    const benchmark = JSON.parse(fs.readFileSync(options.output + '.private-benchmark.json', 'utf8'));
    if (benchmark.assessment?.status !== 'PASS' || benchmark.exitCode !== 0 || !benchmark.summary?.successes || benchmark.summary.failures) return report;
    report.corpusHash = benchmark.corpusHash; report.conditions = { engine: benchmark.conditions.engine, engineVersion: benchmark.conditions.engineVersion, modelVersion: benchmark.conditions.modelVersion };
    report.assessment = benchmark.assessment; report.summary = benchmark.summary;
  }
  if (commands.length) report.status = options.mode === 'mock' ? 'MOCK_PASS' : options.mode === 'real-model' ? 'MODEL_THRESHOLD_PASS' : 'SCREEN_CAPTURE_PASS';
  return report;
}
async function main() {
  const options = parseArgs(process.argv.slice(2));
  fs.mkdirSync(path.dirname(options.output), { recursive: true });
  const report = await validateLocal(options);
  fs.writeFileSync(options.output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report));
  if (report.status === 'FAIL') process.exitCode = 1;
}
if (require.main === module) main().catch(error => { console.error('验证入口失败：' + errorSummary(error).category + '；缺少输入/资源不会算通过'); process.exitCode = 1; });
module.exports = { manualChecklist, parseArgs, plan, safeCommand, validateLocal };
