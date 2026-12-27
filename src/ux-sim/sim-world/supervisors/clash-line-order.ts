import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickHeadMoves } from '../../../land-graph/smart-merge/head-move-clock.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { TrainWorld } from './train-desk.js';
import { setHold } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

type Row = { number: number; head: string };
const reviews = (prs: readonly Row[], now: number): string => prs.map(x => JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: `r${x.number}`, phase: 'result', at: new Date(now).toISOString(), actor: 'X', subject: `${x.number}@${x.head}`, meta: { pr: x.number, head: x.head, state: 'result', reviewed: true, verdict: 'pass', must: [], securityFindings: [] } })).join('\n') + '\n';
const review = (root: string, prs: readonly Row[], now: number): void => { mkdirSync(join(root, 'stage-ledger'), { recursive: true }); writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), reviews(prs, now)); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-LINE-ORDER', title: 'What may land goes first: reviewed, then ready, then held, then reviewed drafts; an untried head before a refused one',
  async run(ctx) {
    const world = new TrainWorld(() => ({ end: 'die', mins: 1 }));
    try {
      const handed: number[] = [];
      const desk = { open: () => [], headMoves: () => handed, headMoveRoom: () => 4, submitHeadMove: (x: { number: number }) => { if (handed.length >= 4) return null; handed.push(x.number); return 'job'; } };
      const d = { ...world.deps(), finisherDesk: desk };
      const io = { load5: () => 0, prs: () => ({ prs: [...world.prs.values()], fetchedAt: world.now }), main: () => 'f'.repeat(40), headAt: () => 0, finish: async () => {} };
      const p = Array.from({ length: 12 }, (_, i) => world.addPr(i + 1, { headMove: 'CONFLICTING', draft: i < 4 }));
      const ledger = join(world.stateRoot, 'stage-ledger', 'review.jsonl'); mkdirSync(join(world.stateRoot, 'stage-ledger'), { recursive: true });
      writeFileSync(ledger, reviews([...p.slice(0, 2), ...p.slice(8)], world.now));
      const tick = () => tickHeadMoves(d as never, io as never);
      const submitted = () => handed;
      const row = await tick();
      assert.deepEqual(submitted().sort((a, b) => a - b), [9, 10, 11, 12]);
      assert.deepEqual(row.waitingByRank, { reviewed: 4, ready: 4, held: 0, draft: 2 });
      assert.deepEqual(JSON.parse(readFileSync(join(world.stateRoot, 'land-graph', 'head-moves-tick.json'), 'utf8')).waitingByRank, row.waitingByRank);
      // Fresh isolated queues: one ready beats drafts, drafts fill the remaining places.
      const run = async (ready: boolean, override = false, expired = false) => {
        const w = new TrainWorld(() => ({ end: 'die', mins: 1 }));
        try {
          const order: number[] = [];
          const ds = { open: () => [], headMoves: () => order, headMoveRoom: () => 4, submitHeadMove: (x: { number: number }) => { order.push(x.number); return 'job'; } };
          review(w.stateRoot, [w.addPr(1, { headMove: 'CONFLICTING', draft: true })], w.now);
          if (ready) w.addPr(2, { headMove: 'CONFLICTING' });
          if (override) {
            const set = await setOpsValue({ key: 'smart-merge-graph.yaml#head_move_first', value: '1', by: 'OP', why: 'scene', untilMs: w.now + 60_000 }, { stateRoot: w.stateRoot, now: new Date(w.now) });
            assert.equal(set.ok, true, JSON.stringify(set));
            if (expired) w.now += 120_000;
          }
          await tickHeadMoves({ ...w.deps(), finisherDesk: ds } as never, { ...io, prs: () => ({ prs: [...w.prs.values()], fetchedAt: w.now }) } as never);
          return order;
        } finally { rmSync(w.dir, { recursive: true, force: true }); }
      };
      assert.deepEqual(await run(false), [1]);
      assert.deepEqual(await run(true), [2, 1]);
      assert.deepEqual(await run(true, true), [1, 2]);
      assert.deepEqual(await run(true, true, true), [2, 1]);
      // a head nobody tried, one that was refused before, a held one with a good review, a draft with one; a draft without a review is left alone
      const w = new TrainWorld(() => ({ end: 'die', mins: 1 })); // not-policy: synthetic runner is never launched
      try {
        const add = (n: number, draft = false) => w.addPr(n, { headMove: 'CONFLICTING', draft }), order: number[] = [];
        const [refused, held, draft] = [add(1), add(2), add(3, true)]; add(4, true); add(5); // not-policy: fixture PR numbers
        review(w.stateRoot, [held, draft], w.now); setHold(w.stateRoot, held.number, 'DIRECTOR reads first', 'OP', new Date(w.now));
        mkdirSync(join(w.stateRoot, 'land-graph'), { recursive: true });
        writeFileSync(join(w.stateRoot, 'land-graph', 'head-moves.jsonl'), JSON.stringify({ at: 1, observed: 1, pr: refused.number, head: refused.head, event: 'retry', why: 'merge-conflict' }) + '\n');
        const ds = { open: () => [], headMoves: () => order, headMoveRoom: () => 9, submitHeadMove: (x: Row) => { order.push(x.number); return 'job'; } }; // not-policy: more places than pull requests
        const row = await tickHeadMoves({ ...w.deps(), finisherDesk: ds } as never, { ...io, prs: () => ({ prs: [...w.prs.values()], fetchedAt: w.now }) } as never);
        assert.deepEqual(order, [5, 1, 2, 3]); // not-policy: fixture PR numbers
        assert.deepEqual(row.waitingByRank, { reviewed: 0, ready: 2, held: 1, draft: 1 });
      } finally { rmSync(w.dir, { recursive: true, force: true }); }
      // Corruption is a downgrade, not a stopped turn.
      writeFileSync(ledger, '{bad');
      const d2 = { ...d, finisherDesk: { open: () => [], headMoves: () => [], headMoveRoom: () => 4, submitHeadMove: () => 'job' } };
      const fallback = await tickHeadMoves(d2 as never, io as never);
      assert.deepEqual(fallback.waitingByRank, { reviewed: 0, ready: 8, held: 0, draft: 0 });
      ctx.recorder.event('clash-line-order', { reviewed: 4, ready: 4, draft: 4 });
      return { ok: true };
    } finally { rmSync(world.dir, { recursive: true, force: true }); }
  },
}];
