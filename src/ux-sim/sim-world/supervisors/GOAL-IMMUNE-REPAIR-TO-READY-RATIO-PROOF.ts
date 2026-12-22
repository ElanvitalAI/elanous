import assert from 'node:assert/strict';
import { appendRepairRow } from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { repairReadyKpi } from '../../../kit/immune/repair-ready.js';
import type { SimWorldScenario } from '../types.js';

const goal = 'GOAL-IMMUNE-REPAIR-TO-READY-RATIO-PROOF';
const now = Date.parse('2026-12-22T12:00:00Z');
const at = (offset: number) => new Date(now + offset).toISOString();
function repair(root: string, pr: number, offset = -1000, synthetic = false) {
  appendRepairRow(root, { at: at(offset), pr, head: 'old', newHead: 'new', result: 'repaired', why: 'fixture', synthetic });
}

// No process lifecycle changes. setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: goal,
  title: 'A capacity wait and landing count once each across repeated repair receipts',
  async run({ universeRoot: root }) {
    for (const pr of [1, 1, 2, 3]) repair(root, pr);
    const row = { at: at(0), mode: 'live', head: 'new' } as const;
    appendLedger(root, { ...row, pr: 1, event: 'decision', action: 'wait', why: 'slots 2 full' });
    appendLedger(root, { ...row, pr: 2, event: 'decision', action: 'land' });
    appendLedger(root, { ...row, pr: 2, event: 'landed' });
    appendLedger(root, { ...row, pr: 3, event: 'decision', action: 'wait', why: 'review pending' });
    const result = repairReadyKpi(root, now);
    assert.equal(result.repair_to_ready_ratio, 2 / 3);
    assert.match(result.line, /^repair_to_ready_ratio · 0.667 · 2\/3 repaired heads ready/);
    return { ok: true };
  },
}, {
  id: goal + '-STALE',
  title: 'Stale, premature, future and simulated readiness leave a real zero',
  async run({ universeRoot: root }) {
    repair(root, 1);
    const row = { at: at(0), mode: 'live', head: 'new', pr: 1, event: 'decision', action: 'land' } as const;
    appendLedger(root, { ...row, head: 'old' });
    appendLedger(root, { ...row, pr: 2 });
    appendLedger(root, { ...row, at: at(-1001) });
    appendLedger(root, { ...row, at: at(1) });
    appendLedger(root, { ...row, synthetic: true });
    appendLedger(root, { ...row, mode: 'shadow' });
    const result = repairReadyKpi(root, now);
    assert.equal(result.repair_to_ready_ratio, 0);
    assert.match(result.line, /0\/1 repaired heads ready/);
    return { ok: true };
  },
}, {
  id: goal + '-EMPTY',
  title: 'An empty cohort stays unmeasured through excluded repairs and recovers on live evidence',
  async run({ universeRoot: root }) {
    appendLedger(root, { at: at(0), mode: 'live', pr: 1, head: 'new', event: 'landed' });
    repair(root, 1, 1);
    repair(root, 1, -1000, true);
    repair(root, 1, -365 * 86400000);
    assert.deepEqual(repairReadyKpi(root, now), { repair_to_ready_ratio: null, line: 'repair_to_ready_ratio · unmeasured' });
    repair(root, 1);
    assert.equal(repairReadyKpi(root, now).repair_to_ready_ratio, 1);
    return { ok: true };
  },
}];
