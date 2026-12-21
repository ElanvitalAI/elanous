// SIM-WORLD supervisors · VM-BUDGET-MONTHLY-CAP (0.4.3 P0 · GUARDIAN):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   - monthly accumulated 2,000,000 + planned 50,000 -> allow (0 cards)
//   - >80% (2,450,000) -> allow + OP warn card
//   - 2,900,000 + 200,000 -> deny + OP/CEO over-cap card
//   - prior-month alloc ledger rows excluded from current-month accumulation
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendVmSpendRow,
  judgeVmStartBudget,
  loadVmBudgetPolicy,
  readMonthlyVmSpendKrw,
} from '../../../kit/budget-meter/vm-monthly-cap.js';
import { liveProfilePorts } from '../../../kit/agent-rights/live.js';
import { agentRightsFor, runProfileCommand } from '../../../kit/agent-rights/profile.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runVmBudgetMonthlyCap(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-vm-budget-${ctx.engine}-s${ctx.seed}-`));
  try {
    const policy = { ...loadVmBudgetPolicy(), monthlyCapKrw: 3_000_000 };   // the scene's month (see the pinned file below)
    const now = new Date(Date.UTC(2026, 11, 5 + ctx.seed, 9, 0, 0));

    // Prior-month spend should be ignored.
    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 10, 25, 10, 0, 0)).toISOString(),
      vm: `prev-vm-${ctx.seed}`,
      costKrw: 2_900_000,
    });
    // Current month: 2,000,000 KRW
    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 11, 1, 10, 0, 0)).toISOString(),
      vm: `cur-vm-${ctx.seed}`,
      costKrw: 2_000_000,
    });

    const acc1 = readMonthlyVmSpendKrw(root, now, policy);
    if (acc1 !== 2_000_000) return fail('unexpected-monthly-sum', { acc1 });

    const guardianRights = agentRightsFor('guardian');
    if (!guardianRights) return fail('guardian-rights-missing', {});
    const runViaProfile = async (argv: string[]) => {
      const execs: string[][] = [];
      // the scene's month = 3,000,000 KRW (its 200만 · 290만 steps are written against it) — a copy of the shipped policy with only that
      // number pinned · the shipped cap moves by CEO (12-19 10:2x → 4,200,000) without changing what the scene proves
      const pinned = join(root, 'vm-budget-3m.yaml');
      writeFileSync(pinned, readFileSync(join(import.meta.dir, '../../../../graphs/policies/vm-budget.yaml'), 'utf8').replace(/^monthly_cap_krw: \d+/mu, 'monthly_cap_krw: 3000000'));
      const base = liveProfilePorts(root, { now: () => now, budgetPolicyPath: pinned });
      const res = await runProfileCommand(
        { ...guardianRights, commands: () => [['vm'], ['vm', 'start']].map(path => ({ path, aliases: [], options: [] })) },
        { cmd: 'run', argv },
        { ...base, exec: (a) => { execs.push([...a]); return { rc: 0, out: 'ok' }; } },
        { agent: 'GUARDIAN', by: 'OP', why: `sim-seed-${ctx.seed}` },
      );
      return { res, execs };
    };

    // 1. 200만 + 5만 -> allow, 0 cards
    const v1 = judgeVmStartBudget({
      policy,
      monthlyAccumulatedKrw: acc1,
      request: { vm: `burst-ok-${ctx.seed}`, hourlyRateKrw: 25_000, plannedHours: 2 },
    });
    if (!v1.allow || v1.card !== null || v1.projectedKrw !== 2_050_000) {
      return fail('within-budget-start-failed', v1);
    }
    const p1 = await runViaProfile(['eln', 'vm', 'start', `burst-ok-${ctx.seed}`, '--hourly-krw', '25000', '--hours', '2']);
    if (p1.res?.status !== 'done' || p1.res.notices?.length || p1.execs.length !== 1) {
      return fail('profile-within-budget-failed', p1);
    }

    // 2. Add 450,000 -> 2,450,000 (>80%) + 50,000 = 2,500,000 -> allow + OP warn card
    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 11, 2, 10, 0, 0)).toISOString(),
      vm: `cur-vm-warn-${ctx.seed}`,
      costKrw: 450_000,
    });
    const acc2 = readMonthlyVmSpendKrw(root, now, policy);
    const v2 = judgeVmStartBudget({
      policy,
      monthlyAccumulatedKrw: acc2,
      request: { vm: `burst-warn-${ctx.seed}`, hourlyRateKrw: 25_000, plannedHours: 2 },
    });
    if (!v2.allow || !v2.card || v2.card.to !== 'OP' || v2.card.crown) {
      return fail('warn-80pct-card-failed', v2);
    }
    const p2 = await runViaProfile(['eln', 'vm', 'start', `burst-warn-${ctx.seed}`, '--hourly-krw', '25000', '--hours', '2']);
    if (p2.res?.status !== 'done' || p2.res.notices?.[0]?.to !== 'OP' || p2.execs.length !== 1) {
      return fail('profile-warn-80pct-failed', p2);
    }

    // 3. Add 450,000 -> 2,900,000 + 200,000 = 3,100,000 (>100%) -> deny + OP/CEO card
    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 11, 3, 10, 0, 0)).toISOString(),
      vm: `cur-vm-cap-${ctx.seed}`,
      costKrw: 450_000,
    });
    const acc3 = readMonthlyVmSpendKrw(root, now, policy);
    if (acc3 !== 2_900_000) return fail('unexpected-acc3', { acc3 });
    const v3 = judgeVmStartBudget({
      policy,
      monthlyAccumulatedKrw: acc3,
      request: { vm: `burst-over-${ctx.seed}`, hourlyRateKrw: 50_000, plannedHours: 4 },
    });
    if (v3.allow || !v3.card || v3.card.to !== 'OP' || !v3.card.crown || !v3.card.recipients.includes('CEO')) {
      return fail('over-cap-100pct-deny-failed', v3);
    }
    const p3 = await runViaProfile(['eln', 'vm', 'start', `burst-over-${ctx.seed}`, '--hourly-krw', '50000', '--hours', '4']);
    if (p3.res?.status !== 'denied' || p3.res.id !== 'vm-start' || p3.res.to !== 'OP' || p3.execs.length !== 0) {
      return fail('profile-over-cap-deny-failed', p3);
    }

    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VM-BUDGET-MONTHLY-CAP-JUDGE',
    title: 'Guardian VM monthly budget cap (3,000,000 KRW): 200만+5만 allowed, >80% OP warn card, 290만+20만 denied with OP/CEO card',
    run: runVmBudgetMonthlyCap,
  },
];
