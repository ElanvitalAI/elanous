// YELLOW-WITH-MERGED-PR-TRIAGE — a yellow cell with a merged PR whose only refusal is the landed-head review waits on the judge lane
// (green-triage «judge now» → `eln work next` awaiting-judge), not on a hand. Drives the REAL queue kit + green-triage + cell-wait
// against a fake butler queue in ctx.universeRoot; every expected value below is an independent literal. The mutation (the
// pre-fix reading: the review refusal is `sign-refused`) must NOT satisfy the done-when — that is the RED case.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshButlerQueue, laneOf, loadJudgeQueuePolicy, queueReasonFor, type QueueReason, type QueueRow } from '../../../kit/judge-queue/index.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { triageGreen } from '../../../release-loop/green-triage.js';
import { cellWaitOf, lanesOfTriage } from '../../../steward/space/cell-wait.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-18T21:25:00Z');
const prs: readonly [string, number][] = [['DESKTOP-SHARP-LAZY', 47784], ['WIN-AU-INSTALLER-SELF-KILL', 47956], ['HAND-CELL', 47999]];
const ids = prs.map(([id]) => id);
const queueRow = (cell: string, reason: QueueReason): QueueRow => ({ cell, lane: laneOf(reason), reason, why: 'sim', since: '2026-12-18T21:00:00Z' });

/** What the done-when reads: is the cell «judge now» in triage, and what does `work next` say about it. */
function observe(reasons: Readonly<Record<string, QueueReason>>, at: Date) {
  const raw = { at: now.toISOString(), queue: Object.entries(reasons).map(([cell, reason]) => queueRow(cell, reason)) };
  const butlerQueue = freshButlerQueue(raw, at, loadJudgeQueuePolicy()).snapshot;
  const merged = new Map(prs.map(([, pr]) => [pr, pr.toString(16).padEnd(40, 'a')] as const));
  const greenLanes = prs.map(([, pr]) => `${pr}-${pr.toString(16).padEnd(12, 'a')}-sim`);
  const items = prs.map(([id, pr]) => ({ id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'the scene passes' }) as unknown as ChecklistItem);
  const rows = triageGreen('0.4.22', items, { merged, greenLanes, butlerQueue }).rows;
  const lanes = lanesOfTriage(rows);
  const input = { prs: [], receipts: [], verdicts: [], lanes };
  return Object.fromEntries(ids.map(id => [id, [
    rows.judge.some(r => r.id === id) ? 'judge' : rows.evidence.some(r => r.id === id) ? 'evidence' : 'supply', cellWaitOf(id, input),
  ]]));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'YELLOW-WITH-MERGED-PR-TRIAGE',
    title: 'Yellow cells with a merged PR and review-only refusal route to the judge lane, not hand work',
    async run(ctx) {
      mkdirSync(ctx.universeRoot, { recursive: true });
      const fixed = { 'DESKTOP-SHARP-LAZY': 'review-wait', 'WIN-AU-INSTALLER-SELF-KILL': 'review-wait', 'HAND-CELL': 'sign-refused' } as const;
      const fresh = observe(fixed, now);
      const stale = observe(fixed, new Date(+now + 31 * 60_000));
      const mutated = observe({ ...fixed, 'DESKTOP-SHARP-LAZY': 'sign-refused' }, now);
      const reasonKinds = [
        queueReasonFor('sign', { vetoed: false, held: false, refused: true, reviewWait: true }),
        queueReasonFor('sign', { vetoed: false, held: false, refused: true }),
        queueReasonFor('sign', { vetoed: false, held: false, refused: false, reviewWait: true }),
      ];
      writeFileSync(join(ctx.universeRoot, 'observed.json'), JSON.stringify({ fresh, stale, mutated, reasonKinds }));
      ctx.recorder.event('yellow-merged-triage', { fresh, stale, mutated, reasonKinds });

      const judged = ['judge', 'awaiting-judge'];
      const handed = ['evidence', null];
      // C1: both reported cells (#47784 · #47956) are «judge now» + awaiting-judge; E1: a hand-answerable refusal stays evidence.
      const green = JSON.stringify(fresh) === JSON.stringify({ 'DESKTOP-SHARP-LAZY': judged, 'WIN-AU-INSTALLER-SELF-KILL': judged, 'HAND-CELL': handed });
      // E2: review-wait needs a refusal (no refusal ⇒ signable); E3: a queue older than triage_fresh_min is not applied —
      // triage falls back to the no-queue reading (merged ⊕ receipt = judge now for every cell).
      const edges = JSON.stringify(reasonKinds) === JSON.stringify(['review-wait', 'sign-refused', 'signable'])
        && JSON.stringify(stale) === JSON.stringify({ 'DESKTOP-SHARP-LAZY': judged, 'WIN-AU-INSTALLER-SELF-KILL': judged, 'HAND-CELL': judged });
      // Mutation (the pre-fix reading): the done-when must NOT hold for it — the scene goes RED on the old behaviour.
      const mutationRed = JSON.stringify(mutated['DESKTOP-SHARP-LAZY']) === JSON.stringify(handed);
      if (!green) return { ok: false, reason: 'C1: merged-PR review-wait cells are not judge-now/awaiting-judge', diff: JSON.stringify({ fresh }) };
      if (!edges) return { ok: false, reason: 'E1-E3: edge reasons or stale-queue fallback differ', diff: JSON.stringify({ reasonKinds, stale }) };
      if (!mutationRed) return { ok: false, reason: 'mutation: the pre-fix reading still satisfies the done-when', diff: JSON.stringify({ mutated }) };
      return { ok: true };
    },
  },
];
