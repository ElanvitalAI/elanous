import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { saveIncident } from '../../../land-graph/train/main-red-state.js';
import type { SimWorldScenario } from '../types.js';

const failure = 'RATCHET_TEST (fail) existing assertion [1ms]';
const cases = [
  ['GOAL-PRELAND-SPOT-CHECK-ORGAN-PROOF', 'Complete baseline-equal failures feed GREEN to the live train', 'equal'],
  ['PRELAND-INCOMPLETE-BASELINE', 'A partial baseline cannot exempt matching failures', 'incomplete'],
  ['PRELAND-MODULE-LOAD', 'A new module-load failure remains RED despite equal assertion names', 'module'],
  ['PRELAND-STALE-MAIN', 'Main moves while the baseline runs and the old result stays RED', 'stale'],
  ['PRELAND-SCOPE-MISMATCH', 'Fast-ratchets evidence cannot exempt full-ratchet failures', 'scope'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title, mode]) => ({
  id, title,
  async run(ctx) {
    let main = 'a'.repeat(40);
    const pinned = main;
    const now = new Date('2026-12-21T23:00:00Z');
    // Synthetic incident reaches the production comparator, including its persisted cache path.
    saveIncident(ctx.universeRoot, { status: 'red', head: main, checkedAt: now.toISOString(),
      failingChecks: ['ratchet'], ratchetNames: ['existing assertion'], fixPr: ctx.seed,
      ratchetComplete: mode === 'scope', ratchetScope: mode === 'scope' ? 'fast-ratchets' : 'ratchet' });
    const gate = mainRatchetGate(ctx.universeRoot, () => main, async () => [], () => {}, undefined, undefined, () => now);
    let probes = 0;
    const car = { rc: 1, out: failure + (mode === 'module' ? "\nerror: Cannot find module './new-dependency'" : '') };
    const evidence = { cars: [{ pr: ctx.seed, head: 'b'.repeat(40) }], commit: 'c'.repeat(40), gate: 'ratchet' as const };
    const result = await gate.compare(pinned, car, async () => {
      probes++;
      if (mode === 'stale') main = 'd'.repeat(40);
      return { rc: mode === 'scope' ? 0 : 1, out: mode === 'scope' ? '' : failure + (mode === 'incomplete' ? '\nRATCHET_INCOMPLETE' : '') };
    }, evidence);
    const rows = readFileSync(join(ctx.universeRoot, 'land-graph', 'preland-verdicts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const row = rows.at(-1);
    const expectedRc = mode === 'equal' ? 0 : 1;
    const reason = { equal: 'complete pinned baseline', incomplete: 'baseline incomplete test run',
      module: "module-load: error: Cannot find module './new-dependency'", stale: 'pinned main changed',
      scope: 'baseline has no comparable failures' }[mode];
    const actual = { rc: result.rc, probes, row };
    ctx.recorder.event('preland.spot-check-verdict', actual);
    const ok = result.rc === expectedRc && probes === (mode === 'module' ? 0 : 1) && rows.length === 1 &&
      row.key === `${ctx.seed}:${evidence.cars[0]!.head}` && row.main === pinned && row.commit === evidence.commit &&
      row.gate === 'ratchet' && row.verdict === (mode === 'equal' ? 'GREEN' : 'RED') && row.reason === reason &&
      (mode !== 'equal' || (row.baseline.includes('existing assertion') && row.newFailures.length === 0));
    return ok ? { ok: true } : { ok: false, reason: 'preland verdict evidence mismatch', diff: JSON.stringify(actual) };
  },
}));
