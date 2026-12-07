import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('DESKTOP-ELAN-CARDS passes the synthetic 16 GB scene on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-desktop-elan-cards-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'desktop',
      packRoot: resolve(import.meta.dir, '../../worlds'),
      expectFile: resolve(import.meta.dir, '../../worlds/expect/desktop/desktop-elan-cards.json'),
      expectBaseFile: null,
      only: 'DESKTOP-ELAN-CARDS',
      seed: 1,
      engine: 'both',
      runDir,
    });
    expect(out.rows.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
