// Done-when 1: A merged, bound PR with a same-head receipt and focused exit 0 is signed green on the first tick.
// Done-when 2: A stale-head receipt or failing focused test never turns a cell green.
// Done-when 3: A signable cell still waiting after 90 minutes is handed to a successor or escalated.
import { join } from 'node:path';
import { wakeButler } from '../../../judge-butler/agent.js';
import type { ButlerPorts, ButlerView } from '../../../judge-butler/body.js';
import { judgeCell, type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadJudgeQueuePolicy, planJudgeQueue } from '../../../kit/judge-queue/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-STALL',
  title: 'Judge evidence promptly or hand off an unresponsive decision',
  async run(ctx) {
    const now = new Date('2026-12-03T15:00:00.000Z');
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const cell: CellIn = { id: 'MEMORY-CORE-BLOCK', title: 'Merged change with passing receipt', doneCriterion: 'Merged change with passing receipt', status: 'yellow', evidence: '#12345', updatedAt: '2026-12-03T13:30:00.000Z' };
    const fact: PrFacts = { pr: 12345, merged: true, landedHead: head, files: ['src/example.ts'], securityFindings: [], binding: { declared: ['MEMORY-CORE-BLOCK'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: 'PREGATE-GREEN/12345-aaaaaaaaaaaa-test', focusedFiles: 1, focused: { exit: 0 } } };
    const facts = new Map([[12345, fact]]);
    let current = { ...cell };
    const ports: ButlerPorts = {
      memory: fileMemory(join(ctx.universeRoot, 'butler')),
      merged: new Set([12345]),
      readCell: () => current,
      freshFacts: () => facts,
      sign(_id, evidence, expected) {
        if (current.status !== expected.status || current.evidence !== expected.evidence) throw new Error('snapshot moved');
        current = { ...current, status: 'green', evidence };
      },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(r => ({ id: r.id, classification: 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'receipt fixture' })) }),
      expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null,
    };
    const view: ButlerView = { now, version: '0.4.5', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] };
    ctx.recorder.step('first-tick');
    const result = await wakeButler({ view, ports });
    ctx.recorder.event('butler.tick', { status: current.status, signed: result.tick.signed, notSigned: result.tick.notSigned });
    if (current.status !== 'green') return { ok: false, reason: 'same-head passing receipt not signed on first tick', diff: `expected green; observed ${current.status}: ${JSON.stringify(result.tick.notSigned)}` };

    ctx.recorder.step('unsafe-receipts');
    const stale = judgeCell(cell, new Map([[12345, { ...fact, receipt: { ...fact.receipt!, head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' } }]]));
    const failed = judgeCell(cell, new Map([[12345, { ...fact, receipt: { ...fact.receipt!, focused: { pass: 4, fail: 1 } } }]]));
    ctx.recorder.event('butler.refusals', { stale: stale.kind, failed: failed.kind });
    if (stale.kind !== 'missing' || failed.kind !== 'missing') return { ok: false, reason: 'unsafe receipt accepted', diff: `expected missing/missing; observed ${stale.kind}/${failed.kind}` };

    // A separate fake board remains yellow because the butler never wakes: only the queue supervisor runs.
    ctx.recorder.step('unresponsive-butler');
    const plan = planJudgeQueue([{ cell: 'MEMORY-CORE-BLOCK', reason: 'signable', why: 'same-head receipt and focused exit 0' }],
      { since: { 'MEMORY-CORE-BLOCK': '2026-12-03T13:30:00.000Z' }, wake: {} },
      new Map([['MEMORY-CORE-BLOCK', { updatedAt: '2026-12-03T13:30:00.000Z', updatedBy: 'TC' }]]), loadJudgeQueuePolicy(), now);
    ctx.recorder.event('butler.stalled-queue', { rows: plan.rows, actions: plan.actions, waitMin: plan.kpi.judgeQueueMedianWaitMin });
    if (!plan.actions.some(a => a.kind === 'wake' || a.kind === 'escalate')) return { ok: false, reason: 'no successor or escalation for stalled signable butler queue', diff: `expected successor or escalation at 90 minutes; observed ${JSON.stringify(plan.actions)}` };
    return { ok: true };
  },
}];
