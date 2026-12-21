import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { Command } from 'commander';
import { DESKTOP_AUTO_UPDATE_INTERVAL_MS, startDesktopAutoUpdater, windowsUpdateFeed, type AutoUpdateTimer, type DesktopAutoUpdaterHandle } from '../../../../apps/desktop/src/auto-update.js';
import { createUpdatesFeature } from '../../../../apps/desktop/src/features/updates/index.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import type { ElectronMainRuntime } from '../../../../apps/desktop/src/shell/shell.contract.js';
import { registerGrantVersions } from '../../../kit/compute-grant/cli.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-UPDATE-PUSH-HINT',
  title: 'Periodic checks, recovery and relay hints share a debounce window and report versions by seat',
  async run({ universeRoot, recorder }) {
    let time = Date.parse('2026-12-20T00:00:00Z');
    const now = () => new Date(time);
    const db = join(universeRoot, 'grants.sqlite');
    const store = new GrantStore(db, now);
    let handle: DesktopAutoUpdaterHandle | undefined;
    try {
      const until = '2026-12-21T00:00:00Z';
      const grant = store.createGrant({ label: 'Class', provider: 'openrouter', secretRef: 'fixture',
        budgetMicros: 10000000, perSeatMicros: 2000000, expiresAt: until, allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
      const { code } = store.share(grant.id, 2, null);
      function redeem(name: string) {
        const result = store.redeem(code, 'install-' + name + '-0000', name);
        assert.ok(result.ok);
        return result;
      }
      const first = redeem('Ada'), second = redeem('Ben');
      const base = 'https://relay.invalid';
      const feedFetch = async () => Response.json({ v: 1, channels: { stable: { version: '0.4.22' } } });
      const policy = loadGrantPolicy();
      const relay = makeGrantRelay({ store, policy: () => policy, now: () => time, feedFetch,
        adapters: {}, keyFor: async () => null, peer: () => null, record() {} });
      const hello = base + '/v1/desktop/hello';
      const latest = 'x-elanous-desktop-latest';
      // Warm the asynchronous feed cache with a second device already on the stable release.
      const current = () => relay.handle(new Request(hello, { headers: {
        authorization: 'Bearer ' + second.token, 'x-elanous-desktop': 'v=0.4.22; p=win32; u=none',
      } }));
      assert.equal((await current()).status, 200);
      await Bun.sleep(0);
      assert.equal((await current()).headers.has(latest), false);

      const powerMonitor = new EventEmitter();
      let online = false;
      const app = { isPackaged: true, getPath: () => universeRoot, getVersion: () => '0.4.21' };
      const { ctx, registry } = createShellContext({ platform: 'win32', paths: { distDir: universeRoot, appIconPath: '' },
        electron: { powerMonitor, app, net: { isOnline: () => online } } as unknown as ElectronMainRuntime });
      ctx.services.rebuildMenu = () => {};
      const timers = new Map<() => void, number>();
      const checks: string[] = [], requests: string[] = [];
      let periodic!: () => void;
      const updater = Object.assign(new EventEmitter(), {
        autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false,
        configOnDisk: { value: Promise.resolve({ publisherName: 'Publisher', url: windowsUpdateFeed() }) },
        async checkForUpdates() { checks.push(now().toISOString()); },
      });
      createUpdatesFeature({
        configure: (() => ({ check: Promise.resolve() })) as never,
        delay(fn, ms) { timers.set(fn, ms); return () => timers.delete(fn); },
        start: options => handle = startDesktopAutoUpdater({ ...options, updater, now, env: {}, log() {}, warn() {},
          setIntervalImpl(fn, ms) {
            assert.equal(ms, DESKTOP_AUTO_UPDATE_INTERVAL_MS);
            periodic = fn;
            return {} as AutoUpdateTimer;
          }, clearIntervalImpl() {},
        }),
        seats: () => [{ relay: base, token: first.token, grant: grant.id, seat: first.seat.id,
          from: 'Class', jobs: [], until, redeemedAt: now().toISOString() }],
        async send(url, init) {
          const response = await relay.handle(new Request(url, init));
          requests.push(url + ' ' + response.status + ' ' + response.headers.get(latest));
          return response;
        },
      }).register(ctx);
      for (const ready of registry.ready) ready();
      ctx.state.activeBaseUrl = base;
      await Promise.all(registry.fullPageLoad.map(load => load()));
      await Bun.sleep(0);
      assert.deepEqual(checks, ['2026-12-20T00:00:00.000Z']);
      async function fire(ms: number) {
        for (const [fn, delay] of [...timers]) if (delay === ms && timers.delete(fn)) fn();
        await Bun.sleep(0);
      }
      time += 600000;
      powerMonitor.emit('resume');
      powerMonitor.emit('unlock-screen');
      assert.equal(checks.length, 1);
      time += 30000;
      await fire(30000);
      assert.equal(handle?.getState()?.lastCheck?.reason, 'resume');
      online = true;
      time += 600000;
      await fire(30000);
      assert.equal(handle?.getState()?.lastCheck?.reason, 'online');
      time += 600000;
      const ping = [...timers.values()].find(ms => ms >= 240000 && ms <= 360000);
      assert.ok(ping);
      await fire(ping);
      assert.deepEqual(requests, ['https://relay.invalid/v1/desktop/hello 200 0.4.22']);
      assert.equal(handle?.getState()?.lastCheck?.reason, 'hint');
      time += 300000;
      await Promise.all(Array.from({ length: 8 }, () => ctx.capabilities.relayFetch!(hello,
        { headers: { authorization: 'Bearer ' + first.token } })));
      assert.equal(checks.length, 4);
      time = Date.parse(checks[0]!) + DESKTOP_AUTO_UPDATE_INTERVAL_MS;
      periodic();
      await Bun.sleep(0);
      assert.equal(handle?.getState()?.lastCheck?.reason, 'interval');
      assert.equal(checks.length, 5);
      assert.equal(checks[4], "2026-12-20T04:00:00.000Z");
      recorder.event('desktop.checks', { checks, requests: requests.length });

      const program = new Command();
      let output = '';
      registerGrantVersions(program.command('grant'), () => new GrantStore(db, now), line => { output = line; }, feedFetch);
      await program.parseAsync(['grant', 'versions', grant.id, '--json'], { from: 'user' });
      const { summary, seats } = JSON.parse(output);
      assert.equal(summary, '2 seats · 1 on latest 0.4.22 · 1 behind');
      assert.deepEqual(seats.map((s: Record<string, string>) => [s.name, s.platform, s.version, s.status]).sort(),
        [['Ada', 'win32', '0.4.21', 'behind'], ['Ben', 'win32', '0.4.22', 'latest']]);
      recorder.event('grant.versions', { summary });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      handle?.stop();
      store.close();
    }
  },
}];
