// WhyteNoise-X — preload script.
//
// Minimal, read-only bridge: the renderer uses no Node.js APIs, so
// nothing else is exposed. contextIsolation stays on and nodeIntegration
// stays off (see src/main.js). The renderer reads window['whytenoise-x'] only to
// fill in the version badge in the transport bar.
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('whytenoise-x', {
  name: 'WhyteNoise-X',
  version: '2.1.0',
  platform: process.platform
});
