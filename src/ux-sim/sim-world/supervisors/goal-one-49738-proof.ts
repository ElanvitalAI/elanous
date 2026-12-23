import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRepairOwnerPolicy, readRepairLedger, repairKpi, repairLedgerPath, repairOwnerHandlers, type RepairOwnerPorts } from '../../../land-graph/review-reject-owner.js';
import type { SimWorldScenario } from '../types.js';

// The waiver owner plan sweeps a finished batch into the real ledger before the KPI reads it.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49738-PROOF',
  title: 'Repair KPI ignores the same abbreviated commit',
  async run(ctx) {
    const policy = loadRepairOwnerPolicy();
    const cases = [
      { name: 'missing-goal-same', old: 'aaaaaaaa', pushed: 'aaaaaaaa0000', goal: false, verdict: 'PASS' as const, count: 0 },
      { name: 'missing-goal-changed', old: 'aaaaaaaa', pushed: 'aaaaaaab0000', goal: false, verdict: 'PASS' as const, count: 1 },
      { name: 'long-goal-short-push', old: 'aaaaaaaa', pushed: 'aaaaaaa', goal: true, verdict: 'PASS' as const, count: 0 },
      { name: 'unknown-review', old: 'aaaaaaaa', pushed: 'bbbbbbbb0000', goal: false, verdict: null, count: 0 },
    ];
    const observed = [];
    for (const c of cases) {
      const root = join(ctx.universeRoot, c.name);
      const batch = `rro-123-${c.old}-20261217010000`;
      const dir = join(root, policy.launch.dir, batch);
      mkdirSync(dir, { recursive: true });
      if (c.goal) writeFileSync(join(dir, 'goals.json'), JSON.stringify([{ goal: 'Repair PR (head aaaaaaaa0000)' }]));
      writeFileSync(join(dir, 'batch.log'), JSON.stringify({ plan: { placement: { mode: 'placed', host: 'worker' } },
        envelopes: [{ id: 'g', state: 'done', summary: `worker: CHILD_RESULT repair pr=123 head=${c.pushed}` }] }));
      const ports: RepairOwnerPorts = {
        policy: () => policy, cellsOf: () => [], cellStatus: () => null, liveHolder: () => null,
        repairCard: () => ({ stage: null, rounds: 0 }), recordCard: () => ({ id: 'card' }),
        launch: () => ({ ok: true, pid: 1 }), close: async () => false, reviewVerdict: () => c.verdict,
      };
      await repairOwnerHandlers({ ports, stateRoot: root, now: () => new Date('2026-12-17T02:00:00Z'), repairs: () => [], owners: [] })['review-reject-owner-plan']!({} as never);
      const rows = readRepairLedger(repairLedgerPath(root, policy));
      const kpi = repairKpi(rows);
      const attempt = rows.find(r => r.kind === 'attempt');
      const expectedHead = c.goal ? 'aaaaaaaa0000' : c.old;
      const ok = attempt?.kind === 'attempt' && attempt.head === expectedHead && attempt.newHead === c.pushed && attempt.result === 'pushed' &&
        rows.filter(r => r.kind === 'rereview').length === (c.verdict ? 1 : 0) && kpi.repairedPrs === c.count && kpi.attempts === 1 &&
        kpi.rereview.pending === (c.verdict ? 0 : 1);
      observed.push({ name: c.name, ok, rows, kpi });
    }
    ctx.recorder.event('repair-kpi-ledger', { observed });
    return observed.every(x => x.ok) ? { ok: true } : { ok: false, reason: 'repair-kpi-count', diff: JSON.stringify(observed) };
  },
}];
