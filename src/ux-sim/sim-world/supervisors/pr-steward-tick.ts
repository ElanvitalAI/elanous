// SIM-WORLD supervisors · PR-STEWARD-TICK (CEO 12-19 16:5x · OP 조직 결정 PR-INVENTORY-RNR · A = TC · R = PR-STEWARD · DSP = repair).
// Real entry point = the steward step `land triage run` calls after the triage (src/cli/land-graph-cli.ts stewardStep →
// src/kit/pr-steward/tick.ts) with the real graphs/policies/pr-steward.yaml `steward:` and pr-aging.yaml `triage:`.
// Fakes are boundaries only: the open set as the triage reads it (TriagePr facts: head time · same-head receipt · board cell), the
// ready / close doors (recorders that succeed) and the mail port (a recorder). Expectations are literals.
// Scenes: (1) a 80h-idle RED PR whose cell is still open (no newer PR) → close 0 · repair 1 (2) a PR of a done cell idle 80h → close 1
// (3) an older PR of a cell with a newer open PR, idle 80h → close 1 · the newer kept (4) a done draft (same-head GREEN) → ready 1
// (5) a fresh RED (1h) → nothing (6) a second tick on the same heads → 0 new repair mail (7) a done-cell PR with an open review must →
// never closed (8) a done draft without a head time → ready (9) a close door that throws → that act fails, the rest go on (10) the
// triage closed the newer same-cell PR this run → the older is kept (11) steward off → every act judge reads RED.
import { readFileSync } from 'node:fs';
import { stewardStep } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, type TriagePr } from '../../../kit/pr-aging/index.js';
import { parseStewardPolicy } from '../../../kit/pr-steward/tick.js';
import { prStewardPolicyPath } from '../../../kit/pr-steward/create-gate.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => simWorldFailure(JSON.stringify(diff), reason);
const H = 3_600_000; // not-policy: unit conversion
const NOW = Date.parse('2026-12-19T10:00:00Z');

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const triage = livePrTriagePolicy();
  if (!triage) return fail('triage-policy-unreadable', 'graphs/policies/pr-aging.yaml triage');
  const live = parseStewardPolicy(readFileSync(prStewardPolicyPath(), 'utf8'));
  const base = 80000 + ctx.seed * 10;
  const green = triage.greenStatuses[0]!;
  const pr = (o: Partial<TriagePr> & { pr: number; idleH: number }): TriagePr => ({
    head: `${String(o.pr)}`.padEnd(40, 'c'), base: 'main', draft: false, title: `work (${o.cell?.id ?? 'CELL-X'})`, labels: [], held: false,
    green: null, olderReceipt: false, redSteps: [], landRefusals: [], cell: null, headRef: `fleet/implement-${o.pr}`,
    ...o, headAt: { at: NOW - o.idleH * H, source: 'commit' },
  } as TriagePr);
  const openRed = pr({ pr: base + 1, idleH: 80, redSteps: ['changed-tsc'], sameHeadRed: true, cell: { id: `CELL-OPEN-${ctx.seed}`, status: 'todo' } });
  const doneCell = pr({ pr: base + 2, idleH: 80, cell: { id: `CELL-DONE-${ctx.seed}`, status: triage.closeCellStatuses[0]! } });
  const older = pr({ pr: base + 3, idleH: 80, cell: { id: `CELL-TWICE-${ctx.seed}`, status: 'todo' } });
  const newer = pr({ pr: base + 4, idleH: 2, cell: { id: `CELL-TWICE-${ctx.seed}`, status: 'todo' } });
  const doneDraft = pr({ pr: base + 5, idleH: 6, draft: true, green, cell: { id: `CELL-READY-${ctx.seed}`, status: 'todo' } });
  const freshRed = pr({ pr: base + 6, idleH: 1, redSteps: ['changed-tsc'], sameHeadRed: true, cell: { id: `CELL-FRESH-${ctx.seed}`, status: 'todo' } });
  const mustDone = pr({ pr: base + 7, idleH: 80, reviewMust: 'core must open', cell: { id: `CELL-MUST-${ctx.seed}`, status: triage.closeCellStatuses[0]! } });
  const noTimeDraft = { ...pr({ pr: base + 8, idleH: 0, draft: true, green, cell: { id: `CELL-NOTIME-${ctx.seed}`, status: 'todo' } }), headAt: null } as TriagePr;
  const throwsOnClose = pr({ pr: base + 9, idleH: 90, cell: { id: `CELL-THROW-${ctx.seed}`, status: triage.closeCellStatuses[0]! } });
  const holdDone = pr({ pr: base + 10, idleH: 80, title: 'work [hold] keep this', cell: { id: `CELL-HOLD-${ctx.seed}`, status: triage.closeCellStatuses[0]! } });
  const set = [holdDone, throwsOnClose, openRed, doneCell, older, newer, doneDraft, freshRed, mustDone, noTimeDraft];

  const tick = (enabled: boolean, closedByTriage: readonly number[] = [], root = 'a') => {
    const closed: number[] = []; const readied: number[] = []; const mails: Array<{ to: string; body: string }> = [];
    const r = stewardStep({ stateRoot: ctx.universeRoot + `/pr-steward-tick-s${ctx.seed}-${root}`, post: (to, body) => { mails.push({ to, body }); } },
      set, triage, new Date(NOW), new Set(closedByTriage),
      { ready: n => { readied.push(n); return { ok: true }; },
        close: n => { if (n === throwsOnClose.pr) throw new Error('view before close: GitHub unreadable'); closed.push(n); return { ok: true }; } },
      { ...live, enabled }, new Set(closedByTriage));
    return { r, closed, readied, mails };
  };
  const judge = (t: ReturnType<typeof tick>) => ({
    openCellRepairedNotClosed: !t.closed.includes(openRed.pr) && t.mails.some(m => m.to === live.repairTo && m.body.includes(`#${openRed.pr}`)),
    doneCellClosed: t.closed.includes(doneCell.pr),
    olderClosedNewerKept: t.closed.includes(older.pr) && !t.closed.includes(newer.pr),
    doneDraftReadied: t.readied.includes(doneDraft.pr),
    freshRedUntouched: !t.closed.includes(freshRed.pr) && !t.mails.some(m => m.body.includes(`#${freshRed.pr}`)),
    mustNotClosed: !t.closed.includes(mustDone.pr),
    holdNotClosed: !t.closed.includes(holdDone.pr),
    noTimeDraftReadied: t.readied.includes(noTimeDraft.pr),
    throwRecorded: t.r?.acts.some(a => a.pr === throwsOnClose.pr && a.act === 'close' && !a.ok) ?? false,
  });
  const first = tick(true);
  const j1 = judge(first);
  if (!Object.values(j1).every(Boolean)) return fail('steward-tick-wrong', { j1, closed: first.closed, readied: first.readied, mails: first.mails });
  if (first.mails.length !== 1) return fail('repair-not-one-bundle', first.mails);
  const second = tick(true);
  if (second.mails.length !== 0) return fail('repair-mail-repeated', second.mails);
  // the triage closed the newer PR this run → the older one is the cell's only open PR: never closed for age
  const afterTriage = tick(true, [newer.pr], 'b');
  if (afterTriage.closed.includes(older.pr)) return fail('older-closed-after-newer-gone', afterTriage.closed);
  // repair off → each judge reads RED (the fresh-RED guard is a non-act and stays green by construction)
  const off = judge(tick(false));
  const red = ['openCellRepairedNotClosed', 'doneCellClosed', 'olderClosedNewerKept', 'doneDraftReadied', 'noTimeDraftReadied', 'throwRecorded'] as const;
  const stillGreen = red.filter(k => off[k]);
  if (stillGreen.length) return fail('repair-off-still-green', stillGreen);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PR-STEWARD-TICK', title: 'PR steward tick — open-cell RED repaired (never closed) · done-cell / superseded PR closed · done draft readied · one repair mail per head · off reads RED', run: scene },
];
