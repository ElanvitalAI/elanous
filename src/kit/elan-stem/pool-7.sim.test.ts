// ELAN-HSC-POOL-7 — SimKit executes land/ELAN-HSC-POOL-7 across five seeds (pool + repair edge scenes).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { runSimKit } from '../../ux-sim/simkit/run.js';

test('SimKit executes land/ELAN-HSC-POOL-7 across five seeds', async () => {
  const parent = mkdtempSync(`${tmpdir()}/simkit-hsc-pool-7-`);
  try {
    const result = await runSimKit({ ref: 'land/ELAN-HSC-POOL-7', seeds: [1, 2, 3, 4, 5], engine: 'graph', isolate: 'inline', parent, publish: () => null, sourceHead: null });
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.scenes).toEqual(['ELAN-HSC-POOL-7']);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

test('the POOL-7 scene and its green expectation are registered in the land universe', () => {
  const pack = parse(readFileSync(new URL('../../ux-sim/worlds/packs/land/hsc-pool.yaml', import.meta.url), 'utf8'));
  const expected = JSON.parse(readFileSync(new URL('../../ux-sim/worlds/expect/land/hsc-pool.json', import.meta.url), 'utf8'));
  expect(pack.scenarios.map((s: { id: string }) => s.id)).toContain('ELAN-HSC-POOL-7');
  expect(expected.entries['land/ELAN-HSC-POOL-7']?.expect).toBe('green');
});
