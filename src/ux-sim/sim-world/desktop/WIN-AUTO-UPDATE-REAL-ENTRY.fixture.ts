// Child only. Load main afresh for each Electron launch. Keep the native host, setup and updater real.
import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chain } from './win-auto-update-chain.js';
import * as au from '../../../../apps/desktop/src/auto-update.js';
import * as windows from '../../../../apps/desktop/src/first-run-win-native.js';
import * as git from '../../../../apps/desktop/src/win-user-git-launch.js';
import * as shell from '../../../../apps/desktop/src/shell/app-window.js';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { buildOnboardingReport, formatOnboardingReport } from '../../../cli/doctor-onboarding.js';

const root = process.argv[2]!;
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.HOME, root);
assert.equal(process.env.LOCALAPPDATA, root);
const data = join(root, 'Elanous');
mkdirSync(data, { recursive: true });
writeFileSync(join(data, firstRunPolicy().shellKeys.consentFile), JSON.stringify({ account: 'not-now', keys: 'no', ai: 'none' }));
const noop = () => {};
let version: string;
const electron = {
  app: { getPath: () => data, getAppPath: () => root, getLocale: () => 'en', whenReady: async () => {},
    requestSingleInstanceLock: () => true, on: noop, once: noop, quit: noop, exit: noop, isPackaged: true,
    getVersion: () => version, setName: noop, setAsDefaultProtocolClient: noop, commandLine: { appendSwitch: noop } },
  BrowserWindow: { getAllWindows: () => [] }, net: { fetch, isOnline: () => true }, ipcMain: { on: noop, handle: noop },
  Menu: { setApplicationMenu: noop, buildFromTemplate: noop }, session: { defaultSession: {} }, shell: {}, dialog: {},
};
Bun.plugin({ name: 'desktop-events', setup(build) {
  build.module('electron', () => ({ exports: electron, loader: 'object' }));
} });
spyOn(git, 'ensureGitOnLaunch').mockResolvedValue({ ok: true, action: 'present', detail: '' });
const start = au.startDesktopAutoUpdater;
let ports: au.DesktopAutoUpdaterOptions;
let handle: au.DesktopAutoUpdaterHandle | undefined;
spyOn(au, 'startDesktopAutoUpdater').mockImplementation(input => {
  assert.equal(input.currentVersion, version);
  assert.equal(input.platform, 'win32');
  const { updater, feed, embeddedFeed, verifySigner, now, setIntervalImpl, clearIntervalImpl } = ports;
  return handle = start({ ...input, updater, feed, embeddedFeed, verifySigner, now, setIntervalImpl, clearIntervalImpl });
});
let loaded: () => void;
spyOn(shell, 'createAppWindow').mockImplementation(({ ctx, registry }) => {
  ctx.state.window = {
    isDestroyed: () => false, webContents: { getURL: () => '', executeJavaScript: async () => {} },
    loadFile: async () => {},
    loadURL: async () => {
      for (const hook of registry.fullPageLoad) hook();
      loaded();
    },
  } as unknown as NonNullable<typeof ctx.state.window>;
  void ctx.services.checkDaemon().finally(() => Object.defineProperty(process, 'platform', { value: platform }));
  return { startupPageLoaded: () => true };
});
const platform = process.platform;
const result = await chain(root, '0.4.16', '0.4.17', async (host, resources, options) => {
  version = options.currentVersion;
  ports = options;
  handle = undefined;
  spyOn(windows, 'createWindowsAppHost').mockReturnValue(host);
  // Stop at the actual kit result on restart. Later account prompts are outside the update proof.
  if (version === '0.4.17') {
    const run = host.runKit.bind(host);
    spyOn(host, 'runKit').mockImplementation(async request => {
      const result = await run(request);
      assert.ok(result.ok, result.detail);
      loaded();
      return result;
    });
  }
  Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  const page = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No page or CLI install on ' + version)), firstRunPolicy().restart.timeoutMs);
    loaded = () => { clearTimeout(timer); resolve(); };
  });
  await import('../../../../apps/desktop/src/main.ts?launch=' + version);
  await page;
  const active = handle as au.DesktopAutoUpdaterHandle | undefined;
  assert.ok(active?.active);
  return active;
});
const report = buildOnboardingReport({ platform: 'win32', home: root, env: { APPDATA: root }, exists: existsSync, run: () => null });
const lines = formatOnboardingReport(report, { locale: 'en' });
const index = lines.findIndex(line => line.includes('Update: 0.4.17'));
assert.ok(index >= 0, lines.join('\n'));
assert.match(lines[index + 1]!, /python: .+/);
console.log(JSON.stringify({ ...result, rows: lines.slice(index, index + 2) }));
process.exit(0);
