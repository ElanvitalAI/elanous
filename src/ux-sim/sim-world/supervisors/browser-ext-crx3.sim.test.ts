import { crxOf, makeZip } from '../desktop/crx-fixture.js';
import { crxToZip } from '../../../../apps/desktop/src/browser-extensions.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-EXT-CRX3-VERIFY-PROOF.js';
import { simWorldScenarios as existing } from './GOAL-BROWSER-EXTENSIONS-ELECTRON-PROOF.js';

test('CRX3 proof is pinned green and executes the real install entry', async () => {
  const pinned = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/GOAL-BROWSER-EXT-CRX3-VERIFY-PROOF.json'), 'utf8'));
  expect(readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/GOAL-BROWSER-EXT-CRX3-VERIFY-PROOF.yaml'), 'utf8')).toContain('id: GOAL-BROWSER-EXT-CRX3-VERIFY-PROOF');
  expect(pinned.entries['supervisors/GOAL-BROWSER-EXT-CRX3-VERIFY-PROOF'].expect).toBe('green');
  for (const scene of [...simWorldScenarios, ...existing]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'crx-proof-'));
    try {
      expect(await scene.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
});

test('RSA and ECDSA CRX3 proofs verify with byte offsets; changed signed headers fail', async () => {
  for (const rsa of [false, true]) {
    const zip = makeZip({ 'manifest.json': '{}' });
    const crx = crxOf(zip, rsa);
    const padded = Buffer.concat([Buffer.alloc(7), crx]);
    expect(crxToZip(padded.subarray(7))).toEqual(zip);
    const changed = Buffer.from(crx); changed[11 + changed.readUInt32LE(8)] ^= 1;
    expect(crxToZip(changed)).toEqual({ refused: 'invalid CRX3 signature or identity' });
    expect(crxToZip(crx.subarray(0, 15))).toHaveProperty('refused');
  }
});
