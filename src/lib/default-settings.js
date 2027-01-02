'use strict';
// Platform defaults shared by settings validation and window creation.
function createDefaults(platform = process.platform) {
  const IS_WIN = platform === 'win32';
  const DEFAULT_SHORTCUTS = {
    toggleWindow: 'CommandOrControl+\\',
    ask: 'CommandOrControl+Shift+Enter',
    clickThrough: 'CommandOrControl+Shift+\\',
    listen: 'CommandOrControl+Alt+L',
    // Windows 上 Ctrl+Alt+方向键常被显卡驱动占用（旋转屏幕），改用 PageUp/PageDown
    scrollUp: IS_WIN ? 'Control+Alt+PageUp' : 'CommandOrControl+Alt+Up',
    scrollDown: IS_WIN ? 'Control+Alt+PageDown' : 'CommandOrControl+Alt+Down',
    prompterPlay: 'CommandOrControl+Alt+P',
    shot: 'CommandOrControl+Alt+S',
  };

  const SHORTCUT_NAMES = {
    toggleWindow: '显示 / 隐藏窗口',
    ask: '生成回答',
    clickThrough: '鼠标穿透',
    listen: '开始 / 停止监听',
    scrollUp: '向上滚动',
    scrollDown: '向下滚动',
    prompterPlay: '提词滚动',
    shot: '截图提问',
  };

  const DEFAULTS = {
    deepseekKey: '',
    deepseekBaseUrl: 'https://api.deepseek.com',
    chatModel: 'deepseek-flash',
    thinking: false,
    asrProvider: 'deepseek', // deepseek | openai | tinyasr | realtime（阿里云百炼，边说边出字）
    rtUrl: '',
    rtKey: '',
    rtModel: 'paraformer-realtime-v2',
    asrBaseUrl: 'https://api.siliconflow.cn/v1',
    asrKey: '',
    asrModel: 'FunAudioLLM/SenseVoiceSmall',
    asrLanguage: '',
    asrScene: 'default', // default | auto | meeting | interview | noisy | presentation
    asrAdapter: 'qwen', // qwen | funasr | tinyasr
    tinyasrLanguage: 'zh-Hans', // zh-Hans | zh-Hant | en | auto (installed languages)
    tinyasrParagraph: false,
    tinyasrFallback: '', // explicit qwen | funasr fallback; cloud fallback stays asrFallback
    asrEngineUrl: 'ws://127.0.0.1:10095',
    autoTrigger: 'balanced',
    contextBudgetTokens: 48000, // conservative estimate, including reply reserve
    contextMaxChars: 30000,
    transcriptMaxChars: 6000,
    asrMode: 'balanced', // low | balanced | accurate
    serviceManualFields: '', // comma-separated fields explicitly edited by the user
    asrStreamUrl: '', // 本地流式 WebSocket 地址（可选）
    asrFallback: '', // '' | deepseek | openai
    captureSystem: true,
    captureMic: true,
    micDeviceId: 'default',
    vadSensitivity: 0.5,
    pauseMs: 700, // 对方停顿多久算说完一句（400~1500）
    autoAnswer: true,
    profiles: null, // 多套背景资料，见 lib/profiles.js
    activeProfile: '',
    saveSessions: true, // 对话记录存在本机
    checkUpdates: true,
    opacity: 0.94,
    fontSize: 15,
    hudMinimal: false,
    answerLineHeight: 1.55,
    answerMaxWidth: 680,
    displayBounds: {},
    theme: 'dark', // dark | light | auto（跟随屏幕）
    contentProtection: true,
    hideDockIcon: true,
    macAudioBackend: 'sck', // sck | catap（改了要重启）
    prompterText: '',
    prompterSpeed: 30,
    prompterFontSize: 28,
    prompterFollow: false, // 跟着说话滚动
    bounds: null,
    onboarded: false, // 是否走完新手引导
    shortcuts: { ...DEFAULT_SHORTCUTS },
  };

  return { DEFAULTS, DEFAULT_SHORTCUTS, SHORTCUT_NAMES };
}
module.exports = { createDefaults };
