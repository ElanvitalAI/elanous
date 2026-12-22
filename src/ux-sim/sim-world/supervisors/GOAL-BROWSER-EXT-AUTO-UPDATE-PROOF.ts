import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExtensionList } from '../../../../apps/desktop/src/browser-extensions.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { stopExtensionUpdates } from '../../../../apps/desktop/src/browser-extension-updates.js';
import { rig } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-EXT-AUTO-UPDATE-PROOF',
  title: 'Startup and daily extension checks replace a newer package and retain the previous version on failure',
  async run(ctx) {
    const policy = desktopBrowserPolicy().extensions;
    const home = join(ctx.universeRoot, 'extension-update-home');
    const path = join(home, '.elanous', 'desktop', policy.storeDir, 'installed');
    const manifest = (version: string) => JSON.stringify({ name: 'Update fixture', version, manifest_version: 3 });
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'manifest.json'), manifest('1.0'));
    const list = () => ExtensionList.at(home, policy, 'default');
    list().put({ path, name: 'Update fixture', version: '1.0', source: 'store', storeId: policy.allow[0]!.id, enabled: true, at: 0 });
    const r = rig(home);
    const live = new Map<string, string>();
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    let version = '2.0', corrupt = false, rejectLoad = false, downloads = 0;
    const api = {
      async loadExtension(folder: string) {
        const m = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
        if (rejectLoad && m.version === '3.0') throw new Error('Synthetic Electron load failure');
        live.set(folder, m.version);
        return { id: folder, name: m.name, version: m.version, path: folder };
      },
      removeExtension(id: string) { live.delete(id); },
    };
    Object.assign(r.session, { extensions: api });
    // Synthetic transport supplies a CRX3 containing an empty ZIP; extraction is the filesystem seam.
    const zip = Buffer.alloc(22); zip.writeUInt32LE(0x06054b50);
    const header = Buffer.alloc(12); header.write('Cr24'); header.writeUInt32LE(3, 4);
    Object.assign(r.pane, {
      builtinExtensionPath: () => null,
      download: async (url: string) => {
        downloads++;
        check('download uses policy update2 URL', url === policy.storeCrxUrl.replace('{id}', policy.allow[0]!.id).replace('{version}', policy.chromeVersion));
        return corrupt ? new Uint8Array([0]) : Buffer.concat([header, zip]);
      },
      unzip: async (_zip: string, dest: string) => { writeFileSync(join(dest, 'manifest.json'), manifest(version)); },
    });
    const interval = globalThis.setInterval;
    let daily: (() => void) | undefined;
    let cadence = 0;
    globalThis.setInterval = ((fn: () => void, ms: number) => {
      if (ms !== policy.updateIntervalMs) return interval(fn, ms);
      daily = fn; cadence = ms;
      return interval(() => {}, 2_147_483_647);
    }) as typeof setInterval;
    const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
    try {
      await r.pane.startBridge();
      await flush();
      check('startup replaces and persists newer version at stable path', list().list().length === 1 && list().find(path)?.version === '2.0' && live.get(path) === '2.0');
      check('one startup download and policy daily schedule', downloads === 1 && cadence === policy.updateIntervalMs && cadence === 86_400_000);
      corrupt = true;
      daily?.(); await flush();
      check('broken CRX leaves previous version loaded and persisted', downloads === 2 && live.get(path) === '2.0' && list().find(path)?.version === '2.0');
      corrupt = false; version = '3.0'; rejectLoad = true;
      daily?.(); await flush();
      check('Electron failure restores previous files, load and list', live.get(path) === '2.0' && list().find(path)?.version === '2.0' && JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')).version === '2.0');
      rejectLoad = false;
      const originalList = r.pane['extensionList'].bind(r.pane);
      Object.assign(r.pane, { extensionList: () => {
        const entries = originalList();
        entries.put = () => false;
        return entries;
      } });
      daily?.(); await flush();
      check('save failure restores previous files and running extension', live.get(path) === '2.0' && list().find(path)?.version === '2.0' && JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')).version === '2.0');
      Object.assign(r.pane, { extensionList: originalList });
      version = '1.0';
      daily?.(); await flush();
      check('older store response cannot downgrade', live.get(path) === '2.0' && list().find(path)?.version === '2.0');
      list().setEnabled(path, false);
      const before = downloads;
      daily?.(); await flush();
      check('disabled extensions are skipped', downloads === before);
      ctx.recorder.event('proc-lifecycle', { setsid: 'n/a', doubleFork: 'n/a', syncBusy: 'n/a', reaper: 'n/a', windows: 'n/a', inheritedFd: 'n/a', reason: 'Uses the existing unzip seam; no new process lifecycle.' });
    } finally { r.pane.stopBridge(); stopExtensionUpdates(r.pane); globalThis.setInterval = interval; }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
