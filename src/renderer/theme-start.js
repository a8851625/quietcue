'use strict';
// Blocking script before the stylesheet: no async IPC, storage, or CSP exception.
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
