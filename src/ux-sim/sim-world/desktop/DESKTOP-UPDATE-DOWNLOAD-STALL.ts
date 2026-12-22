// DESKTOP-UPDATE-DOWNLOAD-STALL — stalled downloads are cancelled by lack of progress, late answers change nothing,
// and Windows never starts the installer without a saved-state path.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { AUTO_UPDATE_STATE_FILE, startDesktopAutoUpdater, windowsUpdateFeed, type DesktopAutoUpdaterHandle } from '../../../../apps/desktop/src/auto-update.js';
import { createUpdatesFeature } from '../../../../apps/desktop/src/features/updates/index.js';
import { type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import { APP_MENU_LAYOUT, buildAppMenuTemplate } from '../../../../apps/desktop/src/shell/app-menu.js';
import { wireSetupUpdate } from '../../../../apps/desktop/src/setup-update.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import type { ElectronMainRuntime } from '../../../../apps/desktop/src/shell/shell.contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const setupHtml = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
const NEW = '0.4.24', OLD = '0.4.23';
const settle = () => Bun.sleep(20);
async function until(done: () => unknown, max = 400): Promise<void> {
  for (let i = 0; i < max && !done(); i += 1) await Bun.sleep(5);
  await settle();
}

interface DownloadBehavior {
  mode: 'stall' | 'rejects-on-cancel' | 'slow-moving' | 'fast';
}

function bootPc(root: string, name: string, opts: {
  platform?: 'win32' | 'darwin';
  lang?: 'en' | 'ko';
  noUserDataDir?: boolean;
  downloadStallMs?: number;
  checkTimeoutMs?: number;
  savedCritical?: boolean;
  behaviors: DownloadBehavior[];
}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const platform = opts.platform ?? 'win32';
  const file = join(dir, `Elanous-${NEW}-setup.exe`);
  writeFileSync(file, 'installer');
  const sha512 = createHash('sha512').update('installer').digest('base64');

  if (opts.savedCritical) writeFileSync(join(dir, AUTO_UPDATE_STATE_FILE), JSON.stringify({
    outcome: 'ready', critical: true, criticalVersion: NEW, consent: null, pendingVersion: NEW, fromVersion: OLD, platform }));
  const world = {
    downloads: 0,
    checks: 0,
    installs: [] as boolean[],
    dialogs: [] as string[],
    cancelledTokens: 0,
    lateFinish: null as null | (() => void),
    lateEvents: null as null | (() => void),
    staged: false,
    setup: opts.savedCritical ? null : { state: 'not-installed', steps: [{ id: 'account', label: 'account', status: 'running' }], finished: false, logLines: 0 } as SetupView | null,
  };

  const updater = Object.assign(new EventEmitter(), {
    autoDownload: true,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    setFeedURL() {},
    configOnDisk: { value: Promise.resolve({ publisherName: 'Publisher', url: windowsUpdateFeed() }) },
    async checkForUpdates(): Promise<unknown> {
      world.checks += 1;
      const behavior = opts.behaviors.shift() ?? { mode: 'fast' };
      updater.emit('update-available', { version: NEW });
      let cancelled = false, onCancel = () => {};
      const cancellationToken = {
        get cancelled() { return cancelled; },
        cancel() {
          if (!cancelled) {
            cancelled = true;
            world.cancelledTokens += 1;
            onCancel();
          }
        },
      };
      world.downloads += 1;
      const downloadPromise = behavior.mode === 'rejects-on-cancel'
        ? new Promise<void>((_, reject) => { onCancel = () => reject(new Error('cancelled')); })
        : (async () => {
        if (behavior.mode === 'stall') {
          await new Promise<void>(resolve => {
            world.lateEvents = () => {
              updater.emit('download-progress', { percent: 50, transferred: 500, total: 1000 });
              updater.emit('update-downloaded', { version: NEW, downloadedFile: file, files: [{ url: `Elanous-${NEW}-setup.exe`, sha512 }] });
              world.staged = updater.autoInstallOnAppQuit;
            };
            world.lateFinish = () => { world.lateEvents!(); resolve(); };
          });
          return;
        }
        if (behavior.mode === 'slow-moving') {
          for (const pct of [25, 50, 75]) {
            await Bun.sleep(30);
            if (cancelled) return;
            updater.emit('download-progress', { percent: pct, transferred: pct * 10, total: 1000 });
          }
          await Bun.sleep(30);
        }
        if (cancelled) return;
        updater.emit('update-downloaded', { version: NEW, downloadedFile: file, files: [{ url: `Elanous-${NEW}-setup.exe`, sha512 }] });
        world.staged = updater.autoInstallOnAppQuit;
        })();
      return { downloadPromise, cancellationToken };
    },
    quitAndInstall(_silent: boolean, restart: boolean) {
      world.installs.push(restart);
    },
  });

  const app = {
    isPackaged: true,
    getPath: () => dir,
    getVersion: () => OLD,
    getLocale: () => (opts.lang === 'ko' ? 'ko-KR' : 'en-US'),
    quit() {},
  };
  const show = async (...args: Array<{ message: string; detail?: string }>) => {
    const box = args.at(-1)!;
    world.dialogs.push([box.message, box.detail].filter(Boolean).join(' | '));
    return { response: 1 };
  };
  const { ctx, registry } = createShellContext({
    platform,
    paths: { distDir: dir, appIconPath: '' },
    electron: { app, dialog: { showMessageBox: show } } as unknown as ElectronMainRuntime,
  });
  ctx.services.rebuildMenu = () => {};

  const page = new JSDOM(setupHtml, {
    url: 'file:///setup.html',
    runScripts: 'dangerously',
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'language', { value: app.getLocale(), configurable: true });
    },
  });
  const paint = () => { page.window.eval(setupUpdate.script()); };
  ctx.state.window = { isDestroyed: () => false, webContents: { getURL: () => 'file:///setup.html' } } as never;
  const setupUpdate = wireSetupUpdate(ctx, () => world.setup, paint);

  let handle!: DesktopAutoUpdaterHandle;
  createUpdatesFeature({
    configure: (() => ({ check: Promise.resolve() })) as never,
    seats: () => [],
    delay(fn, ms) {
      const t = setTimeout(fn, ms);
      (t as { unref?: () => void }).unref?.();
      return () => clearTimeout(t);
    },
    start: options => {
      handle = startDesktopAutoUpdater({
        ...options,
        userDataDir: opts.noUserDataDir ? undefined : options.userDataDir,
        env: {},
        updater: updater as never,
        downloadStallMs: opts.downloadStallMs ?? 80,
        ...(opts.checkTimeoutMs ? { checkTimeoutMs: opts.checkTimeoutMs } : {}),
        ...(opts.savedCritical ? { showInstalling: async () => {} } : {}),
        log() {},
        warn() {},
        ...(platform === 'darwin' ? { feed: 'https://updates.invalid/' } : {}),
        verifySigner: async () => ({ valid: true, publisher: 'Publisher' }),
        setIntervalImpl: () => ({ unref() {} } as unknown as ReturnType<typeof setInterval>),
        clearIntervalImpl() {},
      });
      return handle;
    },
  }).register(ctx);
  for (const ready of registry.ready) ready();

  const element = (id: string) => page.window.document.getElementById(id)!;
  return {
    world,
    get handle() { return handle; },
    line: () => { paint(); return element('update-line').hidden ? null : element('update-text').textContent; },
    /** The real «update-status» slot of the app menu, without the version line. */
    statusLines: () => [...registry.menuSlots].flatMap(([id, slot]) => (id === 'update-status' ? slot([]) : []))
      .map(item => String(item.label ?? '')).filter(label => !label.includes(OLD)),
    async menuCheck() {
      const actions = new Map([...registry.menuActions]);
      const layout = {
        ...APP_MENU_LAYOUT,
        menus: APP_MENU_LAYOUT.menus.filter(m => m.id === 'elanous').map(m => ('items' in m
          ? { ...m, items: m.items.filter(i => i.kind === 'action' && i.action === 'updates.check') }
          : m)),
      };
      const item = buildAppMenuTemplate(layout, actions, new Map(), platform, { locale: app.getLocale() }).template[0]!.submenu![0]!;
      const before = world.dialogs.length;
      item.click!({ checked: false });
      await until(() => world.dialogs.length > before);
    },
    stop() {
      for (const hook of registry.beforeQuit) hook({ preventDefault() {} } as never);
      handle.stop();
      page.window.close();
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-UPDATE-DOWNLOAD-STALL',
  title: 'Stalled downloads cancel by lack of progress, late answers change nothing, slow moving lines finish, and missing userDataDir refuses Windows install',
  async run({ universeRoot, recorder }) {
    const open: Array<{ stop(): void }> = [];
    try {
      // C1 + E2: Download stalls -> cancelled -> late answer ignored -> Check for Updates starts a new download that finishes.
      for (const platform of ['win32', 'darwin'] as const) {
        const pc = bootPc(universeRoot, `stall-${platform}`, {
          platform,
          lang: platform === 'win32' ? 'en' : 'ko',
          downloadStallMs: 70,
          behaviors: [{ mode: 'stall' }, { mode: 'fast' }],
        });
        open.push(pc);

        await until(() => pc.handle.getCheckStatus() !== null);
        const stalledStatus = pc.handle.getCheckStatus();
        assert.equal(stalledStatus?.ok, false, `${platform}: stalled check must fail`);
        assert.equal(worldKind(stalledStatus), 'download-stalled', `${platform}: kind must be download-stalled`);
        assert.equal(pc.world.cancelledTokens, 1, `${platform}: CancellationToken must be cancelled`);
        assert.equal(pc.handle.getOffer(), null, `${platform}: offer cleared after stall`);

        assert.deepEqual(pc.statusLines(), [platform === 'win32' ? 'Update download stalled · Try again' : '업데이트 내려받기가 멈췄습니다 · 다시 시도']);

        // E2: Late answer from the cancelled download must change neither state nor screen.
        pc.world.lateFinish?.();
        await settle();
        assert.equal(pc.handle.getOffer(), null, `${platform}: late answer must not set offer`);
        assert.equal(pc.handle.getState()?.pendingVersion, null, `${platform}: late answer must not set pendingVersion`);
        assert.equal(pc.handle.getState()?.outcome, 'download-stalled', `${platform}: late answer must not overwrite outcome`);
        assert.equal(pc.line(), null, `${platform}: late answer must not change setup screen`);
        assert.equal(pc.handle.applyOnQuit({ preventDefault() {} }), false, `${platform}: late answer must not enable applyOnQuit`);

        // Clicking Check for Updates again starts a new download that finishes.
        await pc.menuCheck();
        assert.equal(pc.world.checks, 2, `${platform}: second check must start`);
        assert.deepEqual(pc.handle.getOffer(), { version: NEW, state: 'ready' });
        recorder.event('stall.recovered', { platform, checks: pc.world.checks });
      }

      // E1: A slow download that keeps emitting progress is NOT cut even though total time > downloadStallMs.
      const slowPc = bootPc(universeRoot, 'slow-moving', {
        platform: 'win32',
        downloadStallMs: 70,
        behaviors: [{ mode: 'slow-moving' }],
      });
      open.push(slowPc);
      await until(() => slowPc.handle.getCheckStatus() !== null);
      assert.equal(slowPc.handle.getCheckStatus()?.ok, true, 'slow moving download must succeed');
      assert.equal(slowPc.world.cancelledTokens, 0, 'slow moving download must not be cancelled');
      assert.deepEqual(slowPc.handle.getOffer(), { version: NEW, state: 'ready' });
      recorder.event('slow.finished', { checks: slowPc.world.checks });

      // The updater rejects the download the moment it is cancelled: the reason shown is still the stall.
      const quick = bootPc(universeRoot, 'rejects-on-cancel', { downloadStallMs: 70, behaviors: [{ mode: 'rejects-on-cancel' }] });
      open.push(quick);
      await until(() => quick.handle.getCheckStatus() !== null);
      assert.deepEqual([worldKind(quick.handle.getCheckStatus()), quick.handle.getState()?.outcome], ['download-stalled', 'download-stalled']);

      // Asked again while the cancelled download is still alive: the next download starts only after it ends, so its late
      // events can neither feed the new timer nor be taken for the new file.
      const two = bootPc(universeRoot, 'still-alive', { downloadStallMs: 70, behaviors: [{ mode: 'stall' }, { mode: 'stall' }] });
      open.push(two);
      await until(() => two.handle.getCheckStatus() !== null);
      const oldEnds = two.world.lateFinish!, asked = two.menuCheck();
      await Bun.sleep(40);
      assert.equal(two.world.downloads, 1, 'no second download beside a living one');
      oldEnds();
      await until(() => two.world.downloads === 2);
      assert.equal(two.handle.getState()?.pendingVersion, null, 'the old file is not staged');
      await asked;
      await until(() => two.world.cancelledTokens === 2);
      assert.equal(worldKind(two.handle.getCheckStatus()), 'download-stalled', 'the second download has its own stall timer');
      recorder.event('one-download-at-a-time', { downloads: two.world.downloads });

      // The cancelled download never ends: asking again starts no other download (the updater would hand the dead one back), and
      // what the old one still sends during the question stages nothing. Once it ends, the next question downloads and is ready.
      const dead = bootPc(universeRoot, 'never-ends', { downloadStallMs: 70, behaviors: [{ mode: 'stall' }, { mode: 'fast' }] });
      open.push(dead);
      await until(() => dead.handle.getCheckStatus() !== null);
      const again = dead.menuCheck();
      await Bun.sleep(20);
      dead.world.lateEvents!();
      await again;
      assert.equal(dead.world.downloads, 1, 'no download was started beside one that never ended');
      assert.equal(worldKind(dead.handle.getCheckStatus()), 'download-stalled');
      dead.world.lateEvents!();
      await settle();
      assert.deepEqual([dead.handle.getOffer(), dead.handle.getState()?.pendingVersion, dead.world.staged], [null, null, false], 'the late events staged nothing');
      dead.world.lateFinish!();
      await settle();
      await dead.menuCheck();
      assert.deepEqual([dead.world.downloads, dead.handle.getOffer()], [2, { version: NEW, state: 'ready' }]);
      recorder.event('dead-download.not-joined', { downloads: dead.world.downloads });

      // An important update being restored: a moving download longer than the check limit finishes; a silent one is cancelled.
      const important = (name: string, mode: DownloadBehavior['mode']) => {
        const pc = bootPc(universeRoot, name, { savedCritical: true, checkTimeoutMs: 60, downloadStallMs: 70, behaviors: [{ mode }] });
        open.push(pc);
        return pc;
      };
      const moving = important('important-moving', 'slow-moving');
      await until(() => moving.world.installs.length > 0 || moving.handle.getCheckStatus()?.ok === false);
      assert.deepEqual([moving.world.installs.length, moving.world.cancelledTokens], [1, 0], JSON.stringify(moving.handle.getCheckStatus()));
      const silent = important('important-silent', 'stall');
      await until(() => silent.handle.getCheckStatus() !== null);
      assert.deepEqual([worldKind(silent.handle.getCheckStatus()), silent.world.cancelledTokens, silent.world.installs.length], ['download-stalled', 1, 0]);
      recorder.event('important.bounded-by-progress', { installs: moving.world.installs.length });

      // C2: Missing userDataDir on Windows refuses install with a plain sentence.
      const noDirPc = bootPc(universeRoot, 'no-userdata', {
        platform: 'win32',
        lang: 'ko',
        noUserDataDir: true,
        behaviors: [{ mode: 'fast' }],
      });
      open.push(noDirPc);
      await until(() => noDirPc.handle.getCheckStatus() !== null);
      assert.equal(noDirPc.handle.getCheckStatus()?.ok, false);
      assert.equal(noDirPc.world.installs.length, 0, 'installer must not start without userDataDir');
      assert.equal(noDirPc.handle.applyOnRestart(), false, 'applyOnRestart must refuse without userDataDir');
      assert.equal(noDirPc.world.installs.length, 0);
      await noDirPc.menuCheck();
      assert.equal(noDirPc.world.installs.length, 0);
      assert.match(noDirPc.world.dialogs.at(-1) ?? '', /저장할 경로|path to save/);
      recorder.event('missing-userdata.refused', { installs: noDirPc.world.installs.length });

      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? String(error) : String(error));
    } finally {
      for (const p of open) p.stop();
    }
  },
}];

function worldKind(status: ReturnType<DesktopAutoUpdaterHandle['getCheckStatus']>): string | null {
  return status && !status.ok ? status.kind : null;
}
