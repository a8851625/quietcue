'use strict';
// Evidence policy is separate from recognition. Fixtures may exercise it but never
// become real-model evidence merely because their metrics meet a target.
const { createHash } = require('node:crypto');
const FIXED_TARGETS = require('../../docs/tinyasr-thresholds.json');
const GROUPS = ['zh', 'en', 'mixed', 'noise-or-far-field', 'terminology'];
const METRICS = ['cer', 'failureRate', 'firstDeltaMs.p95', 'finalLatencyMs.p95', 'rtf.avg', 'wasmMemoryBytes.p95'];
const SUMMARY_KEYS = ['attempts', 'successes', 'failures', 'failureRate', 'cer', 'cerAttempts', 'firstDeltaMs', 'finalLatencyMs', 'rtf', 'latencyMs', 'loadMs', 'wasmMemoryBytes', 'workerHeapBytes', 'workerCpuMs', 'processCpuMs', 'processRssBytes', 'partialEvents', 'finalEvents', 'replaceEvents', 'languageSwitches', 'backendCpuMs', 'backendRssBytes'];
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const get = (obj, key) => key.split('.').reduce((v, k) => v?.[k], obj);
const identity = value => /^[A-Za-z0-9._+-]{1,128}$/.test(String(value || '')) && !/^(ACTUAL|YOUR|REPLACE|UNMEASURED|mock|fixture|test|protocol)/i.test(String(value));
const inGroup = (tags, group) => group === 'noise-or-far-field' ? ['noise', 'noisy', 'far-field'].some(t => tags.includes(t)) : tags.includes(group);

function coverage(report, policy = {}) {
  return Object.fromEntries(GROUPS.map(group => {
    const files = (report.corpus || []).filter(f => inGroup(f.tags || [], group));
    // Repeated runs and aliases of one recording cannot satisfy sample diversity.
    const unique = [...new Map(files.map(f => [f.sha256, f])).values()];
    const speakers = new Set(unique.flatMap(f => f.speakers || []).filter(Boolean)).size;
    const durationMs = unique.reduce((n, f) => n + (Number.isFinite(f.durationMs) ? f.durationMs : 0), 0);
    return [group, { files: unique.length, speakers, durationMs, status: unique.length >= policy.minFilesPerGroup && speakers >= policy.minSpeakersPerGroup && durationMs >= policy.minDurationMsPerGroup ? 'PASS' : 'UNMEASURED' }];
  }));
}
function confirmationStatus(report, thresholds, confirmation) {
  const p = confirmation?.coverage;
  const time = Date.parse(confirmation?.confirmedAt);
  return confirmation?.schemaVersion === 1 && confirmation.accepted === true && confirmation.thresholdsHash === digest(thresholds) && Number.isFinite(time) && time <= Date.parse(report.startedAt) &&
    p && p.minFilesPerGroup >= 2 && p.minSpeakersPerGroup >= 2 && p.minDurationMsPerGroup > 0 && Number.isInteger(p.minRuns) && p.minRuns >= 3 && report.conditions?.runs >= p.minRuns ? 'PASS' : 'MANUAL_PENDING';
}
function evaluateEvidence(report, thresholds, confirmation) {
  const reasons = [];
  const confirmed = confirmationStatus(report, thresholds, confirmation);
  if (confirmed !== 'PASS') reasons.push('THRESHOLDS_NOT_CONFIRMED_BEFORE_RUN');
  const real = report.provenance?.kind === 'real' && report.provenance.authorized === true;
  if (!real) reasons.push('REAL_AUTHORIZED_CORPUS_REQUIRED');
  if (report.sourceDirty !== false || !/^[a-f0-9]{40}$/.test(report.headSha || '')) reasons.push('SOURCE_IDENTITY_UNMEASURED');
  if (!['tinyasr', 'qwen', 'funasr'].includes(report.conditions?.engine) || !['engineVersion', 'modelVersion'].every(k => identity(report.conditions?.[k]))) reasons.push('MODEL_IDENTITY_UNMEASURED');
  if (!report.summary?.successes || report.summary.failures) reasons.push('FAILED_OR_MISSING_ATTEMPTS');
  if (!report.rows?.length || report.rows.some(r => r.status !== 'success' || r.actualAdapter !== report.conditions?.engine)) reasons.push('ACTUAL_ENGINE_NOT_VERIFIED');
  const groups = coverage(report, confirmation?.coverage);
  if (Object.values(groups).some(g => g.status !== 'PASS')) reasons.push('INSUFFICIENT_SCENARIO_COVERAGE');
  const required = report.conditions?.engine === 'tinyasr' ? METRICS : METRICS.filter(k => !k.startsWith('wasm'));
  if (required.some(name => Number.isFinite(thresholds[name]) && thresholds[name] > FIXED_TARGETS[name])) reasons.push('TARGETS_RELAXED');
  const checks = required.map(name => {
    const value = get(report.summary, name), limit = thresholds[name];
    const root = name.split('.')[0];
    const complete = root === 'cer' ? report.summary?.cerAttempts === report.summary?.successes : !name.includes('.') || report.summary?.[root]?.count === report.summary?.successes;
    return { name, value: Number.isFinite(value) ? value : null, limit: Number.isFinite(limit) ? limit : null,
      status: !complete || !Number.isFinite(value) || !Number.isFinite(limit) ? 'UNMEASURED' : value <= limit ? 'PASS' : 'FAIL' };
  });
  if (checks.some(c => c.status === 'UNMEASURED')) reasons.push('METRICS_UNMEASURED');
  if (checks.some(c => c.status === 'FAIL')) reasons.push('THRESHOLD_FAILED');
  const groupChecks = Object.fromEntries(GROUPS.map(group => [group, required.map(name => {
    const summary = report.scenarioGroups?.[group], value = get(summary, name), limit = thresholds[name], root = name.split('.')[0];
    const complete = root === 'cer' ? summary?.cerAttempts === summary?.successes : !name.includes('.') || summary?.[root]?.count === summary?.successes;
    return { name, status: !complete || !Number.isFinite(value) || !Number.isFinite(limit) ? 'UNMEASURED' : value <= limit ? 'PASS' : 'FAIL' };
  })]));
  if (Object.values(groupChecks).flat().some(c => c.status === 'FAIL')) reasons.push('THRESHOLD_FAILED');
  if (Object.values(groupChecks).flat().some(c => c.status === 'UNMEASURED')) reasons.push('GROUP_METRICS_UNMEASURED');
  return { status: reasons.length ? reasons.includes('THRESHOLD_FAILED') || reasons.includes('FAILED_OR_MISSING_ATTEMPTS') ? 'FAIL' : 'MANUAL_PENDING' : 'PASS', confirmation: confirmed, thresholdsHash: digest(thresholds), coverage: groups, checks, groupChecks, reasons: [...new Set(reasons)] };
}

