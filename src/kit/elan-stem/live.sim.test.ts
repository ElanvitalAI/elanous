// ELAN-HSC-POOL-5 — Live stem-to-fleet adapter tests and 5-seed land/HEMATOPOIESIS-FLEET SimKit proof.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { cellToBodyFact, createLiveStemPool } from './live.js';
import { loadStemPolicy, type StemCell } from './index.js';

const parent = mkdtempSync(`${tmpdir()}/simkit-hsc-pool-5-`);
afterAll(() => rmSync(parent, { recursive: true, force: true }));

test('SimKit executes land/HEMATOPOIESIS-FLEET across five seeds', async () => {
  const result = await runSimKit({
    ref: 'land/HEMATOPOIESIS-FLEET',
    seeds: [1, 2, 3, 4, 5],
    engine: 'graph',
    isolate: 'inline',
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.graphStatus).toBe('done');
  expect(result.receipt.scenes).toEqual(['HEMATOPOIESIS-FLEET']);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
}, 120_000);

test('land/HEMATOPOIESIS-FLEET scene and green expectation are registered', () => {
  const pack = parse(readFileSync(new URL('../../ux-sim/worlds/packs/land/hematopoiesis-fleet.yaml', import.meta.url), 'utf8'));
  const expected = JSON.parse(readFileSync(new URL('../../ux-sim/worlds/expect/land/hematopoiesis-fleet.json', import.meta.url), 'utf8'));
  expect(pack.scenarios.map((s: { id: string }) => s.id)).toContain('HEMATOPOIESIS-FLEET');
  expect(expected.entries['land/HEMATOPOIESIS-FLEET']?.expect).toBe('green');
});

test('cellToBodyFact marks refuse_hosts cells with an active newWorkHold and createLiveStemPool refuses HQ execution', async () => {
  const policy = loadStemPolicy();
  const hqCell: StemCell = { id: 'hq-cell', lineage: 'stem', host: 'hq-host', hostClass: 'hq', jobs: 0 };
  const fleetCell: StemCell = { id: 'fleet-cell', lineage: 'stem', host: 'fleet-host', hostClass: 'fleet', jobs: 0 };

  expect(cellToBodyFact(hqCell, { policy }).newWorkHold).toContain('refuse_hosts');
  expect(cellToBodyFact(fleetCell, { policy }).newWorkHold).toBeUndefined();

  const adapter = createLiveStemPool({
    policy,
    getCells: () => [hqCell, fleetCell],
    runCell: async (c) => ({ ok: true, output: c.host }),
  });

  const res = await adapter.leaseCells({
    signals: { needs_merge: 1 },
    jobs: [{ recipe: 'smart-merge', input: '44999' }],
  });
  expect(res.refusedHq.map((r) => r.cellId)).toEqual(['hq-cell']);
  expect(res.snapshot.delivered).toBe(1);
  expect(res.notifications.map((n) => [n.ok, n.ranOn])).toEqual([[true, 'fleet-host']]);

  // Direct launch on the HQ body alone is refused by FleetPool placement (waits instead of placing on HQ)
  const hqAttempt = adapter.pool.launch({
    taskId: 'direct-hq-check',
    description: 'refuse HQ',
    prompt: 'check',
    payer: null,
    universe: 'prod',
    shape: 'artifact',
    avoidHosts: ['fleet-host'],
  });
  expect(hqAttempt.accepted).toBe(true);
  if (hqAttempt.accepted) expect(hqAttempt.placement.kind).toBe('wait');
  adapter.pool.cancel('test cleanup');
});
