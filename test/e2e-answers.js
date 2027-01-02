'use strict';
// 端到端测试：回答的暂存 / 切换、转写重试、设置实时生效、会话记录归属、实时转写收尾。
// 在隐藏的 Electron 窗口里加载真实的 index.html 和 app.js，只替换 window.qc（主进程接口）和音频采集，
// 不联网、不碰麦克风，也不动真实的设置。
// 用法：node test/e2e-answers.js        有用例失败时退出码为 1
//
// 同一个文件有三种身份：Node 里启动 Electron；Electron 主进程里开窗口跑用例；窗口的 preload 里放替身。
const path = require('path');

if (process.type === 'renderer') setupPage();
else if (process.versions.electron) runCases();
else launch();

function launch() {
  const { spawn } = require('child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const electronArgs = process.env.QC_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];
  const child = spawn(require('electron'), [...electronArgs, __filename], { env, stdio: 'inherit' });
  child.on('error', (err) => {
    console.error('启动 Electron 失败', err);
    process.exit(1);
  });
  child.on('exit', (code) => process.exit(code === null ? 1 : code));
}

// ---------------------------------------------------------------------------
// 页面里的替身：T 是给用例用的遥控器
// ---------------------------------------------------------------------------

function setupPage() {
  const shortcuts = { ask: 'CommandOrControl+Shift+Enter' };
  const settings = {
    deepseekKey: 'test-key', asrProvider: 'deepseek', asrKey: '', captureSystem: true, captureMic: true, micDeviceId: 'default',
    vadSensitivity: 0.5, pauseMs: 700, autoAnswer: true, context: '', opacity: 0.94, fontSize: 15, theme: 'dark', contentProtection: true, saveSessions: true, rtUrl: 'wss://x', rtKey: 'k', asrBaseUrl: '', asrKey: '',
    asrMode: 'balanced', asrStreamUrl: '', asrFallback: '', asrScene: 'default', autoTrigger: 'balanced', asrAdapter: 'qwen', asrEngineUrl: 'ws://127.0.0.1:10095', contextBudgetTokens: 48000, contextMaxChars: 30000, transcriptMaxChars: 6000,
    prompterText: '', prompterSpeed: 30, prompterFontSize: 28, onboarded: true, platform: 'darwin', shortcuts, defaultShortcuts: shortcuts,
  };
  const T = { trackStops: 0, capStops: 0, asks: [], cancels: [], transcribes: [], transcribeStreams: [], caps: {}, sendAi: null, sendAsr: null, saves: [], streams: [], streamOpts: [], pushed: [], stopped: [], localStreams: [], localStreamOpts: [], localPushed: [], localStopped: [], localConfigs: [] };
  window.T = T;
  const $ = (id) => document.getElementById(id);

  window.qc = {
    getSettings: async () => {
      if (location.search.includes('firstFrame')) { await new Promise(r => setTimeout(r, 500)); settings.theme = 'light'; }
      return { ...settings };
    },
    setSettings: async (patch) => ({ ...Object.assign(settings, patch) }),
    exportSettings: async (opts) => {
      T.exportOpts = opts;
      return { ok: true, name: 'QuietCue-settings.json' };
    },
    importSettings: async () => {
      T.importCalls = (T.importCalls || 0) + 1;
      Object.assign(settings, T.importedPatch || {});
      return { ok: true, settings: { ...settings } };
    },
    getState: async () => ({ clickThrough: false, shortcutErrors: {} }),
    transcribe: (_wav, provider) => new Promise((resolve) => T.transcribes.push({ provider, ok: (text) => resolve({ ok: true, text }), fail: (error) => resolve({ ok: false, error }) })),
    transcribeStream: (_wav, provider, onDelta, opts) => {
      let resolve;
      const p = new Promise((r) => {
        resolve = r;
      });
      const entry = {
        provider,
        opts,
        ok: (text) => resolve({ ok: true, text }),
        fail: (error) => resolve({ ok: false, error }),
        delta: (delta, full = delta) => onDelta(delta, full),
        cancel: () => {
          entry.cancelled = true;
          resolve({ ok: false, error: '已取消' });
        },
      };
      T.transcribeStreams.push(entry);
      p.cancel = entry.cancel;
      return p;
    },
    ask: async (payload) => {
      // 和主进程一样：发起新请求时中断其他进行中的，keepId 除外；已经结束的收到 cancelled 会被页面忽略
      const others = T.asks.filter((x) => x.id !== payload.keepId);
      setTimeout(() => others.forEach((x) => T.sendAi({ id: x.id, type: 'cancelled' })), 5);
      T.asks.push(payload);
    },
    cancelAsk: async (id) => {
      T.cancels.push(id);
      setTimeout(() => T.sendAi({ id, type: 'cancelled' }), 5);
    },
    permStatus: async () => ({ mic: 'granted', screen: 'granted' }),
    askMic: async () => true,
    serviceStatus: async () => ({ source: '内嵌', port: 8041, running: true, healthy: true, restarts: 0, reason: '桥接可用；后端待验证', logs: ['实例启动'] }),
    restartService: async () => ({ source: '内嵌', port: 8041, running: true, healthy: true, restarts: 0, reason: '已重启', logs: [] }),
    diagnose: async () => [{ name: 'ASR 后端', status: 'unknown', detail: '后端待验证' }],
    useCloudServices: async () => ({ ...settings }),
    discoverServices: async () => ({ settings: { ...settings }, found: { asr: false, llm: false, bridge: false }, applied: [] }),
    testDeepseek: async () => ({ ok: true, message: '正常' }),
    testAsr: async () => ({ ok: true, message: '正常' }),
    onAiEvent: (cb) => (T.sendAi = cb),
    asrStreamStart: async (who, opts) => (T.streamOpts.push(opts), { ok: true, id: T.streams.push(who) }),
    asrStreamPush: (id, samples, voiced) => T.pushed.push({ id, tag: samples[0], voiced }),
    asrStreamStop: async (id) => void T.stopped.push(id),
    localStreamStart: async (who, opts) => (T.localStreamOpts.push(opts), { ok: true, id: T.localStreams.push(who) }),
    localStreamConfig: (id, opts) => T.localConfigs.push({ id, opts }),
    localStreamPush: (id, samples, voiced) => T.localPushed.push({ id, tag: samples[0], voiced }),
    localStreamStop: async (id) => void T.localStopped.push(id),
    getAsrMetrics: async () => ({ requests: 0, ok: 0, errors: 0, cancelled: 0, partialEvents: 0, finalEvents: 0, fallbacks: 0, wsConnects: 0, wsErrors: 0, p95Ms: 0 }),
    saveSession: async (record) => void T.saves.push(record),
    saveSessionSync: () => {},
    listSessions: async () => [],
    profile: async () => ({ ...settings }),
    checkUpdate: async () => null,
    onAsrEvent: (cb) => (T.sendAsr = cb),
    onUpdate: () => {},
    onShortcut: () => {},
    onState: () => {},
    onTestAudio: () => {},
    onThemeSample: (cb) => (T.sendTheme = cb),
  };

  document.addEventListener('DOMContentLoaded', () => {
    T.firstTheme = document.documentElement.dataset.theme;
    T.firstBackground = getComputedStyle(document.body).backgroundColor;
    window.QCAudio = {
      openMic: async () => ({ stream: {}, fellBack: false }),
      openSystemAudio: async () => ({}),
      listMics: async () => [],
      stopTracks: () => { T.trackStops++; },
      StreamCapture: class {
        constructor(opts) {
          this.opts = opts;
          this.peakLevel = 1;
          this.speaking = false;
          this.calls = [];
          T.caps[opts.who] = this;
        }
        async start() { this.started = true; }
        stop() { T.capStops++; this.started = false; }
        isSpeaking() {
          return this.speaking;
        }
        setSensitivity(v) {
          this.calls.push(['sensitivity', v]);
        }
        setMaxSilence(v) {
          this.calls.push(['pause', v]);
        }
        tail() {
          return this.samples || new Float32Array(16000);
        }
      },
    };
  });

  T.wait = (ms) => new Promise((r) => setTimeout(r, ms));
  T.until = async (ready, label) => {
    const deadline = Date.now() + 5000;
    while (!ready()) {
      if (Date.now() >= deadline) throw new Error(`等待状态超时：${label}`);
      await T.wait(10);
    }
  };
  T.settings = () => ({ ...settings });
  T.listen = async () => {
    $('btnListen').click();
    await T.wait(50);
  };
  // 断出一句话，返回这次转写请求，由用例决定什么时候成功 / 失败
  T.segment = (who) => {
    T.caps[who].opts.onSegment(who, { samples: new Float32Array(1600), sampleRate: 16000, durationMs: 1000, lagMs: 500 });
    return T.transcribes[T.transcribes.length - 1];
  };
  T.say = async (who, text) => {
    T.segment(who).ok(text);
    await T.wait(10);
  };
  // 麦克风连续出声 ms 毫秒
  T.speak = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      T.caps.me.opts.onLevel('me', 0.1, 0.01, true);
      await T.wait(60);
    }
  };
  T.lastAsk = () => T.asks[T.asks.length - 1];
  T.delta = (ask, text) => T.sendAi({ id: ask.id, type: 'delta', text });
  T.done = (ask) => T.sendAi({ id: ask.id, type: 'done' });
  T.type = (text) => {
    $('askInput').value = text;
    $('askInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  };
  T.esc = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  T.setSlider = (name, value) => {
    const el = $('settingsForm').elements[name];
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // 界面上看得到的东西
  T.body = async () => {
    await T.wait(60); // 流式内容攒到下一帧才画
    return $('answerBody').textContent;
  };
  T.tip = () => ($('btnNewAnswer').hidden ? '' : $('btnNewAnswer').textContent);
  T.status = () => ($('statusbar').hidden ? '' : $('statusbar').textContent);
  T.checks = [];
  T.check = (name, ok, detail) => T.checks.push({ name, ok: Boolean(ok), detail });

  // 第一条自动回答已生成完；用户正在念，对方又问了一句，新回答留在后台。返回后台那次请求
  T.holdSecond = async () => {
    await T.listen();
    await T.say('them', '你们的报价是多少？');
    await T.wait(1200);
    const first = T.lastAsk();
    T.delta(first, '**第一条回答**');
    T.done(first);
    await T.speak(900);
    await T.say('them', '那你们多久能上线？');
    await T.speak(1200);
    return T.lastAsk();
  };
}

// ---------------------------------------------------------------------------
// 用例：函数体在页面里执行
// ---------------------------------------------------------------------------

const CASES = {
  '关闭自动回答仍检查云端 ASR 的认证': async () => {
    const $ = id => document.getElementById(id);
    const set = async patch => {
      for (const [name, value] of Object.entries(patch)) {
        const el = $('settingsForm').elements[name];
        el.value = value; el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await T.wait(600);
    };
    $('autoAnswer').checked = false;
    $('autoAnswer').dispatchEvent(new Event('change'));
    await set({ deepseekKey: '', deepseekBaseUrl: 'https://api.deepseek.com' });
    $('btnListen').click(); await T.wait(50);
    T.check('DeepSeek ASR 仍要求共用 Key', !T.settings().autoAnswer && !T.caps.me && T.status().includes('DeepSeek API Key'), T.status());
    await set({ asrProvider: 'openai', asrBaseUrl: 'https://asr.example/v1', asrKey: '' });
    $('btnListen').click(); await T.wait(50);
    T.check('远程 OpenAI ASR 仍要求转写 Key', !T.caps.me && T.status().includes('转写服务 API Key') && !T.status().includes('DeepSeek'), T.status());
    await set({ asrProvider: 'realtime', rtUrl: '', rtKey: '' });
    $('btnListen').click(); await T.wait(50);
    T.check('实时 ASR 仍要求接口地址和 Key', !T.caps.me && T.status().includes('实时转写接口地址') && T.status().includes('实时转写 API Key'), T.status());
  },
  '场景智能：设置入口、监听参数、导入和实时手动优先': async () => {
    const set = async (name, value) => {
      const el = document.getElementById('settingsForm').elements[name];
      el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); await T.wait(600);
    };
    await set('asrProvider', 'openai'); await set('asrBaseUrl', 'http://127.0.0.1:8000/v1');
    await set('asrStreamUrl', 'ws://127.0.0.1:8041/v1/asr/stream');
    await set('asrAdapter', 'funasr'); await set('asrScene', 'interview');
    await set('contextBudgetTokens', '6000'); await set('contextMaxChars', '50000'); await T.listen();
    const opts = T.localStreamOpts[0];
    T.check('手动面试预设进入采集和流式参数', T.caps.them.opts.sensitivity === 0.6 && T.caps.them.opts.maxSilenceMs === 600 && opts.mode === 'low' && opts.pauseMs === 600, opts);
    await set('asrScene', 'noisy');
    const configured = T.localConfigs.at(-1)?.opts;
    T.check('监听中切换场景更新 VAD、停顿与 partial 策略', T.caps.them.calls.some(c => c[0] === 'sensitivity' && c[1] === 0.25) && configured.pauseMs === 1100 && configured.partialMs === 1200, configured);
    T.check('背景上限提示跟随新配置', document.getElementById('contextCount').textContent.includes('50,000'), document.getElementById('contextCount').textContent);
    T.check('新设置通过设置入口保存', T.settings().asrAdapter === 'funasr' && T.settings().contextBudgetTokens === 6000);
    T.importedPatch = { asrScene: 'meeting', autoTrigger: 'conservative', contextBudgetTokens: 9000 };
    document.getElementById('btnImportSettings').click(); await T.wait(100);
    T.check('导入恢复场景、策略和预算', document.getElementById('settingsForm').elements.asrScene.value === 'meeting' && T.settings().contextBudgetTokens === 9000, T.settings());
    document.getElementById('btnListen').click(); await T.wait(30);
  },
  '场景智能：自动回答过滤与当前问题和裁剪提示': async () => {
    await T.listen();
    for (const text of ['大家有什么问题？', '难道这不是显而易见的吗？', 'Alice, can you explain?', '我先介绍一下为什么这样设计？']) await T.say('them', text);
    await T.say('me', '你有什么问题？'); await T.wait(1300);
    T.check('闲聊、主持、反问、他人受问与自己提问不自动回答', T.asks.length === 0, T.asks);
    await T.say('them', 'Can you explain 这个 API？'); await T.until(() => T.asks.length === 1, '明确问题自动触发');
    const ask = T.lastAsk();
    T.check('自动当前问题明确进入请求', ask.extra === 'Can you explain 这个 API？', ask);
    T.sendAi({ id: ask.id, type: 'budget', metrics: { truncated: true } });
    T.check('上下文裁剪提示可见', T.status().includes('当前问题完整保留'), T.status());
    T.delta(ask, '**回答**'); T.done(ask);
    await T.say('them', 'Can you explain 这个 API？'); await T.wait(1300);
    T.check('相同问题的重复 final 不重复回答', T.asks.length === 1, T.asks);
    T.type('手动新问题'); await T.until(() => T.asks.length === 2, '手动提问');
    T.check('历史回答与手动当前问题进入请求', T.lastAsk().extra === '手动新问题' && T.lastAsk().history.some(h => h.text === '**回答**'), T.lastAsk());
  },
  '场景智能：自动推断有界切换且失败 partial 不自动回答': async () => {
    const form = document.getElementById('settingsForm');
    form.elements.asrScene.value = 'auto'; form.elements.asrScene.dispatchEvent(new Event('change', { bubbles: true })); await T.wait(600);
    await T.listen();
    for (let i = 0; i < 3; i++) await T.say('me', '今天我来分享我的演讲');
    T.check('三个一致线索才切换演讲场景', document.getElementById('sceneHint').textContent.includes('单人演讲') && T.caps.me.calls.some(c => c[0] === 'pause' && c[1] === 1200), T.caps.me.calls);
    document.getElementById('btnListen').click(); await T.wait(30);
    for (const [name, value] of [['asrProvider', 'openai'], ['asrBaseUrl', 'http://127.0.0.1:8000/v1'], ['asrStreamUrl', 'ws://127.0.0.1:8041/v1/asr/stream']]) {
      form.elements[name].value = value; form.elements[name].dispatchEvent(new Event('change', { bubbles: true }));
    }
    await T.wait(600); await T.listen();
    const id = T.localStreams.indexOf('them') + 1;
    T.sendAsr({ id, who: 'them', type: 'text', text: '你能解释设计吗？', final: false, beginMs: 0, endMs: 500 });
    T.sendAsr({ id, who: 'them', type: 'error', message: '引擎断开' }); T.sendAsr({ id, who: 'them', type: 'closed' }); await T.wait(1300);
    T.check('断连的临时识别保留供手动参考，不能自动回答', T.asks.length === 0 && document.getElementById('transcriptBody').textContent.includes('你能解释设计吗？'), T.asks);
  },
  '总结复制与失败/切换状态': async () => {
    const records = {
      甲: { id: '甲', title: '甲', startedAt: 1, lines: [{ who: 'them', text: '需求', ts: 1 }], answers: [], summary: { text: '## 风险\n- 待核对', lineCount: 1 } },
      乙: { id: '乙', title: '乙', startedAt: 1, lines: [{ who: 'them', text: '需求', ts: 1 }], answers: [] },
    };
    window.qc.listSessions = async () => Object.values(records).map(r => ({ ...r, lineCount: 1, answerCount: 0 }));
    window.qc.getSession = async id => records[id];
    window.qc.summarizeSession = async () => { throw new Error('测试失败'); };
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { copied = text; } }, configurable: true });
    document.querySelector('.tab[data-tab=history]').click(); await T.wait(50);
    document.querySelector('[data-session="甲"]').click(); await T.wait(50); document.getElementById('btnCopySummary').click(); await T.wait(30);
    T.check('复制原始总结 Markdown', copied === '## 风险\n- 待核对', copied);
    document.getElementById('btnSummarize').click(); await T.wait(100);
    T.check('失败解除忙碌状态并保留总结', !document.getElementById('btnCopySummary').disabled && T.status().includes('总结失败'));
    document.getElementById('btnHistoryBack').click(); await T.wait(50); document.querySelector('[data-session="乙"]').click(); await T.wait(50);
    T.check('切到无总结记录禁止复制旧总结', document.getElementById('btnCopySummary').disabled);
  },
  '浅色首帧': async () => { T.check('异步设置加载前第一帧已是浅色', T.firstTheme === 'light' && T.firstBackground === 'rgb(245, 246, 248)', { theme: T.firstTheme, bg: T.firstBackground }); },
  '回答改写与迟到取消': async () => {
    T.type('这条旧问题'); await T.until(() => T.asks.length === 1, '原提问发起');
    const original = T.lastAsk(); T.delta(original, '**原回答**'); T.done(original);
    await T.until(() => !document.getElementById('btnShortAnswer').disabled && document.getElementById('answerBody').textContent.includes('原回答'), '原回答完成且改写按钮可用');
    document.getElementById('btnShortAnswer').click(); document.getElementById('btnShortAnswer').click();
    await T.until(() => T.asks.length >= 2, '改写请求发起');
    const revised = T.lastAsk();
    T.check('连续点击只创建一条改写，使用旧问题', T.asks.length === 2 && revised.action === 'shorter' && revised.extra === '这条旧问题', T.asks);
    T.delta(revised, '**简答**'); T.esc(); T.delta(revised, '不应出现的迟到文本'); T.done(revised);
    await T.until(() => document.getElementById('answerBody').textContent.includes('已中断'), '取消状态显示');
    T.check('取消后迟到输出不会复活', !(await T.body()).includes('迟到文本') && (await T.body()).includes('已中断'), await T.body());
    document.getElementById('btnPrev').click(); document.getElementById('btnEvidenceAnswer').click();
    await T.until(() => T.asks.length >= 3, '旧回答展开依据发起');
    T.check('旧回答可展开依据，原回答保留', T.lastAsk().action === 'evidence' && T.lastAsk().previousAnswer === '**原回答**' && T.lastAsk().extra === '这条旧问题', T.asks);
  },
  '回答终态在动画帧暂停时立即可操作': async () => {
    T.type('动画帧暂停的问题'); await T.until(() => T.asks.length === 1, '原提问发起');
    const requestFrame = window.requestAnimationFrame, frames = [];
    window.requestAnimationFrame = cb => frames.push(cb);
    try {
      const original = T.lastAsk(); T.delta(original, '**原回答**'); T.done(original);
      T.check('完成立即显示全文并启用改写，不等待动画帧', !document.getElementById('btnShortAnswer').disabled && document.getElementById('answerBody').textContent.includes('原回答'));
      document.getElementById('btnShortAnswer').click(); document.getElementById('btnShortAnswer').click();
      T.check('动画帧暂停时连续点击仍只创建一条改写', T.asks.length === 2 && T.lastAsk().action === 'shorter', T.asks);
      const revised = T.lastAsk(); T.delta(revised, '**简答**'); T.esc(); T.delta(revised, '迟到文本'); T.done(revised);
      frames.forEach(cb => cb(performance.now()));
      T.check('迟到事件和旧动画帧不复活取消请求', document.getElementById('answerBody').textContent.includes('已中断') && !document.getElementById('answerBody').textContent.includes('迟到文本'));
      document.getElementById('btnRetryAnswer').click();
      T.sendAi({ id: T.lastAsk().id, type: 'error', message: '测试失败' });
      T.check('错误终态立即显示并允许重答', document.getElementById('answerBody').textContent.includes('测试失败') && !document.getElementById('btnRetryAnswer').disabled);
    } finally { window.requestAnimationFrame = requestFrame; }
  },
  '两步引导与本机试音释放': async () => {
    document.getElementById('btnReplayGuide').click(); await T.wait(30);
    T.check('只有两个引导步骤', document.querySelectorAll('.ob-step').length === 2 && document.getElementById('obProgress').textContent === '1 / 2');
    document.getElementById('btnObNext').click(); document.getElementById('btnObSound').click(); await T.wait(30);
    T.check('试音不发转写或回答请求', T.transcribes.length === 0 && T.asks.length === 0);
    document.getElementById('btnObPrev').click();
    T.check('离开试音立即释放两个采集', T.capStops === 2, T.capStops);
    document.getElementById('btnObNext').click(); document.getElementById('obAgree').checked = true;
    document.getElementById('obAgree').dispatchEvent(new Event('change')); document.getElementById('btnObNext').click(); await T.wait(30);
    T.check('须知合并后完成引导', document.getElementById('onboard').hidden && T.settings().onboarded);
  },
  '极简静默暂停与诊断': async () => {
    await T.listen(); document.getElementById('btnHud').click(); await T.wait(30);
    T.type('HUD 当前问题'); await T.wait(30); const a = T.lastAsk(); T.delta(a, '**第一行**\n- 第二行\n- 第三行'); T.done(a); await T.wait(60);
    T.check('HUD 显示问题和三行限制，可恢复', document.body.classList.contains('hud-minimal') && document.getElementById('hudQuestion').textContent === 'HUD 当前问题' && getComputedStyle(document.getElementById('answerBody')).webkitLineClamp === '3');
    document.getElementById('btnHud').click(); await T.wait(30); T.check('完整视图恢复', !document.body.classList.contains('hud-minimal'));
    document.getElementById('btnMute').click(); await T.say('them', '多久上线？'); await T.wait(1400);
    T.check('静默保留采集，停止自动回答', T.asks.length === 1 && T.capStops === 0, T.asks);
    document.getElementById('btnPause').click(); await T.wait(30);
    T.check('暂停释放采集且可恢复', T.capStops === 2 && document.getElementById('btnPause').textContent === '继续', T.capStops);
    document.getElementById('btnPause').click(); await T.wait(30); T.check('继续恢复原监听', document.getElementById('statusText').textContent === '监听中');
    document.querySelector('.tab[data-tab=settings]').click(); document.getElementById('btnDiagnose').click(); await T.wait(30);
    T.check('诊断区与服务日志可见，不把后端未验证写正常', document.getElementById('diagnosticResult').textContent.includes('待验证') && document.getElementById('serviceLogs').textContent.includes('实例启动'));
  },
  '暂存后安静 4 秒自动切换': async () => {
    const second = await T.holdSecond();
    T.delta(second, '**第二条回答**');
    T.check('用户在说话时留在原来那条，并提示有新回答', (await T.body()).includes('第一条') && T.tip().includes('多久能上线'), T.tip());
    await T.wait(2800);
    T.check('不满 4 秒不切', (await T.body()).includes('第一条'));
    await T.wait(1600);
    T.check('满 4 秒后切到新的，提示消失', (await T.body()).includes('第二条') && !T.tip(), await T.body());
  },

  '1. 手动回答生成中，对方又提问': async () => {
    await T.listen();
    await T.say('them', '你们的报价是多少？');
    document.getElementById('btnAsk').click();
    await T.wait(100);
    const manual = T.lastAsk();
    T.delta(manual, '**手动回答');
    await T.say('them', '那你们多久能上线？');
    await T.wait(1300);
    const auto = T.lastAsk();
    T.check('新提问照常生成，并保留手动那条', auto !== manual && auto.keepId === manual.id && !T.cancels.includes(manual.id), { asks: T.asks.length });
    T.delta(auto, '**自动回答**');
    await T.wait(4500);
    T.check('手动回答没生成完不会被切走', (await T.body()).includes('手动回答') && T.tip().includes('多久能上线'), await T.body());
    T.done(manual);
    await T.wait(4500);
    T.check('手动回答完成后切到新的', (await T.body()).includes('自动回答') && !T.tip(), await T.body());
  },

  '1. 输入框的回答生成中，对方又提问': async () => {
    await T.listen();
    await T.say('them', '你们的报价是多少？');
    T.type('帮我想个开场白'); // 对方那句还没来得及自动回答
    await T.wait(1400);
    const [typed, auto] = T.asks;
    T.check('提问前一刻对方的问题没丢', T.asks.length === 2 && auto.keepId === typed.id, { asks: T.asks.length });
    T.delta(typed, '**开场白**');
    // 隐藏窗口的动画帧可能晚于固定等待；断言和详情使用同一份可见正文。
    let body;
    await T.until(() => {
      body = document.getElementById('answerBody').textContent;
      return body.includes('开场白');
    }, '输入框回答正文渲染');
    T.check('显示的仍是输入框那条', body.includes('开场白'), body);
    await T.say('them', '那你们多久能上线？');
    await T.wait(1300);
    T.check('生成期间的新提问也没丢，且不打断输入框那条', T.asks.length === 3 && T.lastAsk().keepId === typed.id && !T.cancels.includes(typed.id), {
      asks: T.asks.length,
      cancels: T.cancels.length,
    });
  },

  '1. 手动等转写超过 3 秒，晚到的那句': async () => {
    await T.listen();
    await T.say('them', '我们先看看背景');
    const slow = T.segment('them');
    document.getElementById('btnAsk').click();
    await T.wait(3300);
    const manual = T.lastAsk();
    T.delta(manual, '**手动回答');
    slow.ok('那你们多久能上线？');
    await T.wait(1300);
    const auto = T.lastAsk();
    T.check('晚到的提问单独生成回答', auto !== manual && auto.keepId === manual.id && auto.transcript.some((l) => l.text.includes('多久能上线')), { asks: T.asks.length });
  },

  '1. 手动等转写时，自动回答不抢在前面': async () => {
    await T.listen();
    // 手动那条每 100ms 看一次转写回来没有，自动回答的定时器可能正好落在这个空档，多试几个时间点
    const got = [];
    for (const delay of [1420, 1445, 1470, 1490]) {
      const before = T.asks.length;
      const question = T.segment('them');
      const rest = T.segment('them');
      document.getElementById('btnAsk').click();
      question.ok('你们的报价是多少？');
      await T.wait(delay);
      rest.ok('我们预算不高');
      await T.wait(1300);
      got.push({ delay, asks: T.asks.length - before, tip: T.tip() });
      T.delta(T.lastAsk(), '**手动回答**');
      T.done(T.lastAsk());
      document.getElementById('btnClear').click();
    }
    T.check('只发手动那一次请求，没有点开是"已取消"的提示', got.every((g) => g.asks === 1 && !g.tip), got);
  },

  '手动回答刚写完，对方的提问才触发自动回答': async () => {
    await T.listen();
    await T.say('them', '你们的报价是多少？');
    document.getElementById('btnAsk').click();
    await T.wait(100);
    const manual = T.lastAsk();
    T.delta(manual, '**手动回答**');
    await T.say('them', '那你们多久能上线？');
    await T.wait(700);
    T.done(manual);
    await T.wait(700);
    T.check('先留在手动那条，不换成"正在生成"', T.asks.length === 2 && (await T.body()).includes('手动回答') && T.tip(), await T.body());
    T.delta(T.lastAsk(), '**自动回答**');
    await T.wait(4000);
    T.check('4 秒后切到新的', (await T.body()).includes('自动回答') && !T.tip(), await T.body());
  },

  '1. 手动回答还没出字就被 Esc 取消': async () => {
    await T.listen();
    await T.say('them', '你们的报价是多少？');
    document.getElementById('btnAsk').click();
    await T.wait(100);
    await T.say('them', '那你们多久能上线？');
    await T.wait(1300);
    T.delta(T.lastAsk(), '**自动回答**');
    T.done(T.lastAsk());
    T.check('取消前不切', (await T.body()).includes('正在生成'), await T.body());
    T.esc();
    T.check('取消后切到已经写好的那条', (await T.body()).includes('自动回答') && !T.tip(), await T.body());
  },

  '2. 后台回答没有正文时不切': async () => {
    const second = await T.holdSecond();
    T.sendAi({ id: second.id, type: 'thinking' });
    await T.wait(4500);
    T.check('安静满 4 秒，但还在思考：不切', (await T.body()).includes('第一条') && T.tip(), await T.body());
    T.delta(second, '**第二条回答**');
    T.check('收到正文后切过去', (await T.body()).includes('第二条') && !T.tip(), await T.body());
  },

  '2. 后台回答报错时不切': async () => {
    const second = await T.holdSecond();
    T.sendAi({ id: second.id, type: 'error', message: '网络断开' });
    await T.wait(4500);
    T.check('留在原来那条，提示出错', (await T.body()).includes('第一条') && T.tip().includes('出错'), [await T.body(), T.tip()]);
  },

  '4. Esc 取消后台回答': async () => {
    const second = await T.holdSecond();
    T.delta(second, '**第二条说到一半');
    await T.wait(50);
    T.esc();
    await T.wait(100);
    T.check('取消了后台那条，提示收起', T.cancels.includes(second.id) && !T.tip(), T.tip());
    await T.wait(4500);
    T.check('之后不会再切过去', (await T.body()).includes('第一条'), await T.body());
  },

  '5. 快满 4 秒时用户又开口': async () => {
    const second = await T.holdSecond();
    T.delta(second, '**第二条回答**');
    await T.wait(3650);
    await T.speak(1200);
    T.check('重新开口就不切', (await T.body()).includes('第一条'), await T.body());
  },

  '6. 转写恢复后收起错误提示': async () => {
    await T.listen();
    const [a, b] = [T.segment('them'), T.segment('them')];
    a.fail('转写失败：网络断开了');
    await T.wait(30);
    T.check('失败时显示原因', T.status() === '转写失败：网络断开了', T.status());
    b.ok('我们先看看背景');
    await T.wait(30);
    T.check('后面转写成功就收起', T.status() === '', T.status());

    T.segment('them').fail('转写失败：网络断开了');
    await T.wait(30);
    T.caps.me.opts.onEnded('me');
    await T.say('them', '接着说背景');
    T.check('别的提示不受影响', T.status() === '麦克风采集中断了', T.status());
  },

  '7. 重试失败行时的自动回答': async () => {
    await T.listen();
    await T.say('them', '你们的报价是多少？');
    await T.wait(1200);
    T.delta(T.lastAsk(), '**第一条回答**');
    T.done(T.lastAsk());
    const retry = async (text) => {
      document.querySelector('[data-retry]').click();
      T.transcribes[T.transcribes.length - 1].ok(text);
      await T.wait(1300);
    };
    T.segment('them').fail('转写失败：网络断开了');
    await T.wait(30);
    await retry('你们之前做过什么？');
    T.check('监听中、刚说的那句：重试后自动回答', T.asks.length === 2, { asks: T.asks.length });
    T.delta(T.lastAsk(), '**第二条回答**');
    T.done(T.lastAsk());

    T.segment('them').fail('转写失败：网络断开了');
    await T.wait(30);
    const now = Date.now;
    Date.now = () => now() + 120000; // 两分钟后才重试
    await retry('团队有多少人？');
    Date.now = now;
    T.check('隔了很久再重试：不自动回答', T.asks.length === 2, { asks: T.asks.length });

    T.segment('them').fail('转写失败：网络断开了');
    await T.wait(30);
    document.getElementById('btnListen').click();
    await retry('售后怎么安排？');
    T.check('停止监听后重试：只补转写，不换掉当前回答', T.asks.length === 2 && (await T.body()).includes('第二条'), { asks: T.asks.length });
  },

  '8. 改完设置马上点测试': async () => {
    await T.listen();
    T.setSlider('pauseMs', 1200);
    T.setSlider('vadSensitivity', 0.8);
    document.getElementById('btnTestDeepseek').click();
    await T.wait(600);
    const calls = JSON.stringify(T.caps.them.calls);
    T.check('当前监听立即用上新的停顿和灵敏度', calls.includes('["pause",1200]') && calls.includes('["sensitivity",0.8]'), calls);
  },

  '8. 切换皮肤': async () => {
    const sel = document.getElementById('settingsForm').elements.theme;
    T.check('默认是深色皮肤', document.documentElement.dataset.theme === 'dark' && sel.value === 'dark');
    sel.value = 'light';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    let bg = '';
    for (let i = 0; i < 30; i += 1) {
      await T.wait(100);
      bg = getComputedStyle(document.body).backgroundColor;
      if (document.documentElement.dataset.theme === 'light' && T.settings().theme === 'light' && bg === 'rgb(245, 246, 248)') break;
    }
    T.check('切到浅色皮肤后实时生效并保存', document.documentElement.dataset.theme === 'light' && T.settings().theme === 'light' && bg === 'rgb(245, 246, 248)', {
      theme: document.documentElement.dataset.theme,
      saved: T.settings().theme,
      bg,
    });
    sel.value = 'dark';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 20; i += 1) {
      await T.wait(100);
      if (document.documentElement.dataset.theme === 'dark' && T.settings().theme === 'dark') break;
    }
    T.check('切回深色皮肤后恢复', document.documentElement.dataset.theme === 'dark' && T.settings().theme === 'dark');
  },

  '8. 跟随屏幕皮肤': async () => {
    const sel = document.getElementById('settingsForm').elements.theme;
    sel.value = 'auto';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await T.wait(600);
    T.check('切到跟随屏幕会保存', T.settings().theme === 'auto' && typeof T.sendTheme === 'function');
    const hint = document.getElementById('themeHint');
    T.check('跟随屏幕时显示当前状态提示', !hint.hidden && hint.textContent.includes('正在读取屏幕颜色'));
    T.sendTheme({ color: '#f0f0f0' });
    await T.wait(30);
    const root = document.documentElement;
    const lightBg = QCAdaptiveTheme.derivePalette('#f0f0f0').vars['--bg'];
    T.check('收到浅色屏幕主色后按浅色模式渲染', root.dataset.theme === 'light' && root.style.getPropertyValue('--bg') === lightBg, {
      theme: root.dataset.theme,
      bg: root.style.getPropertyValue('--bg'),
      expected: lightBg,
    });
    T.check('提示里显示采样到的主色', hint.textContent.includes('#f0f0f0'), hint.textContent);
    T.sendTheme({ error: 'screen-permission' });
    await T.wait(30);
    T.check('没有屏幕录制权限时给出提示并回退固定深色', root.style.getPropertyValue('--bg') === '' && hint.textContent.includes('权限'), hint.textContent);
    T.sendTheme({ color: '#101418' });
    await T.wait(30);
    T.check('收到暗色屏幕主色后切成暗色', root.dataset.theme === 'dark' && root.style.getPropertyValue('--bg') === QCAdaptiveTheme.derivePalette('#101418').vars['--bg']);
    sel.value = 'dark';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await T.wait(600);
    T.check('切回固定皮肤时清掉自适应变量', root.dataset.theme === 'dark' && root.style.getPropertyValue('--bg') === '', root.style.getPropertyValue('--bg'));
  },

  '导出 / 导入配置': async () => {
    document.querySelector('[data-tab="settings"]').click();
    const btnExport = document.getElementById('btnExportSettings');
    btnExport.click();
    await T.wait(50);
    T.check('默认导出不包含 API Key', T.exportOpts && T.exportOpts.includeSecrets === false, JSON.stringify(T.exportOpts));
    document.getElementById('exportSecrets').checked = true;
    btnExport.click();
    await T.wait(50);
    T.check('勾选后导出包含 API Key', T.exportOpts && T.exportOpts.includeSecrets === true);
    T.importedPatch = { theme: 'light', fontSize: 20, opacity: 0.8, context: '导入的资料' };
    document.getElementById('btnImportSettings').click();
    await T.wait(100);
    const fontSize = document.getElementById('settingsForm').elements.fontSize;
    T.check('导入后界面和表单同步更新', document.documentElement.dataset.theme === 'light' && fontSize.value === '20' && document.getElementById('contextInput').value === '导入的资料' && T.importCalls === 1, {
      theme: document.documentElement.dataset.theme,
      fontSize: fontSize.value,
      context: document.getElementById('contextInput').value,
      calls: T.importCalls,
    });
    T.check('显示导入结果', document.getElementById('settingsTransferResult').textContent.includes('已导入'));
  },

  '记录：清空时还没转写完的话、没生成完的回答': async () => {
    await T.listen();
    await T.say('them', '你们的报价是多少？');
    await T.wait(1200);
    const answer = T.lastAsk();
    T.delta(answer, '**报价');
    const late = T.segment('them');
    document.getElementById('btnClear').click();
    late.ok('最好这周给我');
    T.done(answer);
    await T.wait(50);
    const old = T.saves[T.saves.length - 1];
    T.check('都补进清空前那一场', old.lines.length === 2 && old.lines[1].text === '最好这周给我' && old.answers.length === 1, old);
    T.check('清空后界面上不再出现', !document.getElementById('transcriptBody').textContent.includes('这周'));
    await T.say('them', '下一个议题开始了');
    await T.wait(2300);
    const next = T.saves[T.saves.length - 1];
    T.check('之后的话另存一场', next.id !== old.id && next.lines.length === 1, next);
  },

  '记录：关掉保存期间说的话': async () => {
    const box = document.getElementById('settingsForm').elements.saveSessions;
    await T.listen();
    box.click();
    await T.wait(600);
    await T.say('them', '这段内容不要留下来');
    await T.wait(2300);
    T.check('关着的时候不保存', T.saves.length === 0, T.saves);
    box.click();
    await T.wait(600);
    await T.say('them', '这段内容可以留下来');
    await T.wait(2300);
    T.check('重新打开后只存之后的话', T.saves.length > 0 && !JSON.stringify(T.saves).includes('不要留'), T.saves);
  },

  '记录：关着保存时清空，再打开保存，回答和转写才回来': async () => {
    const box = document.getElementById('settingsForm').elements.saveSessions;
    box.click();
    await T.listen();
    await T.say('them', '关着时说的，不要留，可以吗？');
    await T.wait(1200);
    const answer = T.lastAsk();
    T.delta(answer, '**不要留的回答**');
    const late = T.segment('them');
    document.getElementById('btnClear').click();
    await T.wait(100);
    box.click();
    await T.wait(500);
    T.done(answer);
    late.ok('最后一句也不要留');
    await T.wait(300);
    T.check('清空掉的那场不会补存', !JSON.stringify(T.saves).includes('不要留'), T.saves);
  },

  '记录：删除的确认不带到另一条': async () => {
    const removed = [];
    const rec = (id) => ({ id, title: id, startedAt: 1, lines: [], answers: [] });
    window.qc.listSessions = async () => ['甲', '乙'].map((id) => ({ id, title: id, startedAt: 1, lineCount: 0, answerCount: 0 }));
    window.qc.getSession = async (id) => rec(id);
    window.qc.removeSession = async (id) => void removed.push(id);
    const open = async (id) => {
      document.querySelector('.tab[data-tab=history]').click();
      await T.wait(50);
      document.querySelector(`[data-session="${id}"]`).click();
      await T.wait(50);
    };
    const btn = document.getElementById('btnSessionRemove');
    await open('甲');
    btn.click();
    await open('乙');
    btn.click();
    await T.wait(50);
    T.check('在甲点了删除，到乙要重新确认', removed.length === 0 && btn.textContent.includes('确认'), removed);
    btn.click();
    await T.wait(50);
    T.check('确认后删的是乙', removed.join() === '乙', removed);
  },

  '跟随：离开提词页或隐藏窗口就停止采集': async () => {
    const $ = (id) => document.getElementById(id);
    let shortcut;
    const caps = [];
    window.QCAudio.StreamCapture = class extends window.QCAudio.StreamCapture {
      constructor(opts) {
        super(opts);
        caps.push(this);
      }
      stop() {
        this.stopped = true;
      }
      tail() {
        return new Float32Array(16000);
      }
    };
    shortcut = window.__qcShortcut;
    const start = async () => {
      document.querySelector('.tab[data-tab=prompter]').click();
      $('btnPrompterPlay').click();
      await T.wait(100);
      return caps[caps.length - 1];
    };
    document.querySelector('.tab[data-tab=prompter]').click();
    $('prompterEdit').value = '各位好，今天介绍一下新用户留存方案，先说现状。\n'.repeat(60);
    $('prompterEdit').dispatchEvent(new Event('input', { bubbles: true }));
    $('prompterFollow').click();
    await T.wait(50);
    const first = await start();
    T.check('跟随中在采集', first && !first.stopped, caps.length);
    document.querySelector('.tab[data-tab=assist]').click();
    const sent = T.transcribes.length;
    await T.wait(1800);
    T.check('切到助手页就停，不再上传，并有提示', first && first.stopped && T.transcribes.length === sent && T.status().includes('跟随'), [T.transcribes.length - sent, T.status()]);
    const second = await start();
    shortcut('windowHidden');
    T.check('隐藏窗口也停', second !== first && second.stopped, caps.length);
    shortcut('prompterPlayHidden');
    await T.wait(100);
    T.check('窗口隐藏时按快捷键不会开始采集，并留下提示', caps.length === 2 && T.status().includes('先显示窗口'), [caps.length, T.status()]);
    shortcut('prompterPlay');
    await T.wait(100);
    T.check('显示后再按就能开始，提示收起', caps.length === 3 && !caps[2].stopped && !T.status(), [caps.length, T.status()]);
    $('btnPrompterPlay').click();
    $('prompterFollow').click();
    shortcut('prompterPlayHidden');
    T.check('匀速滚动不上传声音，隐藏时照常能用', caps.length === 3 && $('btnPrompterPlay').textContent === '暂停', $('btnPrompterPlay').textContent);
  },

  '提前转写只用于对方': async () => {
    await T.listen();
    T.check('对方开着，自己的麦克风关着', T.caps.them.opts.earlyMs > 0 && !T.caps.me.opts.earlyMs, [T.caps.them.opts.earlyMs, T.caps.me.opts.earlyMs]);
  },

  '记录：说完马上重新打开保存': async () => {
    const box = document.getElementById('settingsForm').elements.saveSessions;
    await T.listen();
    box.click();
    await T.wait(600);
    await T.say('them', '这段内容不要留下来');
    await T.wait(1800); // 自动保存排在 2 秒，正好落在设置还没存完的时候
    box.click();
    await T.wait(800);
    T.check('关着时说的话不会趁机存进去', T.saves.length === 0, T.saves);
  },

  '监听中切换转写服务': async () => {
    const select = document.getElementById('settingsForm').elements.asrProvider;
    const choose = async (v) => {
      select.value = v;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await T.wait(600);
    };
    await T.listen();
    await choose('realtime');
    await T.say('them', '切换之后还能听到吗');
    T.check('声音仍交给开始监听时选的那家', T.transcribes.at(-1).provider === 'deepseek', T.transcribes.map((t) => t.provider));
    T.check('这次监听照旧转写，并提示要重新开始', document.getElementById('transcriptBody').textContent.includes('还能听到') && T.status().includes('重新开始监听'), T.status());
    document.getElementById('btnListen').click();
    await T.listen();
    T.check('重新开始后换成实时转写', T.streams.length === 2, T.streams);

    const [id] = T.streams.map((who, i) => (who === 'them' ? i + 1 : 0)).filter(Boolean);
    T.caps.them.opts.onAudio(new Float32Array(1600));
    T.sendAsr({ id, who: 'them', type: 'text', text: '最后半', final: false, beginMs: 0, endMs: 500 });
    document.getElementById('btnListen').click();
    await T.listen();
    T.sendAsr({ id, who: 'them', type: 'text', text: '最后半句话说完了', final: true, beginMs: 0, endMs: 900 });
    T.sendAsr({ id, who: 'them', type: 'closed' });
    await T.wait(30);
    T.check('停止后马上重新开始，上一次的最后一句也收得到', T.stopped.includes(id) && document.getElementById('transcriptBody').textContent.includes('最后半句话说完了') && !document.querySelector('.line.pending'));
  },

  '实时转写卡住后重连': async () => {
    const select = document.getElementById('settingsForm').elements.asrProvider;
    select.value = 'realtime';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await T.wait(500);
    await T.listen();
    const last = () => T.streams.lastIndexOf('them') + 1;
    // 送 100 毫秒声音，第一个采样当标记
    const chunk = async (tag) => {
      const a = new Float32Array(1600);
      a[0] = tag;
      T.caps.them.opts.onAudio(a);
      await T.wait(200);
    };
    const tags = (id) => T.pushed.filter((p) => p.id === id).map((p) => p.tag);
    const lines = () => [...document.querySelectorAll('.line.them .txt')].map((e) => e.textContent);
    const first = last();
    T.sendAsr({ id: first, who: 'them', type: 'started' });
    T.caps.them.speaking = true;
    await chunk(1);
    await chunk(2);
    T.sendAsr({ id: first, who: 'them', type: 'text', text: '第一句说完了', final: true, beginMs: 0, endMs: 300 });
    await chunk(3);
    T.sendAsr({ id: first, who: 'them', type: 'text', text: '第二句说', final: false, beginMs: 340, endMs: 0 });
    T.check('把有没有人在说话告诉主进程', T.pushed.every((p) => p.voiced === true), T.pushed);
    T.sendAsr({ id: first, who: 'them', type: 'error', message: '实时转写没有回应', stalled: true });
    T.sendAsr({ id: first, who: 'them', type: 'closed' });
    T.check('提示没有回应、正在重连，半句话先留着', /没有回应，正在重连/.test(T.status()) && lines().join() === '第一句说完了,第二句说', [T.status(), lines()]);
    await chunk(4);
    let second = first;
    for (let i = 0; i < 30 && second === first; i += 1) {
      await T.wait(100);
      second = last();
    }
    await T.wait(50);
    T.check('自动重连，只补传没转完的和断线期间的声音', second !== first && tags(second).join() === '3,4', tags(second));
    T.check('重连后先不判断卡死，免得放音乐时反复重连', T.streamOpts[second - 1].watch === false && T.streamOpts[first - 1].watch === true, T.streamOpts);
    T.sendAsr({ id: second, who: 'them', type: 'started' });
    T.check('一连上提示就收起，不用等人说话', !T.status(), T.status());
    T.sendAsr({ id: second, who: 'them', type: 'text', text: '第二句说完整了', final: true, beginMs: 0, endMs: 190 });
    T.check('补上的文字接在原来那半句里，不重复', lines().join() === '第一句说完了,第二句说完整了', lines());

    T.sendAsr({ id: second, who: 'them', type: 'text', text: '第三句', final: false, beginMs: 300, endMs: 0 });
    T.sendAsr({ id: second, who: 'them', type: 'closed' });
    document.getElementById('btnListen').click();
    await T.wait(1300);
    T.check('重连途中停止监听：不再重连，提示收起，半句话保留', last() === second && !T.status() && lines().at(-1) === '第三句' && !document.querySelector('.line.pending'), [T.streams, T.status(), lines()]);
  },

  '实时转写反复断线': async () => {
    const select = document.getElementById('settingsForm').elements.asrProvider;
    select.value = 'realtime';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await T.wait(500);
    await T.listen();
    const last = () => T.streams.lastIndexOf('them') + 1;
    const lines = () => [...document.querySelectorAll('.line.them .txt')].map((e) => e.textContent);
    T.caps.them.opts.onAudio(new Float32Array(1600));
    // 每条连接都只来得及出半句就断
    for (let i = 0; i <= 5; i++) {
      const id = last();
      T.sendAsr({ id, who: 'them', type: 'started' });
      T.sendAsr({ id, who: 'them', type: 'text', text: '说到一半', final: false, beginMs: 0, endMs: 0 });
      T.sendAsr({ id, who: 'them', type: 'closed' });
      if (i < 5) await T.wait(1000 * (i + 1) + 150);
    }
    const total = T.streams.length;
    await T.wait(1500);
    T.check('补传出来的半句不算恢复，重连 5 次后停下', T.streams.length === total && T.status().includes('已停止重试'), [T.streams, T.status()]);
    T.check('只留一行，内容还在', lines().join() === '说到一半' && !document.querySelector('.line.pending'), lines());
  },

  '重连后没听出内容': async () => {
    const select = document.getElementById('settingsForm').elements.asrProvider;
    select.value = 'realtime';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await T.wait(500);
    await T.listen();
    const last = () => T.streams.lastIndexOf('them') + 1;
    const first = last();
    T.caps.them.opts.onAudio(new Float32Array(1600));
    T.sendAsr({ id: first, who: 'them', type: 'text', text: '已经出来的半句', final: false, beginMs: 0, endMs: 0 });
    T.sendAsr({ id: first, who: 'them', type: 'closed' });
    await T.wait(1150);
    T.sendAsr({ id: last(), who: 'them', type: 'text', text: '', final: true, beginMs: 0, endMs: 100 });
    const el = document.querySelector('.line.them:not(.pending) .txt');
    T.check('断线前的半句不会消失', last() !== first && el && el.textContent === '已经出来的半句', document.getElementById('transcriptBody').textContent);
  },

  '跟随时实时转写没有回应': async () => {
    const $ = (id) => document.getElementById(id);
    const select = $('settingsForm').elements.asrProvider;
    select.value = 'realtime';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('.tab[data-tab=prompter]').click();
    $('prompterEdit').value = '各位好，今天介绍一下新用户留存方案。';
    $('prompterFollow').click();
    $('btnPrompterPlay').click();
    await T.wait(100);
    T.sendAsr({ id: 1, who: 'follow', type: 'error', message: '实时转写没有回应', stalled: true });
    T.sendAsr({ id: 1, who: 'follow', type: 'closed' });
    await T.wait(50);
    T.check('换条连接接着跟，不中途停下', T.streams.join() === 'follow,follow' && T.streamOpts[1].watch === false && $('btnPrompterPlay').textContent === '暂停', [T.streams, T.streamOpts]);
    T.sendAsr({ id: 2, who: 'follow', type: 'error', message: '实时转写连接断开了' });
    T.check('真的断了才停下并说明原因', $('btnPrompterPlay').textContent !== '暂停' && T.status().includes('断开'), T.status());
  },

  '本地流式：临时文字先出现，最终结果替换': async () => {
    const $ = (id) => document.getElementById(id);
    const setField = (name, value) => {
      const el = $('settingsForm').elements[name];
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    setField('asrProvider', 'openai');
    setField('asrBaseUrl', 'http://127.0.0.1:8000/v1');
    setField('asrKey', 'local');
    await T.wait(600);
    await T.listen();
    T.check('本地服务给自己和对方都开提前转写', T.caps.me.opts.earlyMs > 0 && T.caps.them.opts.earlyMs > 0, [T.caps.them.opts.earlyMs, T.caps.me.opts.earlyMs, T.settings().asrProvider]);
    const me = T.caps.me;
    me.speaking = true;
    me.samples = new Float32Array(16000);
    await T.wait(350);
    const first = T.transcribeStreams.at(-1);
    T.check('说话中会发出流式转写请求', Boolean(first), T.transcribeStreams.length);
    first.delta('你', '你');
    first.delta('好世界', '你好世界');
    await T.wait(50);
    T.check('临时文字边说边出现', $('transcriptBody').textContent.includes('你好世界') && document.querySelector('.line.provisional') !== null, $('transcriptBody').textContent);
    me.opts.onSegment('me', { samples: new Float32Array(1600), sampleRate: 16000, durationMs: 1000, lagMs: 500 });
    T.check('断句时取消旧的临时请求', first.cancelled === true, first.cancelled);
    const finalReq = T.transcribeStreams.at(-1);
    T.check('最终断句复用临时行并请求流式结果', Boolean(finalReq) && document.querySelectorAll('.line').length === 1, document.querySelectorAll('.line').length);
    finalReq.delta('你好世界', '你好世界');
    finalReq.ok('你好世界。');
    await T.wait(80);
    T.check('最终结果替换临时文字且没有重复行', $('transcriptBody').textContent.includes('你好世界。') && document.querySelectorAll('.line').length === 1 && document.querySelector('.line.provisional') === null, $('transcriptBody').textContent);
    $('btnListen').click();
    await T.wait(50);
  },

  '本地流式 WebSocket：持续推 PCM，partial 后 final，断开回退': async () => {
    const $ = (id) => document.getElementById(id);
    const setField = (name, value) => {
      const el = $('settingsForm').elements[name];
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    setField('asrProvider', 'openai');
    setField('asrBaseUrl', 'http://127.0.0.1:8000/v1');
    setField('asrKey', 'local');
    setField('asrStreamUrl', 'ws://127.0.0.1:8041/v1/asr/stream');
    await T.wait(600);
    await T.listen();
    const themId = T.localStreams.indexOf('them') + 1;
    T.check('监听时建立本地流式通道', themId > 0 && T.localStreams.includes('me'), T.localStreams);
    const samples = new Float32Array(1600);
    samples[0] = 7;
    T.caps.them.opts.onAudio(samples);
    T.check('声音直接推给本地流式通道', T.localPushed.some((p) => p.id === themId && p.tag === 7), T.localPushed);
    T.sendAsr({ id: themId, who: 'them', type: 'started' });
    T.sendAsr({ id: themId, who: 'them', type: 'text', text: '你好', final: false, beginMs: 0, endMs: 500 });
    T.check('partial 实时显示临时文字', document.querySelector('.line.them.pending .txt')?.textContent === '你好', $('transcriptBody').textContent);
    T.sendAsr({ id: themId, who: 'them', type: 'text', text: '你好世界。', final: true, beginMs: 0, endMs: 900 });
    T.check('final 落成最终行', $('transcriptBody').textContent.includes('你好世界。') && !document.querySelector('.line.them.pending'), $('transcriptBody').textContent);
    $('btnListen').click();
    await T.wait(30);
    T.check('停止监听时关闭本地流式通道', T.localStopped.includes(themId), T.localStopped);
    await T.listen();
    const id2 = T.localStreams.indexOf('them', T.localStreams.indexOf('them') + 1) + 1;
    T.sendAsr({ id: id2, who: 'them', type: 'started' });
    T.sendAsr({ id: id2, who: 'them', type: 'closed' });
    await T.wait(50);
    T.check('本地流式断开后提示并切换整句转写', T.status().includes('切换整句转写'), T.status());
    T.caps.them.opts.onSegment('them', { samples: new Float32Array(1600), sampleRate: 16000, durationMs: 1000, lagMs: 500 });
    const req = T.transcribeStreams.at(-1);
    T.check('回退后整句走兼容接口流式请求', Boolean(req), T.transcribeStreams.length);
    req.ok('回退后还能转写');
    await T.wait(50);
    T.check('回退后的最终结果进入转写区', $('transcriptBody').textContent.includes('回退后还能转写'), $('transcriptBody').textContent);
    $('btnListen').click();
    await T.wait(30);
  },

  '对方还在说话时截图提问': async () => {
    await T.listen();
    T.segment('them');
    document.getElementById('btnShot').click();
    await T.wait(50);
    T.check('不等转写，马上截图', T.asks.length === 1 && T.lastAsk().shot === true, T.asks);
  },
};

// ---------------------------------------------------------------------------
// 主进程：每个用例一个隐藏窗口，同时跑
// ---------------------------------------------------------------------------

function runCases() {
  const fs = require('fs');
  const os = require('os');
  const { app, BrowserWindow } = require('electron');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-e2e-answers-'));
  app.setPath('userData', userData);
  if (app.dock) app.dock.hide();
  app.on('window-all-closed', () => {});
  app.on('quit', () => fs.rmSync(userData, { recursive: true, force: true }));

  const runCase = async ([name, fn]) => {
    const errors = [];
    const win = new BrowserWindow({
      show: false,
      width: 440,
      height: 640,
      webPreferences: { preload: __filename, contextIsolation: false, sandbox: false, offscreen: true, backgroundThrottling: false },
    });
    win.webContents.on('console-message', (e) => {
      if (e.level === 'error') errors.push(e.message);
    });
    try {
      await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), { query: name === '浅色首帧' ? { theme: 'light', firstFrame: '1' } : {} });
      await win.webContents.executeJavaScript('T.wait(200)');
      const run = win.webContents.executeJavaScript(`(${fn.toString()})().then(() => T.checks)`, true);
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('用例超时')), 40000));
      const checks = await Promise.race([run, timeout]);
      if (errors.length) checks.push({ name: '页面没有报错', ok: false, detail: errors });
      return { name, checks };
    } catch (err) {
      return { name, checks: [{ name: '用例跑完', ok: false, detail: [String(err), ...errors] }] };
    } finally {
      win.destroy();
    }
  };

  app
    .whenReady()
    .then(() => Promise.all(Object.entries(CASES).map(runCase)))
    .then((results) => {
      for (const { name, checks } of results) {
        console.log(name);
        for (const c of checks) console.log(`  ${c.ok ? '✔' : '✘'} ${c.name}${c.ok ? '' : `\n      ${JSON.stringify(c.detail)}`}`);
      }
      const all = results.flatMap((r) => r.checks);
      const failed = all.filter((c) => !c.ok).length;
      console.log(`\n${all.length - failed}/${all.length} 通过`);
      app.exit(failed ? 1 : 0);
    })
    .catch((err) => {
      console.error(err);
      app.exit(1);
    });
}
