// SIM-WORLD supervisors · DUP-PR-SAME-CELL-SUPERSEDE (0.4.3 P0 · DSP):
// Proves all three defenses end-to-end: (1) PR create detects older open PR with identical cell/goal
// fingerprint, injects `Supersedes: #N`, and auto-closes the older PR; (2) PR triage detects & closes
// any pre-existing duplicate pairs until `countDuplicateWorkPairs === 0`; (3) DSP never assigns a
// second hand onto a cell that already has an open PR.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyTriage, closeSupersededOlderPrs, countDuplicateWorkPairs, livePrTriagePolicy,
  openPrsByCell, planPrCreateSupersede, triageRows, type TriageEffects, type TriagePr,
} from '../../../kit/pr-aging/index.js';
import { isReady, pairs, type Cell, type Hand } from '../../../loop-agent/bodies/hand-steward.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneDupPrSameCellSupersede(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const dir = join(ctx.universeRoot, `dup-pr-supersede-s${seed}`);
  mkdirSync(dir, { recursive: true });
  const pol = livePrTriagePolicy();
  if (!pol) return fail('triage-policy-missing', 'pr-aging triage policy failed to load');

  const nowMs = Date.parse('2026-12-01T06:30:00Z') + seed * 1000;
  const hx = (n: number) => `${String(n).padStart(6, '0')}${'b'.repeat(34)}`;
  const cellA = `CELL-DUP-A-${seed}`;
  const cellB = `CELL-FRESH-B-${seed}`;
  const goalSlug = `mail-route-digest-s${seed}`;

  const oldCellPr = 60000 + seed * 20 + 1;
  const newCellPr = 60000 + seed * 20 + 2;
  const oldGoalPr = 60000 + seed * 20 + 3;
  const newGoalPr = 60000 + seed * 20 + 4;

  // Step 1: PR-open supersede flow (same cell fingerprint)
  const bodyFile = join(dir, 'body.md');
  writeFileSync(bodyFile, `Implementation for ${cellA}\n\n칸: ${cellA}\n`);
  const existingOpen = [
    { pr: oldCellPr, title: `old impl (${cellA})`, body: `칸: ${cellA}\n`, headRef: `worker-a/${cellA.toLowerCase()}` },
  ];
  const planned = planPrCreateSupersede(
    ['pr', 'create', '--head', `worker-b/${cellA.toLowerCase()}`, '--title', `new impl (${cellA})`, '--body-file', bodyFile],
    existingOpen,
  );
  try {
    if (!planned.injected || !planned.fingerprint || planned.supersedes[0] !== oldCellPr) {
      return fail('pr-create-plan-failed', `seed ${seed}: ${JSON.stringify(planned)}`);
    }
    const bfIdx = planned.args.indexOf('--body-file');
    const injectedBody = bfIdx >= 0 ? readFileSync(planned.args[bfIdx + 1]!, 'utf8') : '';
    if (!injectedBody.includes(`Supersedes: #${oldCellPr}`)) {
      return fail('supersedes-line-missing', `seed ${seed}: body=${injectedBody}`);
    }
    const closedOnCreate: number[] = [];
    closeSupersededOlderPrs(newCellPr, planned.fingerprint, planned.supersedes, (pr) => {
      closedOnCreate.push(pr);
      return { ok: true };
    });
    if (closedOnCreate.length !== 1 || closedOnCreate[0] !== oldCellPr) {
      return fail('older-pr-not-closed-on-create', `seed ${seed}: closed=${JSON.stringify(closedOnCreate)}`);
    }
  } finally {
    planned.cleanup();
  }

  // Step 2: PR triage sweeps pre-existing same-goal duplicate pair down to 0 pairs
  const mk = (o: Partial<TriagePr> & { pr: number }): TriagePr => ({
    head: hx(o.pr),
    base: 'main',
    draft: false,
    title: `pr ${o.pr}`,
    labels: [],
    headAt: { at: nowMs - 60_000, source: 'pr-updated' },
    held: false,
    green: 'LIGHT_PASS_NOT_FULL_GATE',
    olderReceipt: false,
    redSteps: [],
    landRefusals: [],
    cell: null,
    ...o,
  });
  const openPrs: TriagePr[] = [
    mk({ pr: newCellPr, title: `new impl (${cellA})`, cell: { id: cellA, status: 'yellow' } }),
    mk({ pr: oldGoalPr, title: 'self-impl old', headRef: `self-impl/${goalSlug}` }),
    mk({ pr: newGoalPr, title: 'self-impl new', headRef: `self-impl/${goalSlug}` }),
  ];
  const before = countDuplicateWorkPairs(openPrs, { keepLabels: pol.keepLabels });
  if (before.pairs !== 1) return fail('triage-before-count', `seed ${seed}: expected 1 dup pair, got ${before.pairs}`);

  const rows = triageRows(openPrs, pol, nowMs);
  const triageClosed: number[] = [];
  const fx: TriageEffects = {
    ready: () => ({ ok: true }),
    close: (pr) => { triageClosed.push(pr); return { ok: true }; },
    launchPregate: () => ({ ok: true, pid: 1 }),
    alive: () => false,
    incidents: () => ({ opened: [], open: 0 }),
  };
  applyTriage(rows, pol, fx, {}, new Date(nowMs));
  if (triageClosed.length !== 1 || triageClosed[0] !== oldGoalPr) {
    return fail('triage-did-not-close-old-goal', `seed ${seed}: closed=${JSON.stringify(triageClosed)}`);
  }
  const remaining = openPrs.filter(p => !triageClosed.includes(p.pr));
  const after = countDuplicateWorkPairs(remaining, { keepLabels: pol.keepLabels });
  if (after.pairs !== 0) return fail('triage-after-nonzero', `seed ${seed}: remaining dup pairs=${after.pairs}`);

  // Step 3: DSP assignment guard skips cellA (already has open PR newCellPr) and assigns cellB
  const byCell = openPrsByCell(remaining, new Set([cellA, cellB]));
  const cells: Cell[] = [
    { id: cellA, title: 'cell A', status: 'yellow', priority: 'P0', paths: ['src/a/'], openPrs: byCell.get(cellA) },
    { id: cellB, title: 'cell B', status: 'yellow', priority: 'P1', paths: ['src/b/'], openPrs: byCell.get(cellB) },
  ];
  if (isReady(cells[0]!, new Set())) return fail('dsp-allowed-open-pr-cell', `seed ${seed}: ${cellA} marked ready`);
  const hands: Hand[] = [{ seat: `worker-${seed}`, state: 'idle', since: 10 }];
  const assigned = pairs(hands, cells, {});
  if (assigned.length !== 1 || assigned[0]!.cell.id !== cellB) {
    return fail('dsp-wrong-assignment', `seed ${seed}: assigned=${JSON.stringify(assigned.map(a => a.cell.id))}`);
  }

  ctx.recorder.event('sup:dup-pr-same-cell-supersede', {
    seed,
    beforePairs: before.pairs,
    afterPairs: after.pairs,
    triageClosed,
    assignedCell: assigned[0]!.cell.id,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'DUP-PR-SAME-CELL-SUPERSEDE',
    title: 'DUP-PR-SAME-CELL-SUPERSEDE: PR create supersedes & closes older duplicate, triage sweeps dup pairs to 0, DSP blocks double assignment',
    run: sceneDupPrSameCellSupersede,
  },
];
