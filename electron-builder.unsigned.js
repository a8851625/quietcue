'use strict';
// Hosted CI structure evidence only. Never distribute this package.
const { build } = require('./package.json');
module.exports = { ...build, forceCodeSigning: false, extraMetadata: { signedBuild: false, releaseUpdatesEnabled: false },
  mac: { ...build.mac, identity: null, hardenedRuntime: false, notarize: false } };
