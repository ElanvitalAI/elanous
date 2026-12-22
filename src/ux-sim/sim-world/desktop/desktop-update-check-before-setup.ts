// DESKTOP-UPDATE-CHECK-BEFORE-SETUP — a PC that never gets through first setup still learns about a new version and can install it.
// Real: the updater, the updates feature, the menu layout, setup.html (jsdom), the setup action parser. Fake: electron, the feed, the signer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { client, startDesktopAutoUpdater, windowsUpdateFeed, type DesktopAutoUpdaterHandle } from '../../../../apps/desktop/src/auto-update.js';
import { createUpdatesFeature } from '../../../../apps/desktop/src/features/updates/index.js';
import { parseSetupAction, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import { APP_MENU_LAYOUT, buildAppMenuTemplate } from '../../../../apps/desktop/src/shell/app-menu.js';
import { wireSetupUpdate } from '../../../../apps/desktop/src/setup-update.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import type { ElectronMainRuntime } from '../../../../apps/desktop/src/shell/shell.contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const setupHtml = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
const NEW = '0.4.24', OLD = '0.4.23';
const settle = () => Bun.sleep(20);
/** The updater hashes a real file: wait for the outcome, not for a fixed time. */
async function until(done: () => unknown): Promise<void> {
  for (let i = 0; i < 1000 && !done(); i += 1) await Bun.sleep(5);
  await settle();
}
const view = (id: 'install' | 'account' | 'brain', extra: Partial<SetupView> = {}): SetupView => ({
  state: 'not-installed', steps: [{ id, label: id, status: 'running' }], finished: false, logLines: 0, ...extra,
});
const asking = view('account', { account: { phase: 'ask' } });

interface Pc { feed?: 'new' | 'same' | 'offline'; lang?: 'ko' | 'en'; signer?: string; automatic?: boolean; slow?: boolean; platform?: 'win32' | 'darwin'; finished?: boolean; unknown?: boolean }
function pc(root: string, name: string, o: Pc = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  if (o.automatic === false) writeFileSync(join(dir, 'menu.json'), JSON.stringify({ automaticUpdates: false }));
  const platform = o.platform ?? 'win32';
  const file = join(dir, `Elanous-${NEW}-setup.exe`);
  writeFileSync(file, 'installer');
  const sha512 = createHash('sha512').update('installer').digest('base64');
  const world = { feed: o.feed ?? 'new', signer: o.signer ?? 'Publisher', answer: 1, setup: asking as SetupView | null, staged: false, checks: 0, installs: [] as boolean[],
    dialogs: [] as string[], timers: new Map<() => void, number>(), finishDownload: () => {} };
  const slow = new Promise<void>(resolve => { world.finishDownload = resolve; });
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false, setFeedURL() {},
    configOnDisk: { value: Promise.resolve({ publisherName: 'Publisher', url: windowsUpdateFeed() }) },
    async checkForUpdates(): Promise<unknown> {
      world.checks += 1;
      if (world.feed === 'offline') throw new Error('net::ERR_INTERNET_DISCONNECTED');
      if (world.feed === 'same') return null;
      updater.emit('update-available', { version: NEW });
      return updater.autoDownload ? { downloadPromise: updater.downloadUpdate() } : null;
    },
    async downloadUpdate(): Promise<void> {
      if (o.slow) await slow;
      updater.emit('update-downloaded', { version: NEW, downloadedFile: file, files: [{ url: `Elanous-${NEW}-setup.exe`, sha512 }] });
      world.staged = updater.autoInstallOnAppQuit; // MacUpdater: true = the system installs it when the app ends
    },
    quitAndInstall(_silent: boolean, restart: boolean) { world.installs.push(restart); },
  });
  const app = { isPackaged: true, getPath: () => dir, getVersion: () => OLD, getLocale: () => (o.lang === 'en' ? 'en-US' : 'ko-KR'), quit() {} };
  const show = async (...args: Array<{ message: string; detail?: string }>) => {
    const box = args.at(-1)!;
    world.dialogs.push([box.message, box.detail].filter(Boolean).join(' | '));
    return { response: world.answer };
  };
  const { ctx, registry } = createShellContext({ platform, paths: { distDir: dir, appIconPath: '' },
    electron: { app, dialog: { showMessageBox: show } } as unknown as ElectronMainRuntime });
  ctx.services.rebuildMenu = () => {};
  // The setup page and its shell side: the wiring main.ts uses.
  const page = new JSDOM(setupHtml, { url: 'file:///setup.html', runScripts: 'dangerously', beforeParse(window) {
    Object.defineProperty(window.navigator, 'language', { value: app.getLocale(), configurable: true });
    window.open = (url) => { if (parseSetupAction(String(url))?.action === 'update-install') setupUpdate.install(); return null; };
  } });
  const paint = () => { page.window.eval(setupUpdate.script()); };
  ctx.state.window = { isDestroyed: () => false, webContents: { getURL: () => 'file:///setup.html' } } as never;
  const setupUpdate = wireSetupUpdate(ctx, () => world.setup, paint);
  const openApp = () => { world.setup = null; ctx.state.activeBaseUrl = 'http://127.0.0.1:1';
    ctx.services.isAppUrl = () => true;
    ctx.state.window = { isDestroyed: () => false, webContents: { getURL: () => 'http://127.0.0.1:1', executeJavaScript: async () => false } } as never; };
  if (o.finished) openApp();
  if (o.unknown) world.setup = null; // the app starts, its page is not open yet
  let handle!: DesktopAutoUpdaterHandle, interval!: () => void;
  createUpdatesFeature({
    configure: (() => ({ check: Promise.resolve() })) as never, seats: () => [],
    delay(fn, ms) { world.timers.set(fn, ms); return () => world.timers.delete(fn); },
    start: options => handle = startDesktopAutoUpdater({ ...options, env: {}, updater: updater as never, log() {}, warn() {},
      ...(platform === 'darwin' ? { feed: 'https://updates.invalid/' } : {}),
      verifySigner: async () => ({ valid: true, publisher: world.signer }),
      setIntervalImpl: fn => { interval = fn; return {} as never; }, clearIntervalImpl() {} }),
  }).register(ctx);
  for (const ready of registry.ready) ready();
  const element = (id: string) => page.window.document.getElementById(id)!;
  return {
    world, openApp, get handle() { return handle; }, paint, interval: () => interval(),
    line: () => { paint(); return element('update-line').hidden ? null : element('update-text').textContent; },
    button: () => (element('update-install').hidden ? null : element('update-install')),
    async fire(ms: number) { for (const [fn, delay] of [...world.timers]) if (delay === ms && world.timers.delete(fn)) fn(); await settle(); },
    async menuCheck() {
      const actions = new Map([...registry.menuActions]);
      const layout = { ...APP_MENU_LAYOUT, menus: APP_MENU_LAYOUT.menus.filter(m => m.id === 'elanous').map(m => ('items' in m
        ? { ...m, items: m.items.filter(i => i.kind === 'action' && i.action === 'updates.check') } : m)) };
      const item = buildAppMenuTemplate(layout, actions, new Map(), platform, { locale: app.getLocale() }).template[0]!.submenu![0]!;
      const before = world.dialogs.length;
      item.click!({ checked: false });
      await until(() => world.dialogs.length > before || (o.slow && [...world.timers.values()].includes(client.asked)));
      return item.label;
    },
    stop() { handle.stop(); page.window.close(); },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-UPDATE-CHECK-BEFORE-SETUP',
  title: 'A PC stuck in first setup finds a new version, can ask for it from the menu, and never installs over a running step',
  async run({ universeRoot, recorder }) {
    const open: Array<{ stop(): void }> = [];
    const boot = async (name: string, o?: Pc) => { const p = pc(universeRoot, name, o); open.push(p);
      await until(() => p.handle.getState()?.lastCheck || (o?.slow && p.line())); return p;  };
    try {
      for (const platform of ['win32', 'darwin'] as const) {
        const stuck = await boot('stuck-' + platform, { platform });
        assert.equal(stuck.world.checks, 1);
        assert.equal(stuck.line(), `새 버전(${NEW})이 준비됐어요.`);
        await stuck.fire(client.busy);
        assert.deepEqual(stuck.world.dialogs, [], 'no modal over the setup screen');
        stuck.world.setup = view('install');
        assert.match(stuck.line()!, /지금 단계가 끝나면/);
        assert.equal(stuck.button(), null);
        assert.equal(await stuck.handle.installNow(), false);
        assert.deepEqual(stuck.world.installs, [], 'held while a step runs');
        assert.equal(stuck.world.staged, false, 'quitting during setup installs nothing by itself');
        assert.equal(stuck.handle.applyOnQuit({ preventDefault() {} }), false);
        // «Connect your AI»: the list waits for the person; reading it, checking a sign-in or restarting after Continue is work.
        const list = { rows: [], code: { connected: false, where: '' }, found: 0, continueTo: 'ready' } as unknown as NonNullable<SetupView['aiList']>;
        for (const [extra, waits] of [[{ aiList: list }, true], [{ aiList: { ...list, busy: 'codex' } }, false], [{}, false]] as const) {
          stuck.world.setup = view('brain', extra);
          stuck.line();
          assert.equal(stuck.button() !== null, waits, JSON.stringify(extra));
        }
        stuck.world.setup = asking;
        stuck.line();
        stuck.button()!.click();
        await until(() => stuck.world.installs.length);
        assert.deepEqual(stuck.world.installs, [true]);
        recorder.event('update.stuck', { platform, installs: stuck.world.installs });
      }

      const usual = await boot('setup-done', { platform: 'darwin', finished: true });
      assert.equal(usual.world.staged, true, 'after setup a Mac installs at quit as before');
      // The download was ready before anyone knew whether setup is needed: not handed over until the app is open and the person said «later».
      const early = await boot('ready-before-setup-known', { platform: 'darwin', unknown: true });
      assert.equal(early.world.staged, false);
      early.world.setup = view('install');
      assert.equal(early.handle.applyOnQuit({ preventDefault() {} }), false, 'a step that starts after the download is not cut off');
      early.openApp();
      await early.fire(client.busy);
      await until(() => early.world.staged);
      assert.equal(early.world.dialogs.length, 1);
      assert.equal(early.world.staged, true);

      const silent = await boot('silent', { feed: 'offline' });
      assert.equal(silent.line(), null);
      assert.deepEqual(silent.world.dialogs, [], 'a failed automatic check says nothing');
      assert.equal(await silent.menuCheck(), '업데이트 확인…');
      assert.match(silent.world.dialogs[0]!, /^업데이트하지 못했습니다\. \| .*인터넷 연결을 확인/);
      silent.world.feed = 'same';
      await silent.menuCheck();
      assert.equal(silent.world.dialogs[1], `최신 버전입니다 (Elanous ${OLD}).`);
      silent.world.feed = 'new';
      silent.world.answer = 0;
      await silent.menuCheck();
      assert.match(silent.world.dialogs[2]!, /설치할 준비가 됐습니다/);
      await until(() => silent.world.installs.length);
      assert.equal(silent.world.dialogs.length, 3, 'one answer, not two');
      assert.deepEqual(silent.world.installs, [true]);

      const held = await boot('held', { lang: 'en' });
      held.world.setup = view('install');
      assert.equal(await held.menuCheck(), 'Check for Updates…');
      assert.match(held.world.dialogs[0]!, /when that step finishes/);
      assert.deepEqual(held.world.installs, []);

      const slow = await boot('slow', { slow: true, lang: 'en' });
      assert.match(slow.line()!, /is downloading/);
      await slow.menuCheck();
      await slow.fire(client.asked);
      assert.match(slow.world.dialogs[0]!, /will tell you when it is ready/);
      slow.world.finishDownload();
      await until(() => /is ready/.test(slow.line() ?? ''));
      assert.match(slow.line()!, /is ready/);

      const forged = await boot('forged', { signer: 'Someone else' });
      assert.equal(forged.line(), null);
      await forged.menuCheck();
      assert.match(forged.world.dialogs[0]!, /서명 확인을 통과하지 못해/);
      const swapped = await boot('swapped');
      swapped.world.signer = 'Someone else'; // the file on disk changed after the first check
      swapped.line();
      swapped.button()!.click();
      await until(() => /못했어요/.test(swapped.line() ?? ''));
      assert.match(swapped.line()!, /설치하지 못했어요/);
      assert.deepEqual([...forged.world.installs, ...swapped.world.installs], []);

      const manual = await boot('manual', { automatic: false });
      assert.equal(manual.line(), `새 버전(${NEW})이 나왔어요.`);
      assert.deepEqual(manual.world.installs, []);
      manual.button()!.click();
      await until(() => manual.world.installs.length);
      assert.deepEqual(manual.world.installs, [true]);
      recorder.event('update.answers', { silent: silent.world.dialogs, held: held.world.dialogs, slow: slow.world.dialogs, forged: forged.world.dialogs });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? String(error) : String(error));
    } finally { for (const p of open) p.stop(); }
  },
}];
