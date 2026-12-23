// TC-FLOW-CAPACITY-SIM — every scene agrees with its expect row: green → passes · red → fails with the row's literal redReason (xfail).
// When the design PRs land and a scene passes, this test fails until that PR flips the row to green (the promote) — the acceptance line.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { applyWorldLever, buildActorLevers, createTcFlowWorld, runTcFlowScene, simWorldScenarios } from './TC-FLOW-CAPACITY-SIM.js';

const root = resolve(import.meta.dir, '../../../..');
const rows = (JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/TC-FLOW-CAPACITY-SIM.json'), 'utf8')) as {
  entries: Record<string, { expect: 'green' | 'red'; redReason?: string }> }).entries;
const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/TC-FLOW-CAPACITY-SIM.yaml'), 'utf8');

const EXPECTED_GAPS: Record<string, readonly RegExp[]> = {
  'TC-FLOW-S1-SUPPLY-DRY': [
    /^no supply lever \(BRD refill \/ pull\) within 20 min/,
    /^lands\/h < 25 from T\+120:/,
  ],
  'TC-FLOW-S3-STALE-RX': [
    /^stale land row still done at T\+10/,
    /^doctor \(TC's eye\) kept naming land\/TRAIN-MANAGER/,
  ],
  'TC-FLOW-S4-HOST-LOSS': [
    /^no capacity request reached GUARDIAN \(room \+5\) within 30 min/,
    /^OP paged for a flow cause ×1 \(/,
  ],
  'TC-FLOW-S5-MAIN-RATCHET-RED': [
    /^misdirected levers ×\d+/,
    /^OP paged for a flow cause ×\d+ \(/,
  ],
  'TC-FLOW-S6-SUPPLY-AND-REVIEWERS': [
    /^no supply lever within 20 min/,
    /^lands\/h < 25 from T\+150:/,
  ],
};

test('pack ⊕ expect list the same seven scenes', () => {
  expect(simWorldScenarios.map(s => s.id).sort()).toEqual(Object.keys(rows).map(k => k.replace('supervisors/', '')).sort());
  for (const s of simWorldScenarios) expect(pack).toContain(`id: ${s.id},`);
});

test('explicit lever mapping rejects unknown levers and non-BRD pull levers', () => {
  const w = createTcFlowWorld();
  w.claimable = 0;
  w.offPool = 15;
  expect(buildActorLevers(w, 'BRD', []).rx['fake-pull']).toBeUndefined();
  expect(buildActorLevers(w, 'REVIEW-LOOP', []).rx['fake-pull']).toBeUndefined();
  expect(applyWorldLever(w, 'BRD', 'fake-pull').ok).toBe(false);
  expect(applyWorldLever(w, 'REVIEW-LOOP', 'fake-pull').ok).toBe(false);
  expect(w.claimable).toBe(0);
  expect(applyWorldLever(w, 'BRD', 'brd-ready-refill').ok).toBe(true);
  expect(w.claimable).toBeGreaterThan(0);
});

for (const s of simWorldScenarios) {
  test(`supervisors/${s.id} matches its expect row`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-tc-flow-'));
    const events: { kind: string; data: unknown }[] = [];
    try {
      const ctx = { world: 'supervisors', scenarioId: s.id, seed: 1, engine: 'graph', universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const { outcome: out, gaps } = await runTcFlowScene(ctx, s.id);
      const row = rows[`supervisors/${s.id}`]!;
      if (row.expect === 'green') expect(out, JSON.stringify(events)).toEqual({ ok: true });
      else {
        expect(out.ok ? 'pass (flip the row to green)' : out.reason, out.ok ? '' : out.diff).toBe(row.redReason!);
        const expected = EXPECTED_GAPS[s.id]!;
        expect(gaps.length, JSON.stringify(gaps)).toBe(expected.length);
        expected.forEach((re, i) => expect(gaps[i]).toMatch(re));
      }
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 120_000);
}
