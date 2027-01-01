import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const PROBE_SCRIPT = `
import { mock } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = mkdtempSync(join(tmpdir(), 'doctor-parts-order-'));
const events = [];
let resolveWindow;
const windowCreated = new Promise((r) => { resolveWindow = r; });
const noop = () => {};
const webContents = (id) => ({
  id, send: noop, on: noop, once: noop, setWindowOpenHandler: noop,
  executeJavaScript: async () => undefined, loadURL: async () => undefined, loadFile: async () => undefined,
  getURL: () => '', isDestroyed: () => false,
});
function FakeWindow() {
  events.push('createWindow');
  resolveWindow?.();
  return {
    webContents: webContents(1), isDestroyed: () => false, isVisible: () => false, isMinimized: () => false,
    restore: noop, focus: noop, show: noop, on: noop, once: noop,
    loadFile: async () => undefined, loadURL: async () => undefined, setBounds: noop, getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }), close: noop,
  };
}
Object.defineProperty(process, 'platform', { value: 'win32' });
process.env.LOCALAPPDATA = userData;

mock.module('electron', () => ({
  app: {
    getPath: () => userData, getAppPath: () => process.cwd(), getLocale: () => 'en',
    whenReady: () => Promise.resolve(), requestSingleInstanceLock: () => true,
    on: noop, once: noop, quit: noop, exit: noop, isPackaged: false, getVersion: () => '0.4.19',
    dock: { setIcon: noop }, setName: noop, setAsDefaultProtocolClient: noop, setLoginItemSettings: noop,
    commandLine: { appendSwitch: noop, getSwitchValue: () => '', hasSwitch: () => false },
  },
  BrowserWindow: Object.assign(FakeWindow, { getAllWindows: () => [], getFocusedWindow: () => null }),
  WebContentsView: function WebContentsView() { return { webContents: webContents(2), setBounds: noop }; },
  shell: { openExternal: async () => undefined, showItemInFolder: noop },
  dialog: { showMessageBox: async () => ({ response: 1 }), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  ipcMain: { on: noop, removeHandler: noop, handle: noop },
  Menu: { setApplicationMenu: noop, buildFromTemplate: () => ({}) },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1280, height: 800 } }) },
  session: { defaultSession: {} },
  nativeImage: { createFromPath: () => ({}) },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
  protocol: { handle: noop },
  nativeTheme: { on: noop, shouldUseDarkColors: false },
  powerMonitor: { on: noop },
}));

mock.module('./apps/desktop/src/doctor-installed-parts.js', () => ({
  repairInstalledParts: async () => {
    events.push('repair:start');
    await new Promise((r) => setTimeout(r, 40));
    events.push('repair:done');
    return [];
  },
}));

await import('./apps/desktop/src/main.ts');
await Promise.race([
  windowCreated,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout waiting for createWindow')), 5000)),
]);
console.log('EVENTS:' + JSON.stringify(events));
rmSync(userData, { recursive: true, force: true });
process.exit(0);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-REMEDY-PARTS-MIRRORS-STARTUP',
  title: 'Startup awaits checkInstalledParts before creating window or starting daemon',
  async run() {
    const dir = mkdtempSync(join(tmpdir(), 'doctor-parts-sim-'));
    try {
      const stdout = execFileSync(process.execPath, ['-e', PROBE_SCRIPT], {
        cwd: REPO,
        env: { ...process.env, ELANOUS_CONFIG_DIR: dir },
        encoding: 'utf8',
        timeout: 15_000,
      });
      const line = stdout.split('\n').find(l => l.startsWith('EVENTS:'));
      assert.ok(line, `missing EVENTS line in stdout: ${stdout}`);
      const events = JSON.parse(line.slice('EVENTS:'.length)) as string[];
      assert.deepEqual(events, ['repair:start', 'repair:done', 'createWindow']);
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
