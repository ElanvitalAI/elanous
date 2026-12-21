import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldEngine, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76.js';

import { simWorldScenarios as repair } from './GOAL-LAND-REPAIR-48894-PROOF.js';

const SLUG = 'HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76';
const root = resolve(import.meta.dir, '../../../..');

const runOn = async (engine: SimWorldEngine, scenario = simWorldScenarios[0]!) => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-hot-split-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: scenario.id, seed: 1, engine, universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    return { result: await scenario.run(ctx), events };
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
};

test(`supervisors/${SLUG} is registered as a per-slug shard`, () => {
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${SLUG}.yaml`), 'utf8')).toContain(`id: ${SLUG}`);
  const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${SLUG}.json`), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.[`supervisors/${SLUG}`]?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual([SLUG]);
});

for (const engine of ['legacy', 'graph'] as const) {
  test(`supervisors/${SLUG} passes on the ${engine} engine and the disabling mutation fails`, async () => {
    const { result, events } = await runOn(engine);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    const proof = events.find((e) => e.kind === 'hot-file-split-brd-scenes')?.data as { real: Record<string, string>; mutated: Record<string, string>; failedRows: Record<string, string> };
    expect(proof.real).toEqual({
      'BRD-KPI-OK-QUIET': 'pass',
      'BRD-FLOW-MISS-ACTS': 'pass',
      'BRD-DENY-LIST-CARD': 'pass',
    });
    expect(proof.failedRows).toEqual({
      'BRD-KPI-OK-QUIET': 'kpi-ok-quiet',
      'BRD-FLOW-MISS-ACTS': 'flow-miss-acts',
      'BRD-DENY-LIST-CARD': 'deny-list-card',
    });
    expect(proof.mutated).toEqual({
      'BRD-KPI-OK-QUIET': 'fail',
      'BRD-FLOW-MISS-ACTS': 'fail',
      'BRD-DENY-LIST-CARD': 'fail',
    });
  }, 60_000);
}

test('supervisors/GOAL-LAND-REPAIR-48894-PROOF admits only the current BRD head once', async () => {
  expect(repair[0]!.id).toBe('GOAL-LAND-REPAIR-48894-PROOF');
  const { result } = await runOn('graph', repair[0]!);
  expect(result).toEqual({ ok: true });
}, 60_000);
