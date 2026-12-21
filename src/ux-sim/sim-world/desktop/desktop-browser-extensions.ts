// ELANOUS-BROWSER-EXTENSIONS (대표 12-06 20:4x «엘라누스 브라우저에 크롬 확장을 설치할 수 있게») — sim scene over the REAL BrowserPane
// with the fake desktop devices and a fake Electron extension API (session.extensions).
// Done-when: The Elanous extension (apps/browser-extension) loads in the browser session; the 🧩 menu shows what each permission
//            does here (works · Elanous does it · not available) and opens its side panel as a tab.
// Done-when: An unpacked folder, a .crx package and the Chrome Web Store page the person is on install an extension (listed per
//            profile, loaded at once); a folder without a valid manifest and a non-CRX file are refused.
// Done-when: Turn off / on / remove unload and load it; after a restart only the extensions that are on load again.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crxToZip, storeIdOf } from '../../../../apps/desktop/src/browser-extensions.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { MenuItem } from '../../../../apps/desktop/src/browser-pane.js';
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig, type Rig } from './fake-desktop-browser.js';

function fakeExtensions(r: Rig) {
  const loaded = new Map<string, { id: string; name: string; version: string; path: string }>();
  const log: string[] = [];
  let n = 0;
  (r.session as unknown as { extensions: unknown }).extensions = {
    async loadExtension(path: string) {
      const m = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')) as { name: string; version: string };
      const ext = { id: `ext${++n}`.padEnd(32, 'a'), name: m.name, version: m.version, path };
      loaded.set(ext.id, ext);
      log.push(`load ${m.name}`);
      return ext;
    },
    removeExtension(id: string) { log.push(`remove ${loaded.get(id)?.name}`); loaded.delete(id); },
  };
  return { loaded, log, names: () => [...loaded.values()].map((e) => e.name).sort() };
}
const extFolder = (root: string, name: string, manifest: Record<string, unknown>) => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
};
const label = (rows: MenuItem[] | undefined, start: string) => rows?.find((m) => m.label?.startsWith(start));
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A small stored (uncompressed) zip; `claim` overrides the unpacked size the central directory states (a zip bomb). */
function makeZip(files: Record<string, string>, claim?: number): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(claim ?? data.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
const crxOf = (zip: Buffer) => Buffer.concat([Buffer.from('Cr24', 'latin1'), Buffer.from([3, 0, 0, 0, 4, 0, 0, 0]), Buffer.from([1, 2, 3, 4]), zip]);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-EXTENSIONS',
  title: 'Chrome extensions in the built-in browser — the Elanous extension built in, the person adds their own per profile',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = desktopBrowserPolicy();
    const home = join(ctx.universeRoot, 'home-ext');
    const src = mkdtempSync(join(ctx.universeRoot, 'ext-src-'));
    const r = rig(home);
    const ext = fakeExtensions(r);
    r.pane.openForPerson('https://docs.example/');
    await tick();
    check('the Elanous extension loads with the browser', ext.names(), ['Elanous']);
    const builtinRow = label(r.pane.extensionsMenuTemplate(), 'Elanous (built in)');
    const perms = builtinRow?.submenu?.map((m) => m.label).filter((l): l is string => !!l && l.includes(' — ')) ?? [];
    check('the menu says what each of its permissions does here', perms, [
      'debugger — Elanous drives this browser\'s tabs itself — the extension\'s own debugger calls do not run here',
      'tabs — works', 'tabGroups — not available here', 'storage — works', 'sidePanel — its panel opens as one of your tabs',
    ]);
    label(builtinRow?.submenu, 'Open Its Panel')!.click!();
    const panelTab = r.views.at(-1)!.webContents.loads[0];
    check('its side panel opens as one of the person\'s tabs', /^chrome-extension:\/\/ext1a+\/sidepanel\.html$/.test(panelTab ?? ''), true);

    // Install from a folder.
    const dark = extFolder(src, 'dark', { manifest_version: 3, name: 'Dark Reader', version: '4.9.1', permissions: ['storage', 'contextMenus'] });
    const added = await r.pane.installExtensionFolder(dark, 'folder');
    const listFile = join(home, '.elanous', 'desktop', policy.extensions.listFile.replace('{profile}', 'default'));
    const saved = JSON.parse(readFileSync(listFile, 'utf8')) as Array<{ name: string; enabled: boolean; source: string }>;
    check('a folder installs, loads and is listed for the profile (with what does not work here)', { added, loaded: ext.names(), saved: saved.map((s) => `${s.name}:${s.source}:${s.enabled}`) },
      { added: { ok: true, note: 'Added Dark Reader — not available here: contextMenus' }, loaded: ['Dark Reader', 'Elanous'], saved: ['Dark Reader:folder:true'] });
    check('a folder without a manifest is refused', await r.pane.installExtensionFolder(join(src, 'nothing'), 'folder'), { ok: false, note: 'That folder has no manifest.json' });
    const old = extFolder(src, 'old', { manifest_version: 1, name: 'Old', version: '1' });
    check('an unsupported manifest is refused', (await r.pane.installExtensionFolder(old, 'folder')).note, 'Cannot add it: manifest_version must be 2 or 3');

    // Off · on.
    const darkRow = label(r.pane.extensionsMenuTemplate(), 'Dark Reader')!;
    label(darkRow.submenu, 'Turn Off')!.click!();
    await tick();
    const offNames = ext.names();
    label(label(r.pane.extensionsMenuTemplate(), 'Dark Reader')!.submenu, 'Turn On')!.click!();
    await tick();
    check('turn off unloads it, turn on loads it again', { offNames, on: ext.names() }, { offNames: ['Elanous'], on: ['Dark Reader', 'Elanous'] });

    // A .crx package (CRX3 header + zip) and a non-CRX file.
    const unzipCalls: string[] = [];
    (r.pane as unknown as { unzip: (zip: string, dest: string) => Promise<void> }).unzip = async (zip, dest) => {
      unzipCalls.push(readFileSync(zip).subarray(0, 2).toString('latin1'));
      extFolder(dest, '.', { manifest_version: 3, name: 'Grammar Helper', version: '2.0', permissions: ['scripting'] });
    };
    const crx = crxOf(makeZip({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Grammar Helper', version: '2.0' }) }));
    const fromCrx = await r.pane.installExtensionCrx(new Uint8Array(crx), 'crx');
    check('a .crx package unpacks (the zip inside) and installs', { fromCrx, zipSeen: unzipCalls }, { fromCrx: { ok: true, note: 'Added Grammar Helper' }, zipSeen: ['PK'] });
    const bomb = crxOf(makeZip({ 'big.bin': 'x' }, policy.extensions.maxBytes + 1));
    check('a package that would unpack bigger than the cap is refused before unpacking', { note: (await r.pane.installExtensionCrx(new Uint8Array(bomb), 'crx')).note, unzipped: unzipCalls.length }, { note: 'That extension unpacks too big', unzipped: 1 });
    check('a manifest that is JSON null is refused (no crash)', (await r.pane.installExtensionFolder(extFolder(src, 'nullman', null as unknown as Record<string, unknown>), 'folder')).note, 'Cannot add it: manifest.json is not an object');
    const sitesExt = extFolder(src, 'sites', { manifest_version: 3, name: 'Page Tool', version: '1', host_permissions: ['https://*.example.com/*'] });
    check('install says which sites it can read and change', (await r.pane.installExtensionFolder(sitesExt, 'folder')).note, 'Added Page Tool — can read and change: https://*.example.com/*');
    check('a file that is not a .crx is refused', (await r.pane.installExtensionCrx(new Uint8Array(Buffer.from('hello world, not a crx')), 'crx')).note, 'Cannot add it: not a .crx package');

    // The Chrome Web Store page the person is on.
    const storeUrl = 'https://chromewebstore.google.com/detail/some-tool/abcdefghijklmnopabcdefghijklmnop';
    const shownWc = (r.pane['tabs'] as unknown as { human: { view: { webContents: { url: string } } } }).human.view.webContents;
    shownWc.url = storeUrl;
    const offered = label(r.pane.extensionsMenuTemplate(), 'Add This Extension');
    const urls: string[] = [];
    (r.pane as unknown as { download: (u: string) => Promise<Uint8Array> }).download = async (u) => { urls.push(u); return new Uint8Array(crx); };
    const fromStore = await r.pane.installFromStore(storeIdOf(storeUrl, policy.extensions.storeHosts)!);
    const first = policy.extensions.allow.find((row) => row.rank === 1)!;
    check('on a Web Store page the menu offers it; it downloads that id and installs', {
      offered: Boolean(offered), ok: fromStore.ok, idInUrl: urls[0]?.includes('id%3Dabcdefghijklmnopabcdefghijklmnop') ?? false, note: lastToolbarState(r, 'note'),
      first: label(r.pane.extensionsMenuTemplate(), `Install ${first.name}`)?.label ?? null,
    }, { offered: true, ok: true, idInUrl: true, note: 'Added Grammar Helper', first: `Install ${first.name} (recommended)` });
    shownWc.url = 'https://docs.example/';
    check('off a Web Store page there is no store offer', Boolean(label(r.pane.extensionsMenuTemplate(), 'Add This Extension')), false);
    check('a store id that is not on the allow list is refused before download', (await r.pane.installFromStore('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')).note, 'That extension is not on the allow list');

    // Remove one, turn one off, restart: only the ones that are on come back.
    label(label(r.pane.extensionsMenuTemplate(), 'Grammar Helper')!.submenu, 'Remove')!.click!();
    label(label(r.pane.extensionsMenuTemplate(), 'Dark Reader')!.submenu, 'Turn Off')!.click!();
    await tick();
    const again = rig(home);
    const ext2 = fakeExtensions(again);
    again.pane.openForPerson('https://docs.example/');
    await tick();
    check('after a restart: the built-in one, plus the person\'s extensions that are on', { loaded: ext2.names(), listed: again.pane.extensionsMenuTemplate().filter((m) => m.label && !m.label.startsWith('Install') && !m.label.startsWith('Elanous')).map((m) => m.label) },
      { loaded: ['Elanous', 'Grammar Helper', 'Page Tool'], listed: ['Page Tool 1', 'Grammar Helper 2.0', 'Dark Reader 4.9.1 — off'] });
    check('crx parsing: CRX3 header skipped to the zip', Buffer.from((crxToZip(new Uint8Array(crx)) as Uint8Array).subarray(0, 2)).toString('latin1'), 'PK');

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
