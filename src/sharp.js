'use strict';
const Module = require('module');

// On Linux, Electron leaks the system GLib into the process and it conflicts
// with the GLib inside sharp's native build (electron/electron#46323). Hiding
// the native build makes sharp use its WebAssembly build, which has no GLib.
if (process.versions.electron && process.platform === 'linux') {
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (/^@img\/sharp-linux(musl)?-[^/]+\/sharp\.node$/.test(request)) {
      throw new Error('Native sharp is disabled inside Electron on Linux');
    }
    return resolve.call(this, request, ...rest);
  };
}

module.exports = require('sharp');
