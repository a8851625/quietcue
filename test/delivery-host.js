'use strict';
// Native save picker fixture only. Keep real main, preload, IPC and filesystem export.
const fs = require('node:fs');
const { dialog } = require('electron');
dialog.showSaveDialog = async () => JSON.parse(fs.readFileSync(process.env.QC_DELIVERY_PICKER, 'utf8'));
require('../src/main');
