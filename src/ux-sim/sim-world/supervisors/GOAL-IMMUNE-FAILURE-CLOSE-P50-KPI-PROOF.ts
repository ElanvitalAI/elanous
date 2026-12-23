import { strict as assert } from 'node:assert';
import { closeFailure, submitFailure } from '../../../kit/failure-inbox/index.js';
import { closeAgenda } from '../../../kit/stage-capacity/council-node.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

// No processes are spawned: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-FAILURE-CLOSE-P50-KPI-PROOF',
  title: 'Failure closure median reaches the council KPI row',
  async run({ universeRoot: root }) {
    const minute = 60_000; // Unit conversion, not policy.
    const start = Date.parse('2026-12-21T00:00:00Z');
    const target = opsNumber('failure-inbox.yaml#failure_close_p50_min', root);
    // FAIL-CLOSE-EVIDENCE-KINDS: «host ready» must be ledger-verified. This scene measures closure time, so the operator receipt is test green.
    const receipt = 'test green synthetic receipt';
    const read = (now: number) => closeAgenda(root, 'TC', new Date(now).toISOString(), null, []).failures;
    const check = (now: number, value: number | null, state: string) => {
      const result = read(now);
      assert.equal(result.failure_close_p50_min, value);
      assert.equal(result.targets.failure_close_p50_min, target);
      assert.ok(result.line.split('\n').includes(
        `failure_close_p50_min · ${value ?? 'unmeasured'} · target <= ${target} min · ${state}`));
    };
    check(start, null, 'unmeasured');
    // Synthetic intake and closure events use the live inbox APIs, with an isolated clock/root.
    const open = await submitFailure('Unresolved synthetic incident', { kind: 'host' }, root, start);
    check(start + minute, null, 'unmeasured');
    for (const [i, duration] of [target * 3, target, target / 2].entries()) {
      const row = await submitFailure(`Synthetic incident ${i}`, { kind: 'host' }, root, start);
      await closeFailure(row.id, receipt, root, start + duration * minute);
    }
    // Future closures and open incidents cannot contribute; at the target the KPI is met.
    check(start + target / 4 * minute, null, 'unmeasured');
    check(start + target * 3 * minute, target, 'met');
    // Repeated closure receipts do not add samples or move the original closure time.
    await closeFailure(open.id, receipt, root, start + target * 4 * minute);
    await closeFailure(open.id, 'test green repeated receipt', root, start + target * 5 * minute);
    check(start + target * 5 * minute, target, 'met'); // Existing nearest-rank p50 for even samples.
    const slow = await submitFailure('Slow synthetic incident', { kind: 'host' }, root, start);
    await closeFailure(slow.id, receipt, root, start + target * 6 * minute);
    check(start + target * 6 * minute, target * 3, 'breached');
    return { ok: true };
  },
}];
