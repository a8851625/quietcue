'use strict';
// Test-only Electron entry point. Production code has no screenshot bypass.
const { desktopCapturer, systemPreferences, nativeImage } = require('electron');
if (process.env.QC_E2E_REAL_SCREEN !== '1') {
  systemPreferences.askForMediaAccess = async () => true;
  systemPreferences.getMediaAccessStatus = kind => kind === 'screen' ? process.env.QC_E2E_SCREEN_MODE || 'granted' : 'granted';
  desktopCapturer.getSources = async () => {
    if (process.env.QC_E2E_SCREEN_MODE === 'denied') throw new Error('没有屏幕录制权限（测试模拟）');
    const thumbnail = nativeImage.createFromBitmap(Buffer.from([64, 96, 128, 255]), { width: 1, height: 1 });
    return [{ display_id: '', thumbnail }];
  };
}
require('../src/main');
