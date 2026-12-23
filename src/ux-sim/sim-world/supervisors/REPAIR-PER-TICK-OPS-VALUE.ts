// REPAIR-PER-TICK-OPS-VALUE (0.4.25). How many repairs one run starts was a number in the policy file, so each change needed a PR. It is
// now an operating value. The scene runs the real waiver graph and moves the value through the real write door between runs.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsValue, unsetOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';
import { ownerWorld, simPr } from './GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF.js';
import { SAMPLES_1212 } from './review-fail-auto-classify.js';

const KEY = 'review-reject-repair-owner.yaml#per_tick_max';
const CORE = SAMPLES_1212.find(s => s.pr === 45845)!.findings;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-PER-TICK-OPS-VALUE',
  title: 'The number of repairs started per run follows the ledger, stays in range, and returns to the file value when unset',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `repair-per-tick-s${ctx.seed}-`));
    try {
      const prs = Array.from({ length: 12 }, (_, i) => simPr(46741 + i, `fleet/sim-${46741 + i}`, `fix(sim): repair ${46741 + i}`, CORE));
      const w = ownerWorld(root, { prs, shippedPolicy: true });
      const started = async () => { const before = w.launches.length; await w.tick('green'); return w.launches.length - before; };
      const set = async (value: number) => (await setOpsValue({ key: KEY, value, by: 'OP', why: 'Synthetic: more room' }, { stateRoot: root })).ok;
      const observed = {
        file: await started(),
        raised: [await set(3), await started()],
        outOfRange: [await set(5), await set(0), await started()],
        unset: [(await unsetOpsValue(KEY, 'OP', 'Synthetic: back to the file', { stateRoot: root })).ok, await started()],
      };
      ctx.recorder.event('repair.per-tick', { observed });
      const want = { file: 2, raised: [true, 3], outOfRange: [false, false, 3], unset: [true, 2] };
      return JSON.stringify(observed) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'observed ≠ expected', diff: JSON.stringify({ observed, want }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
