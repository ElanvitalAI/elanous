import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { withSimClock } from '../../fake-clock.js';
import { client, startDesktopAutoUpdater, windowsUpdateFeed, type DesktopAutoUpdaterHandle } from '../../../../apps/desktop/src/auto-update.js';
import { createUpdatesFeature } from '../../../../apps/desktop/src/features/updates/index.js';
import type { ShellCapabilities } from '../../../../apps/desktop/src/shell/shell.contract.js';

const version = '0.4.21', relay = 'https://relay.invalid';
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
for (const scenario of ['early-hint', 'early-stop', 'sheet', 'atelier', 'no-window', 'destroyed', 'summary-timeout', 'summary-error', 'busy', 'tamper', 'critical', 'off', 'opt-in', 'ping', 'restart', 'offline', 'burst', 'triggers', 'unanswered']) {
  test('desktop update · ' + scenario, () => withSimClock(0, async clock => {
    const dir = mkdtempSync(join(tmpdir(), 'desktop-update-')), downloadedFile = join(dir, 'setup.exe');
    writeFileSync(downloadedFile, 'verified');
    const sha512 = createHash('sha512').update('verified').digest('base64');
    const events: string[] = [], notices: string[] = [], requests: Headers[] = [];
    let newer = false, online = false, busy = scenario === 'busy' || scenario === 'sheet', offline = scenario === 'offline';
    const critical = scenario === 'critical' || scenario === 'atelier';
    let checks = 0, downloads = 0, signed = 0, prevented = 0;
    if (scenario === 'off' || scenario === 'opt-in') writeFileSync(join(dir, 'menu.json'), '{"automaticUpdates":false}');
    function launch(atelier = false) {
      const powerMonitor = new EventEmitter(), capabilities: ShellCapabilities = {};
      const win = { isDestroyed: () => false, webContents: {
        getURL: () => relay, executeJavaScript: async (js: string) => busy && js.includes(
          scenario === 'sheet' ? '[data-elanous-terminal-running="true"]' : 'data-elanous-streaming'),
      } };
      const state = { activeBaseUrl: relay, window: win as typeof win | null,
        hostWindow: scenario === 'destroyed' ? { isDestroyed: () => true } : null };
      const parents: unknown[] = [], details: string[] = [];
      const hooks: Record<string, Function> = {};
      const updater = Object.assign(new EventEmitter(), {
        autoDownload: true, autoInstallOnAppQuit: true, allowPrerelease: false,
        configOnDisk: { value: Promise.resolve({ publisherName: 'Publisher', url: windowsUpdateFeed() }) },
        async checkForUpdates() {
          checks++;
          if (offline) throw Error('net::ERR_INTERNET_DISCONNECTED');
          if (!newer) return;
          updater.emit('update-available', { version });
          if (updater.autoDownload) return { downloadPromise: updater.downloadUpdate() };
        },
        async downloadUpdate() {
          downloads++;
          updater.emit('update-downloaded', { version, downloadedFile, files: [{ url: 'setup.exe', sha512 }] });
        },
        quitAndInstall(silent: boolean, restart: boolean) { events.push(`install ${silent} ${restart}`); },
      });
      let handle!: DesktopAutoUpdaterHandle;
      createUpdatesFeature({
        configure: (() => ({})) as never,
        start: opts => handle = startDesktopAutoUpdater({ ...opts,
          ...(atelier ? { showInstalling: undefined, firstCheckAfter: undefined, notice: undefined } : {}), updater, log() {}, warn() {},
          verifySigner: async () => { signed++; return { valid: true, publisher: 'Publisher' }; } }),
        seats: () => scenario === 'ping' ? [{ relay, token: 'test' } as never] : [],
        send: async (url, init) => {
          if (scenario === 'ping') events.push(url);
          requests.push(new Headers(init?.headers));
          return new Response(null, { headers: { 'x-elanous-desktop-latest': version + (critical ? '; critical' : '') } });
        },
      }).register({
        platform: 'win32', capabilities, services: { isAppUrl: () => true, rebuildMenu() {} },
        state,
        hooks: new Proxy({}, { get: (_, key: string) => (fn: Function) => { hooks[key] = fn; } }),
        electron: { powerMonitor, net: { isOnline: () => online },
          app: { getVersion: () => '0.4.20', isPackaged: true, getPath: () => dir, quit: () => events.push('quit') },
          BrowserWindow: class { async loadURL(url: string) { events.push(decodeURIComponent(url)); } },
          dialog: { async showMessageBox(parent: unknown, box: { title: string; buttons: string[]; detail: string }) {
            parents.push(parent);
            details.push(box.detail);
            notices.push(box.title + ' ' + box.buttons[0]);
            if (scenario === 'unanswered' || critical) await new Promise(() => {});
            return { response: scenario === 'restart' || scenario === 'opt-in' ? 0 : 1 };
          } },
        },
      } as never);
      hooks.onReady();
      if (!capabilities.updateStartup) hooks.onFullPageLoad();
      let calls = 0;
      if (scenario === 'no-window' || scenario.startsWith('summary-')) {
        capabilities.updateSummary = async v => {
          if (scenario === 'summary-timeout') return new Promise(() => {});
          if (scenario === 'summary-error') throw Error('offline');
          if (++calls === 1) state.window = null;
          return 'Fixes for ' + v;
        };
      }
      return { parents, details, win, restore() { state.window = win; state.hostWindow = null; }, handle, powerMonitor, hint: () => capabilities.relayFetch!(relay + '/v1/grant/me'),
        quit: () => hooks.onBeforeQuit({ preventDefault() { prevented++; } }) };
    }
    try {
      const app = launch();
      await flush();
      expect(checks).toBe(1);
      if (offline) {
        expect(app.handle.getState()?.lastCheck?.kind).toBe('network');
        expect(notices).toEqual([]);
        offline = false;
      }
      if (scenario === 'ping') {
        clock.tick(client.ping * (1 + client.jitter)); await flush();
        expect(events).toEqual([relay + '/v1/desktop/hello']);
        expect(requests[0].get('authorization')).toBe('Bearer test');
        return;
      }
      if (scenario.startsWith('early-')) {
        clock.tick(1);
        const baseline = clock.pendingTimers();
        await app.hint();
        expect(clock.pendingTimers()).toBe(baseline + 1);
        if (scenario === 'early-stop') {
          await Promise.all(Array.from({ length: 80 }, app.hint));
          expect(clock.pendingTimers()).toBe(baseline + 1);
          app.handle.stop();
          expect(clock.pendingTimers()).toBe(baseline - 1);
        }
        clock.tick(client.debounce - 2); await flush();
        expect(checks).toBe(1);
        clock.tick(1); await flush();
        expect(checks).toBe(scenario === 'early-stop' ? 1 : 2);
        expect(clock.now()).toBeLessThanOrEqual(600000);
        return;
      }
      clock.tick(client.debounce);
      if (scenario === 'triggers') {
        app.powerMonitor.emit('resume'); app.powerMonitor.emit('unlock-screen');
        clock.tick(client.resume); await flush();
        expect(checks).toBe(2);
        clock.tick(client.debounce); online = true;
        clock.tick(client.poll * 2); await flush();
        expect(checks).toBe(3);
        clock.tick(client.interval); await flush();
        expect(checks).toBe(4);
        return;
      }
      newer = scenario !== 'burst';
      await Promise.all(Array.from({ length: newer ? 1 : 80 }, app.hint));
      await flush();
      expect(requests[0].get('x-elanous-desktop')).toContain('v=0.4.20; p=win32; u=');
      if (scenario === 'opt-in') {
        expect(downloads).toBe(1);
        await app.handle.requestCheck('hint');
        expect(notices).toEqual(['Elanous Download and restart']);
        expect(events).toEqual(['install true true']);
        return;
      }
      if (!newer) { await app.hint(); await flush(); expect(checks).toBe(2); return; }
      expect(checks).toBe(2);
      if (scenario === 'off') {
        expect(downloads).toBe(0);
        expect(notices).toEqual(['Elanous Download and restart']);
        return;
      }
      expect(downloads).toBe(1);
      expect(clock.now()).toBeLessThanOrEqual(600000);
      await app.handle.requestCheck('hint');
      await flush();
      expect(app.handle.getState()?.lastCheck).toMatchObject({ reason: 'hint', ok: true });
      if (scenario === 'restart') { expect(events).toEqual(['install true true']); return; }
      expect(events).toEqual([]);
      if (scenario === 'no-window' || scenario === 'destroyed') {
        expect(app.parents).toEqual([]);
        app.restore();
        clock.tick(client.busy); await flush();
        clock.tick(client.busy); await flush();
        expect(app.parents).toHaveLength(1);
        expect(app.parents[0]).toBe(app.win);
        if (scenario === 'no-window') expect(app.details[0].split('\n')[0]).toBe('Fixes for ' + version);
      }
      if (scenario === 'summary-timeout') {
        clock.tick(2999); await flush();
        expect(notices).toEqual([]);
        clock.tick(1); await flush();
      }
      if (scenario.startsWith('summary-')) {
        expect(app.details).toEqual(['If you choose Later, it installs the next time you quit Elanous.']);
      }
      if (busy) {
        expect(notices).toEqual([]);
        busy = false;
        clock.tick(client.busy); await flush();
        expect(notices).toEqual(['Elanous Restart now']);
      }
      if (scenario === 'tamper') writeFileSync(downloadedFile, 'changed');
      app.quit();
      if (critical || scenario === 'unanswered') {
        expect(prevented).toBe(0);
        expect(events).toEqual([]);
        if (critical) {
          expect(notices).toEqual(['Important update Restart now']);
          if (scenario === 'atelier') {
            app.handle.stop();
            const next = launch(true);
            expect(next.handle.startup).toBeUndefined();
            await next.handle.requestCheck('start');
            expect(next.handle.getState()?.outcome).toBe('ready');
            expect(signed).toBe(2);
            expect(events).toEqual([]);
            expect(next.handle.applyOnRestart()).toBe(true);
            expect(events).toEqual(['install true true']);
            return;
          }
          expect(await launch().handle.startup).toBe(true);
          expect(events).toEqual([expect.stringContaining('Installing an important update'), 'install true true']);
        }
        return;
      }
      expect(prevented).toBe(1);
      for (let i = 0; !events.length && i < 10000; i++) await new Promise<void>(resolve => setImmediate(resolve));
      expect(events).toEqual([scenario === 'tamper' ? 'quit' : 'install true false']);
      if (scenario === 'tamper') expect(app.handle.getState()?.outcome).toBe('hash-mismatch');
      else expect(signed).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }));
}
