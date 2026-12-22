// Real BrowserPane entry points; only network and Electron devices are synthetic.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExtensionList } from '../../../../apps/desktop/src/browser-extensions.js';
import { loadExtensions } from '../../../../apps/desktop/src/browser-pane-extensions.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { rig } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-BROWSER-EXT-ALLOW-BLOCK-LIST-PROOF', 'Blocked store id is refused before download', 'store'],
  ['BROWSER-EXT-BLOCK-OVERLAP-CONCURRENT', 'Deny wins over a stale allow list under concurrent requests', 'concurrent'],
  ['BROWSER-EXT-BLOCK-DIRECT-FOLDER', 'Direct folder entry cannot install a blocked store id', 'folder'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title, mode]) => ({
  id, title,
  async run(ctx) {
    const home = join(ctx.universeRoot, id);
    // Main's extension install confirmation dialog: the person approves (button 1) in this synthetic scene.
    const r = rig(home, { showMessageBox: async () => ({ response: 1 }) });
    const base = desktopBrowserPolicy();
    const blocked = base.extensions.block[0]!;
    const permitted = base.extensions.allow[0]!;
    const extensions = {
      ...base.extensions,
      allow: mode === 'store' ? base.extensions.allow : [
        { id: blocked, name: 'Blocked fixture', rank: 1 },
        { ...permitted, rank: 2 },
      ],
    };
    // Synthetic policy conflict at the real pane's policy seam, never a replacement verdict.
    Object.assign(r.pane, { policy: { ...base, extensions } });
    let downloads = 0;
    const loaded: string[] = [];
    Object.assign(r.session, { extensions: {
      async loadExtension(path: string) {
        const { name } = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8'));
        loaded.push(path);
        return { id: permitted.id, name, path };
      },
      removeExtension() {},
    } });
    Object.assign(r.pane, { download: async () => { downloads++; return new Uint8Array(); } });
    await loadExtensions.call(r.pane, r.session);
    loaded.length = 0;
    const folder = join(home, 'input');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Policy fixture', version: '1.0' }));
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('extension.policy.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const results = mode === 'folder'
      ? [await r.pane.installExtensionFolder(folder, 'store', blocked)]
      : await Promise.all((mode === 'concurrent' ? [blocked, blocked] : [blocked]).map((key) => r.pane.installFromStore(key)));
    check('blocked refusal is explicit', results.every((v) => !v.ok && v.note === 'That extension is blocked by policy'));
    check('no download, load, or persisted list', downloads === 0 && loaded.length === 0 && !existsSync(ExtensionList.at(home, extensions, 'default').path));
    check('no blocked recommendation', !r.pane.extensionsMenuTemplate().some((row) => row.label?.includes('Blocked fixture')));
    const allowed = await r.pane.installExtensionFolder(folder, 'store', permitted.id);
    check('allowed control really loads and persists', allowed.ok && loaded.length === 1 && ExtensionList.at(home, extensions, 'default').list().some((row) => row.storeId === permitted.id));
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
