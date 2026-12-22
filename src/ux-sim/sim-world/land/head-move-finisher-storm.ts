import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TERMINAL, type Job } from '../../../kit/gate-desk/index.js';
import { finisherCandidates, finisherDesk } from '../../../land-graph/finisher-desk.js';
import { readFinisherConcurrency, setFinisherConcurrency } from '../../../land-graph/finisher-knob.js';
import { tickLand } from '../../../land-graph/land-graph.js';
import { finishHeadMoveJob } from '../../../cli/land-graph-cli.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { TrainWorld, kinds } from '../supervisors/train-desk.js';
import type { SimWorldScenario } from '../types.js';

export async function stormScene(scene: 'PROOF' | 'EDGE-SWAP' | 'EDGE-STALE') {
  const w = new TrainWorld(() => ({ end: 'die', mins: 1 }));
  let main = 'a'.repeat(40), reads = 0;
  const desk = finisherDesk(w.store, kinds, () => w.now, w.stateRoot);
  const d = { ...w.deps(), finisherDesk: desk,
    incremental: { mainSha: () => main, mainChangedFiles: () => new Set<string>(), receiptFingerprint: () => '' },
    finisher: { alive: () => false, launchPregate: () => { throw Error('Unexpected pregate'); }, refresh: () => { throw Error('Unexpected refresh'); } } };
  const jobs = () => w.store.list().filter(j => j.params.observed);
  const rows = (): Array<{ pr: number; head: string; event: string; why?: string; observed: number }> =>
    readFileSync(join(w.stateRoot, 'land-graph/head-moves.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  const done = (j: Job, why = 'worker complete') => w.store.write({ ...j, status: 'failed', result: { rc: null, why }, endedAt: new Date(w.now).toISOString() });
  const worker = async (j: Job, failure: string) => {
    const want = finisherCandidates(j)[0]!.pr;
    await finishHeadMoveJob({ ...d,
      listPrs: async () => { throw Error('Worker must never list every PR'); },
      nameGuard: () => failure === 'veto' ? 'synthetic veto' : null,
      receipt: (n, h) => { if (failure === 'receipt failed') throw Error('synthetic receipt failure'); return d.receipt(n, h); },
      prNow: async n => {
      reads++; assert.equal(n, want.number);
      if (failure === 'read failed') throw Error('synthetic read failure');
      const p = w.prs.get(n)!;
      return failure === 'gone' ? null : failure === 'ineligible' ? { ...p, draft: true } : p;
    } }, j).catch(e => {
      assert.ok(['read failed', 'receipt failed'].includes(failure), String(e));
    });
    const terminals = rows().filter(r => r.pr === want.number && r.head === want.head && r.observed === Number(j.params.observed) && r.event === 'skip');
    assert.equal(terminals.length, 1, 'every skipped worker must write exactly one terminal');
    done(j);
  };
  try {
    setFinisherConcurrency(w.stateRoot, 2, 'synthetic requester budget', new Date(w.now));
    const cap = readFinisherConcurrency(w.stateRoot);
    assert.equal(cap, 2);
    for (let n = 1; n <= (scene === 'EDGE-STALE' ? 1 : 150); n++) w.addPr(n, { headMove: 'BEHIND' });
    // A batch consumes the same budget as head moves.
    if (scene === 'PROOF') desk.submit([{ pr: w.addPr(151, { draft: true }), kind: 'refresh' }]);
    await tickLand(d);
    const first = jobs();
    assert.equal(first.length, scene === 'PROOF' ? cap - 1 : scene === 'EDGE-STALE' ? 1 : cap);
    assert.equal(rows().filter(r => r.event === 'queued').length, scene === 'EDGE-STALE' ? 1 : 150);
    assert.deepEqual(first.map(j => finisherCandidates(j)[0]!.pr.number).sort(), scene === 'EDGE-SWAP' ? [1, 2] : [1]);
    if (scene === 'EDGE-SWAP') {
      // Synthetic version-swap kills the reservations; the real tick harvests the desk failure.
      first.forEach(j => done(j, 'version-swap'));
      await tickLand(d);
      assert.equal(rows().filter(r => r.event === 'skip').length, cap);
      assert.equal(jobs().filter(j => !TERMINAL.has(j.status)).length, cap);
      assert.deepEqual(desk.headMoves!().slice().sort(), [3, 4]);
      w.now += 10 * 60_000;
      await tickLand(d);
      assert.equal(jobs().length, cap * 2, 'restart must not resubmit same head/main');
    } else if (scene === 'EDGE-STALE') {
      w.prs.get(1)!.head = 'b'.repeat(40);
      await worker(first[0]!, 'stale');
      await tickLand(d);
      await tickLand(d);
      assert.equal(jobs().length, 2, 'new head queues once');
      assert.equal(rows().find(r => r.event === 'skip')?.why, 'head moved');
      assert.equal(reads, 1);
    } else {
      await worker(first[0]!, 'veto');
      await worker(first[0]!, 'veto'); // repeated delivery is idempotent
      assert.equal(reads, 1);
      // Reverse the input and add a newer PR: persisted FIFO wins over inventory order.
      w.now++;
      w.prs = new Map([...w.prs].reverse());
      w.addPr(152, { headMove: 'BEHIND' });
      await tickLand(d);
      assert.deepEqual(desk.headMoves!(), [2]);
      for (const failure of ['gone', 'ineligible', 'read failed', 'receipt failed']) {
        const job = jobs().find(j => !TERMINAL.has(j.status))!;
        await worker(job, failure);
        await tickLand(d);
      }
      // Isolate the vetoed head; prove both terminal-time exponential delay and main-move requirement.
      for (const j of w.store.list()) if (!TERMINAL.has(j.status)) done(j);
      w.prs = new Map([[1, w.prs.get(1)!]]);
      await tickLand(d);
      const count = jobs().length;
      const cooldown = loadSmartMergeGraphPolicy().headMoveCooldownMin * 60_000;
      main = 'c'.repeat(40);
      await tickLand(d);
      assert.equal(jobs().length, count, 'new main alone cannot bypass backoff');
      w.now += cooldown;
      await tickLand(d);
      assert.equal(jobs().length, count + 1);
      await worker(jobs().find(j => !TERMINAL.has(j.status))!, 'veto');
      main = 'd'.repeat(40); w.now += cooldown;
      await tickLand(d);
      assert.equal(jobs().length, count + 1, 'second failure doubles terminal backoff');
      w.now += cooldown;
      await tickLand(d);
      assert.equal(jobs().length, count + 2);
      await worker(jobs().find(j => !TERMINAL.has(j.status))!, 'veto');
      w.now += 24 * 60 * 60_000;
      await tickLand(d);
      assert.equal(jobs().length, count + 2, 'same main never retries the same head');
    }
    return { ok: true as const };
  } finally { w.cleanup(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['PROOF', 'EDGE-SWAP', 'EDGE-STALE'] as const).map(scene => ({
  id: `GOAL-HEAD-MOVE-FINISHER-STORM-${scene}`,
  title: `Head-move requester budget and terminal ledger: ${scene}`,
  run: async () => stormScene(scene),
}));
