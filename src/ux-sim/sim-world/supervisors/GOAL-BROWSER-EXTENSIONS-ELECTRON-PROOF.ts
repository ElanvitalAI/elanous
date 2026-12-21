// BROWSER-EXTENSIONS-ELECTRON (0.4.23) — Electron extension install measured on the REAL BrowserPane.
// C1: a verified CRX of the rank-1 allow-list extension (uBlock Origin Lite) installs and loads.
// E1: a CRX that is not a package, a CRX that would unpack past the cap, and a store id off the allow list are refused.
// No shadow mode: the pane, the policy and crxRefusal are the shipped code. Only the Electron session is fake.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crxRefusal, firstAllowedExtension } from '../../../../apps/desktop/src/browser-extensions.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { SimWorldScenario } from '../types.js';
import { rig, type Rig } from '../desktop/fake-desktop-browser.js';

function fakeExtensions(r: Rig) {
  const loaded = new Map<string, { id: string; name: string; path: string }>();
  let n = 0;
  (r.session as unknown as { extensions: unknown }).extensions = {
    async loadExtension(path: string) {
      const m = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')) as { name: string };
      const ext = { id: `ext${++n}`.padEnd(32, 'a'), name: m.name, path };
      loaded.set(ext.id, ext);
      return ext;
    },
    removeExtension(id: string) { loaded.delete(id); },
  };
  return { names: () => [...loaded.values()].map((e) => e.name).sort() };
}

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

const UBLOCK_MANIFEST = { manifest_version: 3, name: 'uBlock Origin Lite', version: '2024.11.25', permissions: ['storage', 'scripting'] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-EXTENSIONS-ELECTRON-PROOF',
  title: 'Electron loads a verified CRX of the rank-1 allow-list extension and refuses a bad CRX and an id off the list',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const policy = desktopBrowserPolicy();
    const first = firstAllowedExtension(policy.extensions);
    check('rank 1 of the allow list is uBlock Origin Lite', first.rank === 1 && first.name === 'uBlock Origin Lite' && first.id === 'ddjkkbikgjnorjijocjicgkkkfmnkocp');

    const home = join(ctx.universeRoot, 'home-ext');
    const r = rig(home);
    const ext = fakeExtensions(r);
    r.pane.openForPerson('https://docs.example/');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const crx = crxOf(makeZip({ 'manifest.json': JSON.stringify(UBLOCK_MANIFEST) }));
    check('the rank-1 CRX verifies', crxRefusal(new Uint8Array(crx), policy.extensions.maxBytes) === null);
    (r.pane as unknown as { unzip: (zip: string, dest: string) => Promise<void> }).unzip = async (_zip, dest) => {
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, 'manifest.json'), JSON.stringify(UBLOCK_MANIFEST));
    };
    const urls: string[] = [];
    (r.pane as unknown as { download: (u: string) => Promise<Uint8Array> }).download = async (u) => { urls.push(u); return new Uint8Array(crx); };

    const installed = await r.pane.installFromStore(first.id);
    const listFile = join(home, '.elanous', 'desktop', policy.extensions.listFile.replace('{profile}', 'default'));
    const saved = existsSync(listFile) ? JSON.parse(readFileSync(listFile, 'utf8')) as Array<{ name: string; storeId?: string; source: string }> : [];
    check('uBlock Origin Lite installs from a verified CRX and loads', installed.ok === true && installed.note.startsWith('Added uBlock Origin Lite') && ext.names().includes('uBlock Origin Lite') && saved.some((row) => row.storeId === first.id && row.source === 'store'));
    check('the download asked the store for the rank-1 id', urls[0]?.includes(`id%3D${first.id}`) === true);

    const notCrx = await r.pane.installExtensionCrx(new Uint8Array(Buffer.from('not a crx')), 'crx');
    const bomb = crxOf(makeZip({ 'big.bin': 'x' }, policy.extensions.maxBytes + 1));
    const tooBig = await r.pane.installExtensionCrx(new Uint8Array(bomb), 'crx');
    const offList = await r.pane.installFromStore('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    check('a non-CRX, an oversized unpack and an id off the allow list are refused', notCrx.ok === false && notCrx.note.includes('not a .crx') && tooBig.note === 'That extension unpacks too big' && offList.note === 'That extension is not on the allow list' && urls.length === 1);

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
