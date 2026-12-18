import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { startDesktopAutoUpdater, type AutoUpdateTimer, type DesktopAutoUpdaterHandle } from '../../../../apps/desktop/src/auto-update.js';
import { createUpdatesFeature } from '../../../../apps/desktop/src/features/updates/index.js';
import type { MenuSlot } from '../../../../apps/desktop/src/shell/shell.contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AU-TLS-INTERCEPT-AND-CHECK-TIMEOUT',
  title: 'Desktop updater distinguishes proxy certificates and retries after a policy timeout',
  async run(ctx) {
    const policy = parse(readFileSync(new URL('../../../../graphs/policies/desktop-update-feed.yaml', import.meta.url), 'utf8'));
    let checks = 0, installs = 0, dialogs = 0;
    const updater = Object.assign(new EventEmitter(), {
      autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false,
      async checkForUpdates() {
        checks++;
        if (checks === 1) throw new Error('net::ERR_CERT_AUTHORITY_INVALID');
        if (checks === 2) return new Promise<never>(() => {});
        throw new Error('net::ERR_INTERNET_DISCONNECTED');
      },
      quitAndInstall() { installs++; },
    });
    let ready!: () => void, loaded!: () => void, quit!: () => void, tick!: () => void;
    let handle!: DesktopAutoUpdaterHandle;
    let slot!: MenuSlot;
    let intervalMs = 0;
    const menus: unknown[][] = [];
    const feature = createUpdatesFeature({
      configure: (() => ({ check: Promise.resolve() })) as never,
      start: options => {
        handle = startDesktopAutoUpdater({
          ...options, updater, log() {}, warn() {},
          setIntervalImpl(fn, ms) {
            tick = fn;
            intervalMs = ms;
            return { unref() {} } as AutoUpdateTimer;
          },
          clearIntervalImpl() {},
        });
        return handle;
      },
    });
    feature.register({
      platform: 'win32', state: { activeBaseUrl: policy.public_feed_base },
      electron: {
        app: { isPackaged: true, getVersion: () => '0.4.18', getPath: () => ctx.universeRoot },
        dialog: new Proxy({}, { get: () => () => { dialogs++; } }),
      },
      hooks: {
        onReady(fn: () => void) { ready = fn; },
        onFullPageLoad(fn: () => void) { loaded = fn; },
        onBeforeQuit(fn: () => void) { quit = fn; },
        menuSlot(name: string, fn: MenuSlot) { if (name === 'update-status') slot = fn; },
      },
      services: { rebuildMenu() { menus.push(slot([]).map(item => item.label)); } },
    } as never);

    const settle = () => new Promise<void>(resolve => setImmediate(resolve));
    function verify(count: number, kind: string, label: string) {
      const status = handle.getCheckStatus();
      const state = JSON.parse(readFileSync(join(ctx.universeRoot, 'auto-update-state.json'), 'utf8'));
      ctx.recorder.event('desktop.check', { checks, status, outcome: state.outcome, menu: menus.at(-1), installs, dialogs });
      assert.equal(checks, count);
      assert.equal(status?.ok, false);
      assert.equal(status.kind, kind);
      assert.equal(state.outcome, kind);
      assert.equal(state.pendingVersion, null);
      assert.equal(menus.length, count);
      assert.deepEqual(menus.at(-1), [label]);
    }

    ready();
    try {
      loaded();
      await settle();
      verify(1, 'tls-intercepted', 'Update blocked by a company proxy certificate · Ask IT');
      assert.equal(intervalMs, 14_400_000);

      // Capture only the synchronous timer registration on this tick. Leave the policy default intact.
      const original = globalThis.setTimeout;
      let expire!: () => void;
      let deadlineMs = 0;
      try {
        globalThis.setTimeout = ((fn: () => void, ms: number) => {
          deadlineMs = ms;
          expire = fn;
          return { unref() {} };
        }) as unknown as typeof setTimeout;
        tick();
      } finally {
        globalThis.setTimeout = original;
      }
      await settle();
      ctx.recorder.event('desktop.schedule', { intervalMs, deadlineMs });
      assert.ok(deadlineMs > 0);
      assert.equal(deadlineMs, policy.client_check_timeout_ms);
      assert.equal(menus.length, 1);
      expire();
      await settle();
      verify(2, 'timeout', 'Update check timed out · Try again');
      tick();
      await settle();
      verify(3, 'network', 'Update check failed · Try again');
    } finally {
      quit();
    }
    assert.equal(dialogs, 0);
    assert.equal(installs, 0);
    return { ok: true };
  },
}];
