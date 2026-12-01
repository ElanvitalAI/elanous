// SIM-WORLD supervisors · SMART-MERGE-TRIAGE-C-WIRE (0.4.2 P0 · OP):
// Verifies class-c triage rows (merge-conflict · stale-base-revert) run through kit/smart-merge refresh ladder
// before author escalation:
//   1. Class-c merge-conflict succeeds via refresh -> queued in pregate (0 incidents)
//   2. Class-c stale-base-revert with intentional deletionLines -> auto-appended to PR body -> queued in pregate (0 incidents)
//   3. Class-c conflict failure -> escalated via caseFor -> exactly 1 kit/incident
//   4. Class-c incident count strictly drops from initial 3 to 1 (observed reduction in triage run)
// across seeds 1-5 and both engines (legacy + graph).
import {
  applyTriageWithSmartMerge,
  livePrTriagePolicy,
  triageRows,
  type TriageEffects,
  type TriagePr,
  type TriageRow,
} from '../../../kit/pr-aging/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSmartMergeTriageC(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const pol = livePrTriagePolicy();
  if (!pol) return fail('pr-triage-policy-unreadable', 'graphs/policies/pr-aging.yaml');

  const nowIso = `2026-12-01T0${ctx.seed}:00:00.000Z`;
  const nowMs = Date.parse(nowIso);
  const basePr = 5000 + ctx.seed * 10;
  const h = (n: number) => n.toString(16).padStart(40, 'b');

  const mkPr = (pr: number, overrides: Partial<TriagePr>): TriagePr => ({
    pr,
    head: h(pr),
    base: 'main',
    draft: true,
    title: `Sim PR #${pr} (${ctx.engine} s${ctx.seed})`,
    labels: [],
    headAt: { at: nowMs - 1_800_000, source: 'commit' },
    held: false,
    green: null,
    olderReceipt: false,
    redSteps: [],
    landRefusals: [],
    cell: { id: `SIM-CELL-${pr}`, status: 'yellow' },
    ...overrides,
  });

  const prMerged = basePr + 1;
  const prDeletionDeclared = basePr + 2;
  const prConflictFail = basePr + 3;

  const prs: TriagePr[] = [
    mkPr(prMerged, { redSteps: ['merge-main'] }),
    mkPr(prDeletionDeclared, { landRefusals: ['stale-base-revert'] }),
    mkPr(prConflictFail, { landRefusals: ['merge-conflict'] }),
  ];

  const rows = triageRows(prs, pol, nowMs);
  const initialClassC = rows.filter(r => r.cls === 'incident').length;
  if (initialClassC !== 3) return fail('unexpected-initial-class-c', { initialClassC, rows });

  const pregateQueue: number[] = [];
  const appendedBodyLines: string[] = [];
  let openedIncidentRows: readonly TriageRow[] = [];

  const fx: TriageEffects = {
    ready: () => ({ ok: true }),
    close: () => ({ ok: true }),
    launchPregate: (pr) => { pregateQueue.push(pr); return { ok: true, pid: 3000 + pr }; },
    alive: () => true,
    incidents: (inc) => {
      openedIncidentRows = inc;
      return { opened: inc.map(r => `pr-${r.pr}-${r.incident}`), open: inc.length };
    },
    appendDeletionLines: (row) => {
      if (row.pr !== prDeletionDeclared) return { ok: false, appended: [], genuine: 1 };
      const line = `삭제: src/retired/sim-${ctx.seed}.ts — intentional removal`;
      appendedBodyLines.push(line);
      return { ok: true, appended: [line], genuine: 0 };
    },
    smartMergeRefresh: async (row) => {
      if (row.pr === prMerged) {
        return { result: 'rebuilt', newHead: h(row.pr + 900), method: 'rebuild', resolved: [], pushed: true };
      }
      return { result: 'conflict', method: 'merge', card: `semantic conflict in src/conflict-s${ctx.seed}.ts`, remaining: [] };
    },
  };

  const out = await applyTriageWithSmartMerge(rows, pol, fx, {}, new Date(nowIso));

  // 1. Successful refresh + intentional deletion declaration both queue pregate with 0 incidents.
  if (JSON.stringify(pregateQueue) !== JSON.stringify([prMerged, prDeletionDeclared])) {
    return fail('pregate-queue-mismatch', { expected: [prMerged, prDeletionDeclared], pregateQueue });
  }
  if (appendedBodyLines.length !== 1) {
    return fail('deletion-lines-not-appended', { appendedBodyLines });
  }
  // 2. Only the failed class-c PR opens an author incident (exactly 1).
  if (openedIncidentRows.length !== 1 || openedIncidentRows[0]!.pr !== prConflictFail) {
    return fail('escalated-incident-mismatch', { openedIncidentRows, expectedPr: prConflictFail });
  }
  // 3. Observed reduction in class-c incidents: 3 -> 1.
  if (out.smartMerge.resolved !== 2 || out.smartMerge.escalated !== 1 || out.smartMerge.deletionLinesAppended !== 1) {
    return fail('smart-merge-summary-mismatch', out.smartMerge);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SMART-MERGE-TRIAGE-C-LADDER',
    title: 'Class-c triage rows (merge-conflict · stale-base-revert) run kit/smart-merge refresh & deletionLines first -> pregate queue on success, 1 incident on failure, class-c count reduced',
    run: runSmartMergeTriageC,
  },
];
