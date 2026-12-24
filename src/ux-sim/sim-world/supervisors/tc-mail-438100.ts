// TC-MAIL-438100: the landed-head review-supply slice only; assignments and board actions remain.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landedReviewCoreLever, liveJudgePorts } from '../../../kit/elan-organ/self-levers-judge.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-438100',
  title: 'Merged PR facts restore landed review requests',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ queue: [
      { cell: 'ROSTER-CELL', lane: 'evidence', why: 'missing r1 core review clear on #48199@abcdefabcdef' },
    ] }));
    writeFileSync(join(home, 'pr-facts.json'), JSON.stringify({
      48199: { facts: { pr: 48199, merged: true, landedHead: 'abcdefabcdef0123456789abcdef0123456789ab' } },
    }));
    const lever = landedReviewCoreLever(liveJudgePorts(ctx.universeRoot));
    const input = { now: new Date('2026-12-19T10:00:00Z'), flow: { kpi: 'greens', target: 1 }, actor: 'OP' } as Parameters<typeof lever.pull>[0];
    const first = lever.pull(input);
    const second = lever.pull(input);
    let ledger = '';
    try { ledger = readFileSync(join(ctx.universeRoot, 'stage-ledger', 'review.jsonl'), 'utf8'); } catch { /* missing is failure */ }
    const rows = ledger.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    if (!first.ok || second.ok || rows.length !== 1 || rows[0].meta?.pr !== 48199 || rows[0].meta?.head !== 'abcdefabcdef0123456789abcdef0123456789ab')
      return { ok: false, reason: 'merged facts did not produce exactly one review request', diff: JSON.stringify({ first, second, rows }) };
    return { ok: true };
  },
}];
