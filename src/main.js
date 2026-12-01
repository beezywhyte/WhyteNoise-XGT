// WhyteNoise-X — Electron main process.
//
// v1.0 loaded 'index.html' with a relative path and no preload script.
// v2.1.0 uses absolute paths (path.join(__dirname, ...)), wires up the
// preload bridge, keeps contextIsolation on / nodeIntegration off, and
// handles macOS activate properly.
const { app, BrowserWindow } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    backgroundColor: '#0a0c10',
    title: 'WhyteNoise-X',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