function compareEngines(report, other) {
  const a = report.conditions || {}, b = other.conditions || {};
  const identified = [a, b].every(c => ['engine', 'engineVersion', 'modelVersion'].every(k => identity(c[k])));
  const qualityKeys = ['corpusHash', 'runs', 'languagePolicy', 'contextHash', 'mode'];
  const responseKeys = [...qualityKeys, 'hardware', 'backendHardware', 'realtime', 'chunkMs', 'timing', 'responseLoadBoundary', 'stream'];
  const unknown = v => v === undefined || v === null || v === 'UNMEASURED';
  const state = (keys, missing = false) => keys.some(k => !unknown(a[k]) && !unknown(b[k]) && JSON.stringify(canonical(a[k])) !== JSON.stringify(canonical(b[k]))) ? 'INCOMPATIBLE' : keys.some(k => unknown(a[k]) || unknown(b[k])) || !identified || missing ? 'UNMEASURED' : 'MEASURED';
  const quality = { status: state(qualityKeys, [report, other].some(r => !Number.isFinite(r.summary?.cer) || !Number.isFinite(r.summary?.failureRate))) };
  const restMixed = (a.transport === 'rest' || b.transport === 'rest') && a.transport !== b.transport;
  const response = { status: restMixed ? 'INCOMPATIBLE' : state(responseKeys, [a.backendHardware, b.backendHardware].includes('UNMEASURED') || [report, other].some(r => !Number.isFinite(r.summary?.firstDeltaMs?.p95) || !Number.isFinite(r.summary?.finalLatencyMs?.p95))) };
  const endToEnd = { status: restMixed ? 'INCOMPATIBLE' : state([...responseKeys, 'loadPolicy', 'cacheState'], [report, other].some(r => !Number.isFinite(r.summary?.rtf?.avg))) };
  const resources = { status: state([...responseKeys, 'resourceScope', 'resourceSampling'], [report, other].some(r => !Number.isFinite(r.summary?.processCpuMs?.avg) || !Number.isFinite(r.summary?.processRssBytes?.p95))) };
  const sections = { quality, response, endToEnd, resources };
  for (const [section, names] of [['quality', ['cer', 'failureRate']], ['response', ['firstDeltaMs.p95', 'finalLatencyMs.p95']], ['endToEnd', ['rtf.avg']], ['resources', ['processCpuMs.avg', 'processRssBytes.p95']]]) {
    sections[section].deltas = Object.fromEntries(names.map(k => [k, sections[section].status === 'MEASURED' && Number.isFinite(get(report.summary, k)) && Number.isFinite(get(other.summary, k)) ? get(report.summary, k) - get(other.summary, k) : null]));
  }
  return { status: Object.values(sections).some(s => s.status === 'INCOMPATIBLE') ? 'INCOMPATIBLE' : Object.values(sections).some(s => s.status === 'UNMEASURED') ? 'UNMEASURED' : 'MEASURED', ...sections,
    reason: 'Only MEASURED sections permit comparison; cold Worker wall RTF and client-only resources are not backend comparisons', engines: [a.engine, b.engine] };
}
function decideDefault(reports = []) {
  const tiny = reports.find(r => r.conditions?.engine === 'tinyasr');
  const peers = ['qwen', 'funasr'].map(engine => reports.find(r => r.conditions?.engine === engine));
  const comparisons = tiny ? peers.filter(Boolean).map(r => compareEngines(tiny, r)) : [];
  const sufficient = tiny && peers.every(Boolean) && [tiny, ...peers].every(r => evaluateEvidence(r, r.thresholds || {}, r.confirmation).status === 'PASS') && comparisons.every(c => c.quality.status === 'MEASURED' && c.response.status === 'MEASURED');
  const competitive = sufficient && comparisons.every(c => c.quality.deltas.cer <= 0 && c.response.deltas['firstDeltaMs.p95'] <= 0 && c.response.deltas['finalLatencyMs.p95'] <= 0);
  return { decision: competitive ? 'EVIDENCE_SUPPORTS_TINYASR_REVIEW' : 'KEEP_DEFAULT', status: sufficient ? 'MEASURED' : 'MANUAL_PENDING',
    defaults: { asrProvider: 'deepseek', asrAdapter: 'qwen', tinyasrFallback: '' }, comparisons,
    reason: sufficient ? competitive ? 'Targets, coverage and comparable quality/response support product review; this command does not change settings' : 'TinyASR did not match both peers on quality and response' : 'Insufficient confirmed real evidence; offline/low-resource remains an optional positioning, not a measured recommendation' };
}
function safeSummary(summary = {}) {
  const number = v => Number.isFinite(v) && v >= 0 ? v : null;
  return Object.fromEntries(SUMMARY_KEYS.map(k => [k, summary[k] && typeof summary[k] === 'object' ? Object.fromEntries(['count', 'avg', 'p50', 'p95'].map(n => [n, number(summary[k][n])])) : number(summary[k])]));
}
function publicSummary(report) {
  // Allowlist all strings, including group keys. Never recursively copy raw input.
  const c = report.conditions || {}, e = report.evidence?.status === 'PASS' ? evaluateEvidence(report, report.thresholds || {}, report.confirmation) : report.evidence || {};
  const sha = (v, n = 64) => new RegExp(`^[a-f0-9]{${n}}$`).test(v || '') ? v : null;
  const safeIdentity = v => /^\d{1,3}$/.test(String(v)) ? String(v) : 'UNMEASURED';
  const reasonCodes = ['THRESHOLDS_NOT_CONFIRMED_BEFORE_RUN', 'REAL_AUTHORIZED_CORPUS_REQUIRED', 'SOURCE_IDENTITY_UNMEASURED', 'MODEL_IDENTITY_UNMEASURED', 'FAILED_OR_MISSING_ATTEMPTS', 'ACTUAL_ENGINE_NOT_VERIFIED', 'INSUFFICIENT_SCENARIO_COVERAGE', 'METRICS_UNMEASURED', 'THRESHOLD_FAILED', 'GROUP_METRICS_UNMEASURED', 'TARGETS_RELAXED', 'CORPUS_MISSING'];
  return { schemaVersion: 1, sourceSha: sha(report.headSha, 40), sourceDirty: report.sourceDirty !== false, corpusHash: sha(report.corpusHash), thresholdsHash: sha(e.thresholdsHash),
    startedAt: Number.isFinite(Date.parse(report.startedAt)) ? new Date(report.startedAt).toISOString() : null,
    reasons: (e.reasons || []).filter(code => reasonCodes.includes(code)),
    status: ['PASS', 'FAIL', 'MANUAL_PENDING'].includes(e.status) ? e.status : 'MANUAL_PENDING',
    conditions: { engine: ['tinyasr', 'qwen', 'funasr'].includes(c.engine) ? c.engine : 'UNMEASURED', engineVersion: c.engine === 'tinyasr' ? safeIdentity(c.engineVersion) : 'LOCAL_IDENTITY_HASHED', modelVersion: c.engine === 'tinyasr' ? sha(c.modelVersion, 40) : 'LOCAL_IDENTITY_HASHED', engineVersionHash: identity(c.engineVersion) ? digest(c.engineVersion) : null, modelVersionHash: identity(c.modelVersion) ? digest(c.modelVersion) : null, transport: ['rest', 'stream', 'ws'].includes(c.transport) ? c.transport : 'UNMEASURED', mode: ['balanced', 'low', 'accurate'].includes(c.mode) ? c.mode : 'UNMEASURED', runs: Number.isInteger(c.runs) ? c.runs : null, chunkMs: Number.isFinite(c.chunkMs) ? c.chunkMs : null, realtime: c.realtime === true, languagePolicyHash: c.languagePolicy ? digest(c.languagePolicy) : null, hardwareHash: c.hardware ? digest(c.hardware) : null, backendHardwareHash: c.backendHardware && c.backendHardware !== 'UNMEASURED' ? digest(c.backendHardware) : null, contextHash: sha(c.contextHash), loadPolicy: c.engine === 'tinyasr' ? 'cold-worker-per-attempt' : 'external-service', cacheState: 'UNMEASURED', resourceScope: c.engine === 'tinyasr' ? 'client-process-includes-asr' : 'client-only' },
    summary: safeSummary(report.summary), groups: Object.fromEntries(GROUPS.map(g => [g, safeSummary(report.scenarioGroups?.[g])])),
    coverage: Object.fromEntries(GROUPS.map(g => [g, { files: Number.isFinite(e.coverage?.[g]?.files) ? e.coverage[g].files : 0, speakers: Number.isFinite(e.coverage?.[g]?.speakers) ? e.coverage[g].speakers : 0, durationMs: Number.isFinite(e.coverage?.[g]?.durationMs) ? e.coverage[g].durationMs : 0, status: e.coverage?.[g]?.status === 'PASS' ? 'PASS' : 'UNMEASURED' }])),
    confirmation: e.confirmation === 'PASS' ? 'PASS' : 'MANUAL_PENDING',
    checks: (e.checks || []).filter(x => METRICS.includes(x.name)).map(x => ({ name: x.name, value: Number.isFinite(x.value) ? x.value : null, limit: Number.isFinite(x.limit) ? x.limit : null, status: ['PASS', 'FAIL'].includes(x.status) ? x.status : 'UNMEASURED' })),
    execution: { exitCode: Number.isInteger(report.exitCode) ? report.exitCode : null, command: 'npm run benchmark:asr -- --engine ENGINE --manifest LOCAL_MANIFEST --thresholds LOCAL_THRESHOLDS --confirmation LOCAL_CONFIRMATION --output LOCAL_REPORT --summary LOCAL_SUMMARY', timing: c.transport === 'rest' ? 'upload-start' : 'first-voiced-chunk/audio-delivery-end', resourceSampling: 'client-process peak sampled every 50ms and at completion; Worker snapshots; backend UNMEASURED' },
    decision: 'KEEP_DEFAULT', limitations: ['Raw audio, transcripts, file IDs, paths, URLs, operator identity and errors remain local', 'WASM capacity is not resident memory; client CPU/RSS is not external backend usage', 'Signing, permissions, microphone/system audio and power use: MANUAL_PENDING'] };
}
module.exports = { GROUPS, canonical, digest, identity, inGroup, coverage, evaluateEvidence, compareEngines, decideDefault, publicSummary };
