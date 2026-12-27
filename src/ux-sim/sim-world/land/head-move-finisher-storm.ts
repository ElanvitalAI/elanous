import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { withOpsValues } from '../../../kit/ops-values/reader.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { TERMINAL, type Job } from '../../../kit/gate-desk/index.js';
import { offloadOutPaths } from '../../../kit/gate-desk/live.js';
import { finisherCandidates, finisherDesk } from '../../../land-graph/finisher-desk.js';
import { readFinisherConcurrency, setFinisherConcurrency } from '../../../land-graph/finisher-knob.js';
import { tickLand } from '../../../land-graph/land-graph.js';
import { finishHeadMoveJob } from '../../../cli/land-graph-cli.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { TrainWorld, kinds } from '../supervisors/train-desk.js';
import type { SimWorldScenario } from '../types.js';

export async function stormScene(scene: 'PROOF' | 'EDGE-SWAP' | 'EDGE-STALE') {
  const w = new TrainWorld(() => ({ end: 'die', mins: 1 }));
  // the solver runs from main itself, so the shared repository must hold each main the scene names
  const git = new GitWorld(), mains = ['a', 'c', 'd'].map(x => git.onMain({ [x]: x })); git.l(['fetch', '-q', 'origin', 'main']);
  let main = mains[0]!, reads = 0;
  const desk = finisherDesk(w.store, kinds, () => w.now, w.stateRoot, git.land);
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
      prNow: async n => {
      reads++; assert.equal(n, want.number);
      if (failure === 'read failed') throw Error('synthetic read failure');
      const p = w.prs.get(n)!;
      return failure === 'gone' ? null : failure === 'ineligible' ? { ...p, draft: true } : p;
    } }, j).catch(e => {
      assert.ok(['read failed', 'remote failed'].includes(failure), String(e));
    });
    const terminals = rows().filter(r => r.pr === want.number && r.head === want.head && r.observed === Number(j.params.observed) && ['skip', 'retry', 'clash', 'success'].includes(r.event));
    assert.equal(terminals.length, 1, `every worker must write exactly one terminal (${failure})`);
    assert.equal(terminals[0]!.event, failure === 'remote failed' ? 'retry' : 'skip');
    done(j);
  };
  try {
    setFinisherConcurrency(w.stateRoot, 2, 'synthetic requester budget', new Date(w.now));
    assert.equal(readFinisherConcurrency(w.stateRoot), 2);
    const policy = withOpsValues('smart-merge-graph.yaml', parse(readFileSync('graphs/policies/smart-merge-graph.yaml', 'utf8')), { stateRoot: w.stateRoot }) as { head_move_running_max: number };
    const cap = policy.head_move_running_max;
    assert.ok(Number.isSafeInteger(cap) && cap > 0);
    for (let n = 1; n <= (scene === 'EDGE-STALE' ? 1 : 150); n++) w.addPr(n, { headMove: 'BEHIND' });
    // Head moves have their own policy cap; a finisher batch does not consume it.
    if (scene === 'PROOF') desk.submit([{ pr: w.addPr(151, { draft: true }), kind: 'refresh' }]);
    await tickLand(d);
    const first = jobs().sort((a, b) => finisherCandidates(a)[0]!.pr.number - finisherCandidates(b)[0]!.pr.number);
    assert.equal(first.length, scene === 'EDGE-STALE' ? 1 : cap);
    assert.equal(rows().filter(r => r.event === 'queued').length, scene === 'EDGE-STALE' ? 1 : 150);
    assert.deepEqual(rows().filter(r => r.event === 'queued').map(r => r.pr), Array.from({ length: scene === 'EDGE-STALE' ? 1 : 150 }, (_, i) => i + 1));
    assert.deepEqual(first.map(j => finisherCandidates(j)[0]!.pr.number), Array.from({ length: scene === 'EDGE-STALE' ? 1 : cap }, (_, i) => i + 1));
    assert.deepEqual(rows().filter(r => r.event === 'submitted').map(r => r.pr), first.map(j => finisherCandidates(j)[0]!.pr.number));
    if (scene === 'EDGE-SWAP') {
      // Invalid server output and a version-swap loss both retry on the same main after backoff.
      const output = offloadOutPaths(w.stateRoot, first[0]!.key).stdout;
      mkdirSync(join(output, '..'), { recursive: true });
      writeFileSync(output, 'not json\n');
      w.store.write({ ...first[0]!, status: 'done', result: { rc: 0 }, endedAt: new Date(w.now).toISOString() });
      first.slice(1).forEach(j => done(j, 'version-swap'));
      await tickLand(d);
      assert.equal(rows().filter(r => r.event === 'retry').length, cap);
      for (const j of first) assert.equal(rows().filter(r => r.pr === finisherCandidates(j)[0]!.pr.number && r.observed === Number(j.params.observed) && ['skip', 'retry', 'clash', 'success'].includes(r.event)).length, 1);
      await tickLand(d); // acknowledge terminal rows after the collector saw the errors
      assert.equal(jobs().filter(j => !TERMINAL.has(j.status)).length, cap);
      assert.deepEqual(desk.headMoves!().slice().sort((a, b) => a - b), Array.from({ length: cap }, (_, i) => cap + i + 1));
      await tickLand(d);
      assert.equal(jobs().length, cap * 2, 'restart must not resubmit same head/main');
      // A server failure retries on the same main after its pause, once room is available.
      for (const j of jobs().filter(j => !TERMINAL.has(j.status))) await worker(j, 'veto');
      w.prs = new Map(first.map(j => { const n = finisherCandidates(j)[0]!.pr.number; return [n, w.prs.get(n)!]; }));
      await tickLand(d);
      assert.equal(jobs().length, cap * 2, 'server failure waits for backoff');
      w.now += loadSmartMergeGraphPolicy().headMoveCooldownMin * 60_000;
      await tickLand(d);
      assert.equal(jobs().length, cap * 3);
      for (const j of first) assert.equal(jobs().filter(x => finisherCandidates(x)[0]!.pr.number === finisherCandidates(j)[0]!.pr.number).length, 2);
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
      assert.deepEqual(desk.headMoves!().slice().sort((a, b) => a - b), Array.from({ length: cap }, (_, i) => i + 2));
      // The remote answer replaces the old local receipt lookup; EDGE-SWAP tests invalid answers.
      for (const failure of ['gone', 'ineligible', 'read failed', 'remote failed']) {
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
      main = mains[1]!;
      await tickLand(d);
      assert.equal(jobs().length, count, 'new main alone cannot bypass backoff');
      w.now += cooldown;
      await tickLand(d);
      assert.equal(jobs().length, count + 1);
      await worker(jobs().find(j => !TERMINAL.has(j.status))!, 'veto');
      main = mains[2]!; w.now += cooldown;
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
    const submissions = rows().filter(r => r.event === 'submitted').map(r => `${r.pr}:${r.head}:${r.observed}`);
    assert.equal(new Set(submissions).size, submissions.length, 'no reservation is submitted twice');
    return { ok: true as const };
  } finally { w.cleanup(); git.dispose(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['PROOF', 'EDGE-SWAP', 'EDGE-STALE'] as const).map(scene => ({
  id: `GOAL-HEAD-MOVE-FINISHER-STORM-${scene}`,
  title: `Head-move independent cap and terminal ledger: ${scene}`,
  run: async () => stormScene(scene),
}));
