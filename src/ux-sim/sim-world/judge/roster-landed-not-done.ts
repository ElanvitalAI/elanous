// ROSTER-LANDED-NOT-DONE (12-19 11:5x measured): 0.4.20 roster had 84 cells with a merged PR still yellow · the judge butler's core
// review lever reported «unresolved heads 76» — the land TRAIN landed those PRs and the land-graph ledger has no `landed` row for
// them, so the lever never asked REVIEW-LOOP for the landed head's core review and the cell could never be signed.
// The scene drives the LIVE port (liveJudgePorts(stateRoot).landed) over a fake state root: a train-landed PR (only the butler's
// pr-facts.json knows its landed head) whose cell waits on «missing r1 core review clear on #N@<head12>».
// Pass = the lever asks exactly one core review for that landed head. Repair off (landed = the land-graph ledger only) = 0 asks = RED.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landedHeads, landedReviewCoreLever, liveJudgePorts, type EvidenceRow } from '../../../kit/elan-organ/self-levers-judge.js';
import type { SimWorldScenario } from '../types.js';

const PR = 900;
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const CELL = 'SIM-TRAIN-LANDED-CELL';
const SHORT = 'b2c3d4e5f607'; // a 12-hex head: matches the queue prefix but is not a full sha

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROSTER-LANDED-NOT-DONE',
  title: 'A train-landed cell waiting on a core review gets the review asked for its landed head',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    mkdirSync(join(root, 'loop-agents', 'judge-butler'), { recursive: true });
    // The land graph only saw the PR boarding a train (no `landed` row) — the train landed it.
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'),
      `${JSON.stringify({ at: '2026-12-19T00:00:00.000Z', mode: 'live', pr: PR, head: HEAD, event: 'decision', action: 'wait', why: 'boarded on a land train' })}\n`);
    // The butler's own PR facts: merged at HEAD (plus one malformed row and one unmerged row that must not resolve).
    writeFileSync(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), JSON.stringify({
      [PR]: { at: 1, facts: { pr: PR, merged: true, landedHead: HEAD } },
      901: { at: 1, facts: { pr: 901, merged: false, landedHead: HEAD } },
      902: { at: 1, facts: { pr: 902, merged: true, landedHead: SHORT } },
      903: { at: 1, facts: { pr: '903', merged: true, landedHead: HEAD } },
    }));
    const queue: EvidenceRow[] = [
      { cell: CELL, lane: 'evidence', reason: 'sign-refused', why: `Complete review_core — missing r1 core review clear on #${PR}@${HEAD.slice(0, 12)} (#${PR} no finished review of this PR)`, since: '2026-12-19T00:10:00.000Z' },
      { cell: 'SIM-UNMERGED-CELL', lane: 'evidence', reason: 'sign-refused', why: `Complete review_core — missing r1 core review clear on #901@${HEAD.slice(0, 12)}`, since: '2026-12-19T00:11:00.000Z' },
      { cell: 'SIM-MALFORMED-CELL', lane: 'evidence', reason: 'sign-refused', why: `Complete review_core — missing r1 core review clear on #902@${SHORT}`, since: '2026-12-19T00:12:00.000Z' },
    ];
    // fail closed at the source: only the merged, full-sha, numeric-PR fact becomes a landed row
    const factsRows = landedHeads([], { [PR]: { facts: { pr: PR, merged: true, landedHead: HEAD } }, 901: { facts: { pr: 901, merged: false, landedHead: HEAD } },
      902: { facts: { pr: 902, merged: true, landedHead: SHORT } }, 903: { facts: { pr: '903', merged: true, landedHead: HEAD } } });
    if (JSON.stringify(factsRows) !== JSON.stringify([{ pr: PR, head: HEAD, event: 'landed' }]))
      return { ok: false, diff: `landedHeads not fail-closed: ${JSON.stringify(factsRows)}` };
    const asked: string[] = [];
    const live = liveJudgePorts(root);
    const lever = landedReviewCoreLever({
      ...live,
      queue: () => queue,
      requestCoreReview: ({ pr, head, cell }) => { asked.push(`${pr}@${head}:${cell}`); return 'new'; },
    });
    const res = lever.pull({ now: new Date('2026-12-19T01:00:00.000Z'), flow: { kpi: 'greens_per_hour', dir: 'at_least', value: 0, target: 10 }, actor: 'JUDGE-BUTLER' });
    const want = [`${PR}@${HEAD}:${CELL}`];
    if (!res.ok || JSON.stringify(asked) !== JSON.stringify(want))
      return { ok: false, diff: `train-landed head not resolved — asked ${JSON.stringify(asked)} (want ${JSON.stringify(want)}) · ${res.why}` };
    return { ok: true };
  },
}];
