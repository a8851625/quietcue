'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const handler = (_e, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

let transcribeSeq = 0;

contextBridge.exposeInMainWorld('qc', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  exportSettings: (opts) => ipcRenderer.invoke('settings:export', opts),
  importSettings: () => ipcRenderer.invoke('settings:import'),
  transcribe: (wavBytes, provider) => ipcRenderer.invoke('asr:transcribe', wavBytes, provider),
  transcribeStream: (wavBytes, provider, onDelta, opts, requestId) => {
    const id = requestId != null ? requestId : ++transcribeSeq;
    const off = subscribe('asr:transcribe-delta', (ev) => {
      if (!ev || ev.id !== id) return;
      try {
        if (typeof onDelta === 'function') onDelta(ev.delta || '', ev.text || '');
      } catch (_) {
        /* 渲染层回调异常不影响主进程收尾 */
      }
    });
    return ipcRenderer
      .invoke('asr:transcribe-stream', id, wavBytes, provider, opts && typeof opts === 'object' ? opts : {})
      .finally(off);
  },
  cancelTranscribeStream: (id) => ipcRenderer.invoke('asr:transcribe-cancel', id),
  ask: (payload) => ipcRenderer.invoke('ai:ask', payload),
  cancelAsk: (id) => ipcRenderer.invoke('ai:cancel', id),
  asrStreamStart: (who, opts) => ipcRenderer.invoke('asr:stream-start', who, opts),
  asrStreamPush: (id, samples, voiced) => ipcRenderer.send('asr:stream-push', id, samples, voiced),
  asrStreamStop: (id) => ipcRenderer.invoke('asr:stream-stop', id),
  localStreamStart: (who, opts) => ipcRenderer.invoke('asr:local-stream-start', who, opts),
  localStreamPush: (id, samples, voiced) => ipcRenderer.send('asr:local-stream-push', id, samples, voiced),
  localStreamConfig: (id, opts) => ipcRenderer.send('asr:local-stream-config', id, opts),
  localStreamStop: (id) => ipcRenderer.invoke('asr:local-stream-stop', id),
  useCloudServices: () => ipcRenderer.invoke('services:cloud'),
  serviceStatus: () => ipcRenderer.invoke('services:status'),
  restartService: () => ipcRenderer.invoke('services:restart'),
  discoverServices: () => ipcRenderer.invoke('services:discover'),
  exportDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),
  diagnose: () => ipcRenderer.invoke('diagnostics:run'),
  modelStatus: () => ipcRenderer.invoke('models:status'),
  downloadModel: id => ipcRenderer.invoke('models:download', id),
  importModel: id => ipcRenderer.invoke('models:import', id),
  removeModel: id => ipcRenderer.invoke('models:remove', id),
  cancelModel: id => ipcRenderer.invoke('models:cancel', id),
  onModelProgress: cb => subscribe('models:progress', cb),
  getAsrMetrics: () => ipcRenderer.invoke('asr:metrics'),
  saveSession: (session) => ipcRenderer.invoke('sessions:save', session),
  saveSessionSync: (session) => ipcRenderer.sendSync('sessions:save-sync', session),
  listSessions: () => ipcRenderer.invoke('sessions:list'),
  getSession: (id) => ipcRenderer.invoke('sessions:get', id),
  renameSession: (id, title) => ipcRenderer.invoke('sessions:rename', id, title),
  removeSession: (id) => ipcRenderer.invoke('sessions:remove', id),
  summarizeSession: (id) => ipcRenderer.invoke('sessions:summarize', id),
  exportSession: (id) => ipcRenderer.invoke('sessions:export', id),
  profile: (action, arg) => ipcRenderer.invoke('profiles:do', action, arg),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  disableUpdates: () => ipcRenderer.invoke('update:disable'),
  applyUpdate: () => ipcRenderer.invoke('update:apply'),
  testDeepseek: () => ipcRenderer.invoke('test:deepseek'),
  testAsr: () => ipcRenderer.invoke('test:asr'),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  extractFiles: (list, opts) => ipcRenderer.invoke('files:extract', list, opts),
  permStatus: () => ipcRenderer.invoke('perm:status'),
  askMic: () => ipcRenderer.invoke('perm:askMic'),
  openPrivacy: (which) => ipcRenderer.invoke('perm:open', which),
  hide: () => ipcRenderer.invoke('win:hide'),
  setClickThrough: (on) => ipcRenderer.invoke('win:clickThrough', on),
  getState: () => ipcRenderer.invoke('app:state'),
  quit: () => ipcRenderer.invoke('app:quit'),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
  onAiEvent: (cb) => subscribe('ai:event', cb),
  onAsrEvent: (cb) => subscribe('asr:event', cb),
  onUpdate: (cb) => subscribe('update:state', cb),
  onShortcut: (cb) => subscribe('shortcut', cb),
  onState: (cb) => subscribe('app:state', cb),
  onTestAudio: (cb) => subscribe('test:audio', cb),
  onServiceState: (cb) => subscribe('services:state', cb),
  onThemeSample: (cb) => subscribe('theme:sample', cb),
});
