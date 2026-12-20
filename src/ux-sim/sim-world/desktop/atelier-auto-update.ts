import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import policy from '../../../../graphs/policies/desktop-update-feed.yaml';
import product from '../../../../graphs/policies/atelier-product.yaml';
import { AUTO_UPDATE_STATE_FILE, startDesktopAutoUpdater } from '../../../../apps/desktop/src/auto-update.js';
import { startAtelierShell } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import type { SimWorldScenario } from '../types.js';

const load = createRequire(import.meta.url);
const desktopId = load('../../../../apps/desktop/electron-builder.config.cjs').appId;
const builder = load('../../../../apps/desktop/electron-builder.atelier.cjs');
const feed = new URL(policy.atelier_paths.win32.replace('{key}', product.app.feed_key), policy.public_feed_base).href;
const stable = new URL(policy.windows_stable_path, policy.public_feed_base).href;
const a = '0.4.18';
const b = '0.4.19';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-AUTO-UPDATE', title: 'Signed Windows update and recovery',
  async run(ctx) {
    const failures: string[] = [];
    function check(name: string, actual: unknown, expected: unknown) {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (actual !== expected) failures.push(`${name}: expected ${expected}, got ${actual}`);
    }
    const build = builder();
    check('installed generic feed', build.win.publish?.url ?? build.publish?.url, feed);
    check('generic provider', build.publish.provider, 'generic');
    check('distinct ids', build.appId !== desktopId, true);
    check('appId', build.appId, product.app.app_id);
    const publisher = randomUUID();
    for (const outcome of ['unsigned', 'wrong-publisher', 'hash-mismatch', 'network', 'install-failed', 'signed']) {
      const userDataDir = mkdtempSync(join(tmpdir(), 'update-'));
      const downloadedFile = join(userDataDir, 'setup.exe');
      const bytes = Buffer.from(String(ctx.seed));
      const sha512 = createHash('sha512').update(bytes).digest('base64');
      let fault = outcome;
      let offered = outcome === 'signed' ? a : b;
      let routed = '';
      let installs = 0;
      let checks = 0;
      let verified = 0;
      let current = a;
      let stop = () => {};
      let retry = () => {};
      let finish = (_label: string) => {};
      const next = () => new Promise<string>(resolve => { finish = resolve; });
      const updater = Object.assign(new EventEmitter(), {
        autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false,
        configOnDisk: { value: Promise.resolve({ publisherName: [publisher], url: feed }) },
        setFeedURL(config: { provider: string; url?: string }) { routed = config.url ?? ''; },
        async verifySigner() {
          verified++;
          if (fault === 'unsigned') return { valid: false, reason: 'NotSigned' };
          return { valid: true, publisher: fault === 'wrong-publisher' ? randomUUID() : publisher };
        },
        async checkForUpdates() {
          checks++;
          check('own feed', routed, feed);
          if (offered === current) {
            updater.emit('update-not-available', { version: offered });
            return;
          }
          return { downloadPromise: Promise.resolve().then(() => {
            if (fault === 'network') throw new Error('ECONNRESET');
            writeFileSync(downloadedFile, fault === 'hash-mismatch' ? Buffer.alloc(0) : bytes);
            updater.emit('update-downloaded', { version: offered, downloadedFile, files: [{ url: 'setup.exe', sha512 }] });
          }) };
        },
        quitAndInstall() {
          installs++;
          if (fault === 'install-failed') throw new Error('installer exit non-zero');
          current = b;
        },
      });
      try {
        const first = next();
        await startAtelierShell({
          platform: 'win32', locale: () => 'en', argv: [],
          app: { requestSingleInstanceLock: () => true, whenReady: async () => {}, quit() {},
            setName() {}, setAboutPanelOptions() {}, on(event: string, listener: (...args: any[]) => void) {
              if (event === 'will-quit') stop = listener;
            } },
          studio: () => ({ open() {} }), showAbout() {}, showNotices() {},
          setMenu(items) {
            const item = items.at(-1)?.submenu?.at(-1);
            retry = item?.click ?? retry;
            if (item?.label === 'Restart now to update') {
              item.click?.();
              if (fault === 'install-failed') return;
            }
            if (item?.label && item.label !== product.menu.en.check) finish(item.label);
          },
          updates: { verifySigner: updater.verifySigner, currentVersion: a, userDataDir, isPackaged: true, env: {}, loadUpdater: () => updater },
        });
        const label = await first;
        const receipt = () => JSON.parse(readFileSync(join(userDataDir, AUTO_UPDATE_STATE_FILE), 'utf8'));
        if (outcome === 'unsigned') check('signer verification', verified, 1);
        if (outcome === 'signed') {
          check('initial A', current, a);
          offered = b;
          const update = next();
          setImmediate(retry);
          await update;
        } else {
          check(outcome + ' keeps A', current, a);
          check(outcome + ' Help', label.includes(outcome), true);
          check('automatic quit disabled', updater.autoInstallOnAppQuit, false);
          check(outcome + ' receipt', receipt().outcome, outcome);
          check(outcome + ' no pending', receipt().pendingVersion, null);
          if (outcome !== 'network' && outcome !== 'install-failed') {
            check('refused before install', installs, 0);
            continue;
          }
          fault = 'signed';
          const second = next();
          setImmediate(retry);
          await second;
          check('single retry', checks, 2);
        }
        check('pending, not applied', receipt().outcome, 'installing');
        check('silent install', current, b);
        stop();
        const other = Object.assign(new EventEmitter(), {
          autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false,
          setFeedURL(config: { provider: string; url?: string }) { check('independent desktop feed', config.url, stable); },
          async checkForUpdates() {},
        });
        const restarted = startDesktopAutoUpdater({ platform: 'win32', currentVersion: current,
          appId: build.appId, feed, userDataDir, isPackaged: true, env: {}, updater: { ...other,
            on: other.on.bind(other), setFeedURL(config) { check('restart feed', 'url' in config && config.url, feed); },
          } });
        const desktop = startDesktopAutoUpdater({ platform: 'win32', currentVersion: a,
          appId: desktopId, isPackaged: true, env: {}, updater: other });
        desktop.stop();
        check('A recorded', restarted.getState()?.lastApplied?.fromVersion, a);
        check('B recorded', restarted.getState()?.lastApplied?.toVersion, b);
        restarted.stop();
      } finally {
        stop();
        rmSync(userDataDir, { recursive: true, force: true });
      }
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
