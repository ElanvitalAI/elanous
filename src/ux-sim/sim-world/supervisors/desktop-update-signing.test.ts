import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('UPDATE-SIGN-KEY-ED25519 records a synthetic vault verification on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-update-signing-receipt-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'UPDATE-SIGN-KEY-ED25519',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/desktop-update-signing.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
      'legacy:pass:pass',
      'graph:pass:pass',
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
