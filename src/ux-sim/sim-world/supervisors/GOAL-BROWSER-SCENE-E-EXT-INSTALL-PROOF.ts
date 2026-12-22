// Scene E: real menu → store install → permission table → popup tab.
// Network and Electron are synthetic devices; CRX parsing, unzip, persistence and menu wiring are real.
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { firstAllowedExtension } from '../../../../apps/desktop/src/browser-extensions.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { LoadedExtension, PaneSession } from '../../../../apps/desktop/src/browser-pane-types.js';
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig } from '../desktop/fake-desktop-browser.js';

/** Valid stored ZIP so the production unzip seam runs, including CRC validation. */
function packageOf(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), filename = Buffer.from(name);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, filename, data); centrals.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  // Synthetic CRX3 envelope; this is not publisher-signature verification evidence.
  const header = Buffer.from([67, 114, 50, 52, 3, 0, 0, 0, 4, 0, 0, 0, 1, 2, 3, 4]);
  return Buffer.concat([header, ...locals, directory, end]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['confirm', 'cancel', 'error'] as const).map((decision) => ({
  id: `GOAL-BROWSER-SCENE-E-EXT-INSTALL-PROOF${decision === 'confirm' ? '' : `-${decision.toUpperCase()}-RETRY`}`,
  title: 'Scene E: one store click, install within 30 seconds, permissions and one popup action',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean, observed?: unknown) => {
      ctx.recorder.event('desktop.check', { name, pass, observed });
      if (!pass) failures.push(name);
    };
    const policy = desktopBrowserPolicy();
    const allowed = firstAllowedExtension(policy.extensions);
    const home = join(ctx.universeRoot, 'scene-e-home');
    let reviews = 0;
    let approve!: () => void;
    let reviewReady!: () => void;
    let ready = new Promise<void>((resolve) => { reviewReady = resolve; });
    const r = rig(home, { showMessageBox: async (_window, options) => {
      reviews++;
      check('review shows the requested permissions', options.message === `Review permissions for ${manifest.name}`
        && manifest.permissions.every((permission) => options.detail?.includes(permission))
        && options.buttons[1] === 'Install Extension' && options.cancelId === 0);
      check('review precedes loading and persistence', ![...loaded.values()].some((entry) => entry.id === allowed.id)
        && r.pane['extensionList']().list().length === 0);
      if (reviews === 1 && decision !== 'confirm') {
        if (decision === 'error') throw new Error('synthetic review device unavailable');
        return { response: 0 };
      }
      const response = new Promise<{ response: number }>((resolve) => { approve = () => resolve({ response: 1 }); });
      reviewReady();
      return response;
    } });
    const loaded = new Map<string, LoadedExtension>();
    const popup = 'popup.html';
    const page = '<!doctype html><title>Scene E</title><p>Extension ready</p>';
    const manifest = { manifest_version: 3, name: 'Scene E Helper', version: '1.0',
      permissions: ['declarativeNetRequest', 'storage', 'sidePanel', 'nativeMessaging'], action: { default_popup: popup } };
    const bytes = packageOf({ 'manifest.json': JSON.stringify(manifest), [popup]: page });
    (r.session as unknown as { extensions: PaneSession['extensions'] }).extensions = {
      async loadExtension(path) {
        const m = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8'));
        const ext = { id: m.name === manifest.name ? allowed.id : 'builtin', name: m.name, version: m.version, path };
        loaded.set(path, ext);
        return ext;
      },
      removeExtension(id) { for (const [path, ext] of loaded) if (ext.id === id) loaded.delete(path); },
    };
    const urls: string[] = [];
    r.pane['download'] = async (url) => { urls.push(url); return bytes; };
    try {
      r.pane.openForPerson(`https://${policy.extensions.storeHosts[0]}/detail/scene-e/${allowed.id}`);
      await new Promise<void>((resolve) => setImmediate(resolve));
      let completion: ReturnType<typeof r.pane.installFromStore> | undefined;
      const install = r.pane.installFromStore.bind(r.pane);
      r.pane.installFromStore = (id) => { completion = install(id); return completion; };
      const offer = r.pane.extensionsMenuTemplate().find((row) => row.label === 'Add This Extension from the Chrome Web Store');
      if (decision !== 'confirm') {
        offer?.click?.();
        const refused = await completion;
        check('review refusal leaves no extension or staged copy', refused?.ok === false
          && refused.note.includes(decision === 'cancel' ? 'cancelled' : 'nothing was added')
          && r.pane['extensionList']().list().length === 0
          && ![...loaded.values()].some((entry) => entry.id === allowed.id)
          && readdirSync(join(home, '.elanous', 'desktop', policy.extensions.storeDir)).length === 0);
        ready = new Promise<void>((resolve) => { reviewReady = resolve; });
        urls.length = 0;
      }
      const started = performance.now();
      offer?.click?.(); // The person's single install click, through the production menu callback.
      // Race completion so a removed review gate fails rather than hanging the scene.
      await Promise.race([ready, completion]);
      check('install awaits explicit permission approval', typeof approve === 'function');
      approve?.(); // The install interaction includes approval of the reviewed permissions.
      const result = await completion;
      check('one review per install attempt', reviews === (decision === 'confirm' ? 1 : 2));
      const elapsedMs = performance.now() - started;
      check('one click installs within 30 seconds', result?.ok === true && urls.length === 1 && elapsedMs <= 30_000, { result, elapsedMs });
      check('store request uses the policy id', urls[0]?.includes(`id%3D${allowed.id}`) === true);
      const saved = r.pane['extensionList']().list().find((entry) => entry.storeId === allowed.id);
      check('installation is persisted and loaded', !!saved && saved.source === 'store' && saved.enabled && loaded.has(saved.path));
      check('toolbar reports the install result', lastToolbarState(r, 'note') === result?.note && result?.ok === true);
      const rows = r.pane.extensionsMenuTemplate().find((row) => row.label === `${manifest.name} ${manifest.version}`)?.submenu;
      check('permission table shows supported, bridged and unsupported',
        ['storage — works', `sidePanel — ${policy.extensions.bridgeNotes.sidePanel}`, 'nativeMessaging — not available here']
          .every((label) => rows?.some((row) => row.label === label)));
      const before = r.views.length;
      rows?.find((row) => row.label === 'Open Extension')?.click?.();
      const opened = r.views.slice(before).flatMap((view) => view.webContents.loads);
      check('one action opens the installed popup', opened.length === 1 && opened[0] === `chrome-extension://${allowed.id}/${popup}`
        && !!saved && readFileSync(join(saved.path, popup), 'utf8') === page, opened);
      if (saved) {
        await r.pane.setExtensionEnabled(saved.path, false);
        check('disabled extensions offer no popup action', !r.pane.extensionsMenuTemplate()
          .find((row) => row.label?.startsWith(manifest.name))?.submenu?.some((row) => row.label === 'Open Extension'));
      }
      ctx.recorder.event('scene-e.boundary', { timing: 'synthetic download and Electron; real filesystem/unzip',
        action: 'open installed popup tab', processLifecycle: 'n/a: no process lifecycle change' });
      return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
    } finally {
      for (const window of r.windows) window.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
}));
