import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { dispatchOnce, fileDeskStore, finish } from '../../../kit/gate-desk/index.js';
import { runOffloadJob } from '../../../kit/gate-desk/live.js';
import { finisherDesk, finisherCandidates } from '../../../land-graph/finisher-desk.js';
import { queueHeadMoves } from '../../../land-graph/smart-merge/head-move.js';
import { runSmartMergeGraph } from '../../../land-graph/smart-merge/body.js';
import { kitKnownPatterns, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { greenFollows, pushHeadMoveReceipt, type HeadMoveReceipt } from '../../../land-graph/smart-merge/head-move-receipt.js';
import { finishHeadMoveJob } from '../../../cli/land-graph-cli.js';
import { TrainWorld, kinds } from './train-desk.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-SOLVED-ELSEWHERE', title: 'A loaded HQ receives and verifies a clash solved elsewhere',
  async run(ctx) {
    const w = new GitWorld({ 'story.txt': 'base\n' });
    const state = join(ctx.universeRoot, `clash-${ctx.seed}`); mkdirSync(state, { recursive: true });
    const world = new TrainWorld(() => ({ end: 'die', mins: 1 })); // not-policy: synthetic runner is never launched
    try {
      const base = w.a(['rev-parse', 'HEAD']);
      const head = w.onBranch('feature', { 'story.txt': 'author\n' }, 'author', base);
      const main = w.onMain({ 'story.txt': 'main fix\n' });
      w.l(['fetch', '-q', 'origin', 'main', 'feature']);
      assert.notEqual(w.landRun(['merge-tree', '--write-tree', head, main]).status, 0, 'fixture must clash'); // not-policy: git success code
      const p = world.addPr(1, { head, headRef: 'feature', headMove: 'CONFLICTING', files: ['story.txt'] }); // not-policy: fixture PR number
      const policy = loadSmartMergeGraphPolicy(), runRoot = join(state, 'remote');
      const env = { repo: w.land, remote: 'origin', mainBranch: 'main', landDir: join(runRoot, 'land-graph'),
        ...kitKnownPatterns(), expectedHead: head, pinnedMain: main, pushToPr: false };
      const result = await runSmartMergeGraph(p.number, env, {
        resolvePr: async () => ({ ok: true, pr: p.number, head, branch: 'feature', body: '' }),
        brain: () => async () => 'author\nmain fix\n', checks: async () => ({ verdict: 'unmeasured', detail: 'no-hosts' }),
        exec: () => ({ ok: false, out: 'unexpected generator' }), card: () => {}, lesson: () => {}, now: Date.now,
      }, policy, { root: runRoot });
      assert.equal(result.outcome, 'merged', JSON.stringify(result));
      const receipt = JSON.parse(readFileSync(result.receiptPath!, 'utf8')) as HeadMoveReceipt;
      assert.equal(receipt.verify.checks, 'unmeasured', 'a server without check servers says so');
      assert.equal(greenFollows(true, receipt), false, 'the old GREEN does not follow an unmeasured head');
      assert.equal(greenFollows(true, { verify: { ...receipt.verify, checks: 'green' } }), true); assert.equal(greenFollows(false, { verify: { ...receipt.verify, checks: 'green' } }), false);
      assert.equal(w.remoteHead('feature'), head);
      assert.throws(() => pushHeadMoveReceipt(w.landRun, state, 'origin', { pr: p.number, head, main, branch: 'feature' }, { ...receipt, headBefore: main }));
      assert.throws(() => pushHeadMoveReceipt(w.landRun, state, 'origin', { pr: p.number, head, main, branch: 'feature' }, { ...receipt, resultTree: head }));
      assert.equal(w.remoteHead('feature'), head);
      w.checkout('race', head); w.a(['push', '-q', 'origin', 'race']);
      w.write({ 'story.txt': 'author moved\n' }); const authorHead = w.commit('author moves'); w.a(['push', '-q', 'origin', 'race']);
      assert.throws(() => pushHeadMoveReceipt(w.landRun, state, 'origin', { pr: p.number, head, main, branch: 'race' }, { ...receipt, branch: 'race' }), /head moved/);
      assert.equal(w.remoteHead('race'), authorHead);

      const store = fileDeskStore(join(state, 'gate-desk'), () => world.now);
      const desk = finisherDesk(store, kinds, () => world.now, state, w.land);
      const other = world.addPr(2, { head, headRef: 'feature', headMove: 'CONFLICTING' }); // not-policy: fixture PR number
      const max = (parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/smart-merge-graph.yaml'), 'utf8')) as { head_move_running_max: number }).head_move_running_max;
      const normals = Array.from({ length: max }, (_, i) => world.addPr(i + 3, { head, headRef: 'feature', headMove: 'CONFLICTING' })); // not-policy: fixture PR numbers
      const submitted: number[] = [];
      queueHeadMoves(state, [...normals, other, p], world.now, new Set(), () => false, (...args) => {
        const key = desk.submitHeadMove!(...args); if (key) submitted.push(args[0].number); return key; // not-policy: first argument is the PR
      }, main,
        x => x.number === p.number, x => x.number === other.number ? 0 : 1); // not-policy: fixture priority ranks
      const jobs = store.open();
      assert.ok(jobs.length <= max, 'head moves exceed the configured cap'); assert.deepEqual(submitted.slice(0, 2), [p.number, other.number]); // not-policy: compare the first two priorities
      assert.notEqual(w.landRun(['rev-parse', 'HEAD']).stdout.trim(), main, 'fixture: the shared checkout stands behind main');
      assert.ok(jobs.every(j => j.params.snapshot === main), 'the solver runs from main, not from the old checkout');
      const load = kinds.desk.admission!.loadPerCore + 1; // not-policy: deliberately hotter than the configured limit
      const dispatched = dispatchOnce(store, kinds, { nowMs: world.now, runnerHost: 'requester', loadPerCore: () => load,
        alive: () => true, kill: () => {}, room: () => Array.from({ length: max + 1 }, (_, i) => ({ host: `check-${i}`, free: 1 })), // not-policy: leave one synthetic server free
        launch: () => 42 }); // not-policy: synthetic process identity
      assert.equal(dispatched.launched.length, jobs.length, 'loaded HQ must not block remote head moves');
      assert.equal(jobs.length, max, 'the queue fills the configured cap');
      const first = store.read(jobs.find(j => finisherCandidates(j)[0]!.pr.number === p.number)!.key)!; // not-policy: one PR per job
      const deps = { ...world.deps(), stateRoot: state, prNow: async (n: number) => world.prs.get(n) ?? null };
      const failures = jobs.filter(j => j.key !== first.key);
      for (const [i, queued] of failures.entries()) {
        const job = store.read(queued.key)!, pr = finisherCandidates(job)[0]!.pr; // not-policy: one PR per job
        if (i === 2) finish(store, job.key, job.attempt, { rc: null, why: 'server died', failed: true }, world.now); // not-policy: third fixture is server death
        else {
          const bad = { ...receipt, pr: pr.number, ...(i === 0 ? { headBefore: main } : { resultTree: head }) }; // not-policy: first fixture has wrong head
          const out = runOffloadJob(job, { stateRoot: state, timeoutMs: 60_000, // not-policy: simulation transport ceiling
            runRemote: () => ({ kind: 'ran', rc: 0, stdout: Buffer.from(JSON.stringify({ result: { ...result, pr: pr.number }, receipt: bad }) + '\n'), // not-policy: git-style success code
              stderr: Buffer.alloc(0), commit: head, host: job.host!, ms: 0 }) }); // not-policy: synthetic transport duration
          assert.ok('rc' in out, 'synthetic remote run cannot be busy');
          finish(store, job.key, job.attempt, out, world.now);
        }
        const done = store.read(job.key)!;
        await finishHeadMoveJob(deps, done, { repo: w.land, seat: 'land-graph-finisher' }).catch(() => {}); // Wait for the terminal reason before acknowledging it.
        await finishHeadMoveJob(deps, done, { repo: w.land, seat: 'land-graph-finisher' }); // Wait for idempotent recovery after a failed finish.
        desk.ackHeadMove!(done);
        assert.equal(w.remoteHead('feature'), head);
      }
      const rows = readFileSync(join(state, 'land-graph/head-moves.jsonl'), 'utf8');
      assert.match(rows, /invalid or unverified head-move receipt/); assert.match(rows, /head-move tree mismatch/); assert.match(rows, /server died/);
      world.now += policy.headMoveCooldownMin * 60_000; // not-policy: convert policy minutes to milliseconds
      queueHeadMoves(state, failures.map(j => finisherCandidates(j)[0]!.pr), world.now, new Set(), () => false, desk.submitHeadMove!, main); // not-policy: one PR per job
      assert.equal(store.open().filter(j => j.status === 'queued').length, failures.length, 'failed jobs retry on the same main after cooldown');
      const outcome = runOffloadJob(first, { stateRoot: state, timeoutMs: 60_000, // not-policy: simulation transport ceiling
        runRemote: () => ({ kind: 'ran', rc: 0, stdout: Buffer.from(JSON.stringify({ result, receipt, cards: [], lessons: [] }) + '\n'), // not-policy: git-style success code
          stderr: Buffer.alloc(0), commit: head, host: first.host!, ms: 0 }) }); // not-policy: synthetic transport duration
      assert.ok('rc' in outcome, 'synthetic remote run cannot be busy');
      finish(store, first.key, first.attempt, outcome, world.now);
      const done = store.read(first.key)!;
      w.onMain({ 'later.txt': 'landed while it was solved\n' });
      await finishHeadMoveJob(deps, done, { repo: w.land, seat: 'land-graph-finisher' });
      assert.notEqual(w.remoteHead('feature'), head);
      assert.equal(w.show(w.remoteHead('feature'), 'story.txt'), 'author\nmain fix');
      assert.throws(() => pushHeadMoveReceipt(w.landRun, state, 'origin', { pr: p.number, head, main, branch: 'feature' }, receipt), /head moved/);
      ctx.recorder.event('clash-solved-elsewhere', { order: jobs.map(j => finisherCandidates(j)[0]!.pr.number), load, pushed: true });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { world.cleanup(); w.dispose(); }
  },
}];
