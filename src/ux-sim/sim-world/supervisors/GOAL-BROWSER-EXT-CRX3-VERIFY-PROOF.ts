import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { rig } from '../desktop/fake-desktop-browser.js';
import { crxOf, fixtureId, makeZip } from '../desktop/crx-fixture.js';

// Real install entry; only Electron and extraction are devices. No process lifecycle changes:
// setsid, double-fork, sync-busy, reaper, Windows lifecycle, inherited-fd: n/a.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-EXT-CRX3-VERIFY-PROOF',
  title: 'Signed MV3 installs; tampering, invalid headers, size overflow and MV2 are refused',
  async run(ctx) {
    // Main's install confirmation dialog: the person approves (button 1) in this synthetic scene.
    const r = rig(join(ctx.universeRoot, 'crx-home'), { showMessageBox: async () => ({ response: 1 }) });
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    let extracted = 0, loaded = 0;
    Object.assign(r.session, { extensions: {
      async loadExtension(path: string) { loaded++; return { id: fixtureId, name: 'Fixture', version: '1.0', path }; },
      removeExtension() {},
    } });
    r.pane['extensionsSession'] = r.session;
    r.pane['unzip'] = async (zip, dest) => {
      extracted++;
      const bytes = readFileSync(zip);
      const start = 30 + bytes.readUInt16LE(26);
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, 'manifest.json'), bytes.subarray(start, start + bytes.readUInt32LE(18)));
    };
    const pack = (mv: number) => crxOf(makeZip({ 'manifest.json': JSON.stringify({ name: 'Fixture', version: '1.0', manifest_version: mv }) }));
    const valid = pack(3);
    const accepted = await r.pane.installExtensionCrx(valid, 'crx');
    check('signed MV3 installs and loads', accepted.ok && extracted === 1 && loaded === 1);
    const changed = Buffer.from(valid); changed[changed.length - 1] ^= 1;
    const unsigned = Buffer.concat([valid.subarray(0, 12), Buffer.from([1, 2, 3, 4]), valid.subarray(12 + valid.readUInt32LE(8))]); unsigned.writeUInt32LE(4, 8);
    const hugeHeader = Buffer.from(valid); hugeHeader.writeUInt32LE(0xffffffff, 8);
    const old = Buffer.from(valid); old.writeUInt32LE(2, 4);
    for (const bytes of [changed, unsigned, hugeHeader, old]) {
      const result = await r.pane.installExtensionCrx(bytes, 'crx');
      check('invalid package refused before extraction', !result.ok && extracted === 1 && loaded === 1);
    }
    const policy = r.pane['policy'];
    Object.assign(r.pane, { policy: { ...policy, extensions: { ...policy.extensions, maxBytes: valid.length - 1 } } });
    check('package size cap', !(await r.pane.installExtensionCrx(valid, 'crx')).ok && extracted === 1);
    Object.assign(r.pane, { policy: { ...policy, extensions: { ...policy.extensions, maxHeaderBytes: valid.readUInt32LE(8) - 1 } } });
    check('signature header size cap', !(await r.pane.installExtensionCrx(valid, 'crx')).ok && extracted === 1);
    Object.assign(r.pane, { policy: policy });
    const bomb = crxOf(makeZip({ 'manifest.json': '{}' }, policy.extensions.maxBytes + 1));
    check('unpacked size cap', !(await r.pane.installExtensionCrx(bomb, 'crx')).ok && extracted === 1);
    const mv2 = await r.pane.installExtensionCrx(pack(2), 'crx');
    check('MV2 refused before load', !mv2.ok && mv2.note.includes('Manifest V3') && loaded === 1);
    check('store identity mismatch', !(await r.pane.installExtensionCrx(valid, 'store', policy.extensions.allow[0]!.id)).ok && extracted === 2);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
