// TC-FLOW-CAPACITY-SIM — every scene agrees with its expect row: green → passes · red → fails with the row's literal redReason (xfail).
// When the design PRs land and a scene passes, this test fails until that PR flips the row to green (the promote) — the acceptance line.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TC-FLOW-CAPACITY-SIM.js';

const root = resolve(import.meta.dir, '../../../..');
const rows = (JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/TC-FLOW-CAPACITY-SIM.json'), 'utf8')) as {
  entries: Record<string, { expect: 'green' | 'red'; redReason?: string }> }).entries;
const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/TC-FLOW-CAPACITY-SIM.yaml'), 'utf8');

test('pack ⊕ expect list the same seven scenes', () => {
  expect(simWorldScenarios.map(s => s.id).sort()).toEqual(Object.keys(rows).map(k => k.replace('supervisors/', '')).sort());
  for (const s of simWorldScenarios) expect(pack).toContain(`id: ${s.id},`);
});

for (const s of simWorldScenarios) {
  test(`supervisors/${s.id} matches its expect row`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-tc-flow-'));
    const events: { kind: string; data: unknown }[] = [];
    try {
      const ctx = { world: 'supervisors', scenarioId: s.id, seed: 1, engine: 'graph', universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const out = await s.run(ctx);
      const row = rows[`supervisors/${s.id}`]!;
      if (row.expect === 'green') expect(out, JSON.stringify(events)).toEqual({ ok: true });
      else expect(out.ok ? 'pass (flip the row to green)' : out.reason, out.ok ? '' : out.diff).toBe(row.redReason!);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 120_000);
}
