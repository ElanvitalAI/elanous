import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios, requireDisabledWatch, invalidLeaseLedgerObservation } from './PROMISE-KEPT-FAIL-STRUCT-DAF93C46E88D026D40FA-173.js';

const ID = 'PROMISE-KEPT-FAIL-STRUCT-DAF93C46E88D026D40FA-173';

test('invalid lease ledger keeps the native login and records the warning on repeated sweeps', async () => {
  const observed = await invalidLeaseLedgerObservation();
  expect(observed.copyPresent).toBe(true);
  expect(observed.watch).toBe(true);
  expect(observed.actions).toContain('brain-copy-cleanup:failed');
  expect(observed.repeatWatch).toBe(true);
  expect(observed.openCount).toBe(1);
}, 300_000);

test('negative control rejects missing or ambiguous WATCH evidence', () => {
  expect(() => requireDisabledWatch(true, 1)).not.toThrow();
  expect(() => requireDisabledWatch(undefined, 1)).toThrow();
  expect(() => requireDisabledWatch(false, 1)).toThrow();
  expect(() => requireDisabledWatch(true, 0)).toThrow();
  expect(() => requireDisabledWatch(true, 2)).toThrow();
});

test('PROMISE-KEPT-FAIL-STRUCT-DAF93C46E88D026D40FA-173 is registered', () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([ID]);
  expect(readFileSync(join(SIM_WORLD_PACK_ROOT, 'packs', 'supervisors', ID + '.yaml'), 'utf8')).toContain(`id: ${ID}`);
});

for (const seed of [1, 2, 3]) test(`leased mirror repair is green for seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), `promise-kept-daf-s${seed}-`));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only: ID, engine: 'both', seed, runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', ID + '.json'), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);
