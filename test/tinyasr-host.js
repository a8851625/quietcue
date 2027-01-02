'use strict';
// Test-only main-process host; never included in the installed application.
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { dialog } = require('electron');
const fixture = JSON.parse(fs.readFileSync(process.env.QC_TINY_FIXTURE, 'utf8'));
const models = require('../src/lib/tinyasr-models');
const create = models.createModelManager;
models.createModelManager = options => create({ ...options, rows: fixture.rows, lock: fixture.lock });
const adapter = require('../src/lib/tinyasr-adapter');
const createAdapter = adapter.createTinyAsrAdapter;
adapter.createTinyAsrAdapter = options => createAdapter({ ...options, workerFactory: (_file, opts) => new Worker(path.join(__dirname, 'tinyasr-test-worker.js'), opts) });
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(fixture.dir, fs.readFileSync(path.join(fixture.dir, 'selected'), 'utf8'))] });
require('./feature-host');
