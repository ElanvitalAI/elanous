import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import policy from '../../../../graphs/policies/atelier-product.yaml';

// Run in a child so Electron bindings, platform and the module cache are process-local.
const [, , main, platform, home, desktop, mode] = process.argv;
assert.equal(home, process.env.HOME);
const appPath = join(home, 'app');
mkdirSync(join(appPath, 'node_modules/electron-updater'), { recursive: true });
try { symlinkSync(join(desktop, 'src'), join(appPath, 'src'), 'dir'); } catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
}
writeFileSync(join(appPath, 'package.json'), '{}');
writeFileSync(join(appPath, 'node_modules/electron-updater/index.js'), 'module.exports = { autoUpdater: globalThis.__atelierProbeUpdater };');
let feedChecks = 0;
const updater = Object.assign(new EventEmitter(), {
  setFeedURL() {},
  async checkForUpdates() { feedChecks++; throw new Error('HTTP 404'); },
});
(globalThis as typeof globalThis & { __atelierProbeUpdater: unknown }).__atelierProbeUpdater = updater;
writeFileSync(join(home, policy.code_entry.skip_marker), '');
Object.defineProperty(process, 'platform', { value: platform });
Object.assign(process.versions, { electron: 'sim' });
const titles: string[] = [];
const pages: string[] = [];
let focused = 0;
let current: BrowserWindow | undefined;
class BrowserWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler() {},
    session: Object.assign(new EventEmitter(), { protocol: { handle() {}, unhandle() {} } }),
  });
  constructor(options: { title: string }) {
    super();
    titles.push(options.title);
    current = this;
  }
  isDestroyed() { return current !== this; }
  isMinimized() { return false; }
  focus() { focused++; }
  async loadFile(path: string) {
    assert.equal(realpathSync(path), join(desktop, 'src/booth-studio/booth-studio.html'));
    assert.ok(readFileSync(path).length);
    pages.push(path);
  }
}
const lock = join(home, 'instance');
let ownsLock = false;
const trace: string[] = [];
const app = Object.assign(new EventEmitter(), {
  commandLine: { getSwitchValue: () => home },
  getPath: () => home, getAppPath: () => appPath, getLocale: () => 'en',
  getVersion: () => '0.4.17', isPackaged: true,
  setPath() {}, setAppUserModelId() {}, setName() {}, setAboutPanelOptions() {},
  requestSingleInstanceLock() {
    try {
      writeFileSync(lock, '', { flag: 'wx' });
      ownsLock = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    trace.push(ownsLock ? 'primary' : 'secondary');
    return ownsLock;
  },
  async whenReady() { trace.push('ready'); },
  quit() {
    if (ownsLock) unlinkSync(lock);
    ownsLock = false;
    trace.push('quit');
    app.emit('will-quit');
  },
});
let menu: Array<{ submenu?: Array<{ label?: string }> }> = [];
const modals: unknown[] = [];
const warnings: string[] = [];
console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
Bun.plugin({ name: 'atelier-electron', setup(build) {
  build.module('electron', () => ({ loader: 'object', exports: {
    app, BrowserWindow, protocol: { registerSchemesAsPrivileged() {} },
    ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
    Menu: { buildFromTemplate(items: typeof menu) { return items; }, setApplicationMenu(items: typeof menu) { menu = items; } },
    shell: {}, dialog: { showMessageBox: (...args: unknown[]) => { modals.push(args); } }, safeStorage: undefined,
  } }));
} });
await import(pathToFileURL(main).href);
await new Promise(resolve => setImmediate(resolve));
const probeFailures: string[] = [];
function verify(check: () => void) {
  try { check(); } catch (error) { probeFailures.push(String(error)); }
}
function child(role: string) {
  const result = Bun.spawnSync([process.execPath, import.meta.path, main, platform, home, desktop, role]);
  assert.equal(result.exitCode, 0, result.stderr.toString());
  const value = JSON.parse(result.stdout.toString().trim().split('\n').at(-1)!);
  probeFailures.push(...value.probeFailures);
  return value;
}
if (mode === 'secondary') {
  verify(() => assert.deepEqual(trace, ['secondary', 'quit']));
  verify(() => assert.deepEqual(titles, []));
} else {
  verify(() => assert.deepEqual(trace, ['primary', 'ready']));
  verify(() => assert.deepEqual(titles, ['Atelier · Pavilion']));
  verify(() => assert.equal(pages.length, 1));
  if (!mode) {
    const duplicate = child('secondary');
    trace.push(...duplicate.trace);
    app.emit('second-instance', {}, []);
    verify(() => assert.equal(focused, 1));
    verify(() => assert.equal(titles.length, 1));
    const closed = current!;
    current = undefined;
    closed.emit('closed');
    app.emit('window-all-closed');
    verify(() => assert.equal(ownsLock, platform === 'darwin'));
    if (platform === 'darwin') {
      app.emit('activate');
      verify(() => assert.equal(pages.length, 2));
      trace.push('activate');
    } else {
      const restart = child('restart');
      trace.push(...restart.trace);
      titles.push(...restart.titles);
    }
    verify(() => assert.deepEqual(titles, ['Atelier · Pavilion', 'Atelier · Pavilion']));
  }
}
console.log(JSON.stringify({ trace, titles, loaded: pages.length, focused, feedChecks, probeFailures,
  latest: menu.flatMap(item => item.submenu ?? []).some(item => item.label === 'Up to date'),
  modals: modals.length, warnings: warnings.length }));
