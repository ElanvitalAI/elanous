import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { TERMINAL, type Job } from '../../../kit/gate-desk/index.js';
import { finisherCandidates, finisherDesk } from '../../../land-graph/finisher-desk.js';
import { readHolds, setHold, tickLand } from '../../../land-graph/land-graph.js';
import { HEAD_MOVE_LOCK, headMoveClockAlive, lastTick, tickHeadMoves } from '../../../land-graph/smart-merge/head-move-clock.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { kinds, TrainWorld } from './train-desk.js';
import { clashCount, judgeInstallChecks } from '../../../kit/stage-ledger/rail-install-checks.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** The line of clashes keeps moving between two land ticks; held pull requests are solved after the others and stay held. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-LINE-OWN-CLOCK', title: 'Solved clashes are taken and the next handed out without the land tick, held ones last and still held',
  async run(ctx) {
    const git = new GitWorld(), mains = ['a', 'b'].map(x => git.onMain({ [x]: x })); git.l(['fetch', '-q', 'origin', 'main']);
    const w = new TrainWorld(() => ({ end: 'die', mins: 1 })); // not-policy: synthetic runner is never launched
    try {
      const desk = finisherDesk(w.store, kinds, () => w.now, w.stateRoot, git.land), policy = loadSmartMergeGraphPolicy();
      let main = mains[0]!; const settled: number[] = [], fresh = new Set<string>();
      const d = { ...w.deps(), finisherDesk: desk, incremental: { mainSha: () => main, mainChangedFiles: () => new Set<string>(), receiptFingerprint: () => '' },
        finisher: { alive: () => false, launchPregate: () => { throw Error('Unexpected pregate'); }, refresh: () => { throw Error('Unexpected refresh'); } } };
      let cachedAt = w.now - policy.headMoveListMaxMin * 60_000 / 2;
      let load = 1, lists = 0; // not-policy: a quiet host, no list read yet
      const io = { load5: () => load, prs: () => { lists++; return { prs: [...w.prs.values()], fetchedAt: cachedAt }; }, main: () => main, headAt: (head: string) => fresh.has(head) ? w.now : w.now - 2 * policy.headMoveHeldQuietMin * 60_000,
        finish: async (_: unknown, job: Job) => { settled.push(finisherCandidates(job)[0]!.pr.number); } };
      const open = () => w.store.list().filter(j => j.params.observed && !TERMINAL.has(j.status));
      const numbers = () => open().map(j => finisherCandidates(j)[0]!.pr.number).sort((a, b) => a - b);
      const done = (j: Job) => w.store.write({ ...j, status: 'done', result: { rc: 0 }, endedAt: new Date(w.now).toISOString() });
      const turn = () => tickHeadMoves(d as never, io as never);

      const cap = (await (async () => { for (let n = 1; n <= 40; n++) w.addPr(n, { headMove: 'CONFLICTING' }); return turn(); })()).submitted; // not-policy: more clashes than places
      assert.ok(cap > 0 && cap < 40); // not-policy: the forty above
      const installed = cachedAt + 1, after = clashCount(w.stateRoot, w.now, installed);
      assert.equal(lastTick(w.stateRoot)?.listAt, new Date(cachedAt).toISOString());
      assert.equal(judgeInstallChecks({ install: 'fixture', sha: main, before: 379 }, { after, landed: null, allLanded: null, closed: null, ready: null, refusal: null }, 50).clash, 'not-measured');
      cachedAt = w.now;
      // CLASH-SHORT-TURN: with every place taken the open pull requests are not read, and the clock still counts as at work
      const read = lists, listAt = lastTick(w.stateRoot)?.listAt, full = await turn(); assert.deepEqual([full.submitted, full.inFlight, lists], [0, cap, read]);
      assert.ok(listAt); assert.equal(full.listAt, listAt, 'a repeated length says when its list was read');
      assert.ok(headMoveClockAlive(w.stateRoot, w.now));
      const held = [1, 2, 3], at = new Date(w.now); // not-policy: fixture PR numbers
      assert.ok(headMoveClockAlive(w.stateRoot, w.now));

      // the land tick keeps out while the short clock is alive
      const before = w.store.list().filter(j => j.params.observed).length;
      for (const j of open()) done(j);
      await tickLand(d as never);
      assert.deepEqual([w.store.list().filter(j => j.params.observed).length, settled.length], [before, 0], 'the land tick took none and handed out none');

      // one turn takes every answer and fills every place again
      const second = await turn();
      assert.deepEqual([second.collected, second.submitted, second.inFlight, settled.length], [cap, cap, cap, cap]);
      assert.equal((await turn()).collected, 0, 'an answer is taken once');

      // one solve hangs: every other place keeps working
      const [stuck, ...rest] = open(); for (const j of rest) done(j);
      const third = await turn();
      assert.deepEqual([third.collected, third.inFlight], [rest.length, cap]);
      assert.ok(numbers().includes(finisherCandidates(stuck!)[0]!.pr.number));
      // CLASH-ANSWER-NOT-LOST: an answer that comes while a turn settles the others is taken by the next turn, not thrown away
      const [late, ...others] = open(); for (const j of others) done(j);
      const latePr = finisherCandidates(late!)[0]!.pr.number, settle = io.finish; io.finish = async (x, job) => { await settle(x, job); done(late!); };
      await turn(); io.finish = settle;
      const rowsOf = (n: number) => readFileSync(join(w.stateRoot, 'land-graph/head-moves.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { event: string; pr: number; why?: string }).filter(r => r.pr === n);
      assert.deepEqual(rowsOf(latePr).filter(r => r.why === 'reservation lost'), []);
      await turn();
      assert.ok(settled.includes(latePr), 'the late answer is taken by the next turn');
      // both clocks at the same moment: one pull request is in one job
      for (const j of open().slice(1)) done(j);
      await Promise.all([turn(), tickLand(d as never), turn()]);
      const busy = numbers(); assert.equal(new Set(busy).size, busy.length); assert.ok(busy.length <= cap);

      // a busy headquarters: after ten minutes every other turn is left out, and the line still moves
      const minutes = (n: number) => { w.now += n * 60_000; };
      load = policy.headMoveBusyLoad + 1;
      assert.ok(!(await turn()).rested, 'busy only now'); minutes(policy.headMoveBusyMin);
      assert.ok((await turn()).rested); assert.ok(headMoveClockAlive(w.stateRoot, w.now));
      assert.ok(!(await turn()).rested); assert.ok((await turn()).rested);
      load = 1; assert.ok(!(await turn()).rested); assert.ok(!(await turn()).rested);
      // slow turns count like load; a clock that stood still begins its ten minutes again
      const tick = join(w.stateRoot, 'land-graph', 'head-moves-tick.json'), seed = (o: object) => writeFileSync(tick, JSON.stringify({ ...JSON.parse(readFileSync(tick, 'utf8')), rested: undefined, ...o }));
      const ago = (n: number) => new Date(w.now - n * 60_000).toISOString();
      seed({ at: ago(1), busySince: ago(policy.headMoveBusyMin), tookMs: policy.headMoveSlowSec * 1000 + 1 });
      const slow = await turn(); assert.deepEqual([slow.rested, slow.collected, slow.submitted], [true, 0, 0]);
      load = policy.headMoveBusyLoad + 1; seed({ at: ago(policy.headMoveBusyMin + 1), busySince: ago(3 * policy.headMoveBusyMin), tookMs: 0 }); // not-policy: long before the gap
      assert.ok(!(await turn()).rested, 'nothing is known of the time it stood still');
      load = 1; await turn();

      // held: solved after the others, the hold stays; not wanted or just touched = left alone
      for (const j of open()) done(j);
      await turn(); for (const j of open()) done(j);
      w.prs.clear();
      for (const n of [101, 102, 103, 104]) w.addPr(n, { headMove: 'CONFLICTING' }); // not-policy: fixture PR numbers
      setHold(w.stateRoot, 101, 'DIRECTOR reads first', 'OP', at); setHold(w.stateRoot, 102, '착지하지 말 것: 시험용', 'OP', at); setHold(w.stateRoot, 103, 'DIRECTOR reads first', 'OP', at); // not-policy: fixture PR numbers
      fresh.add(w.prs.get(103)!.head); // not-policy: fixture PR number
      await turn();
      assert.equal(readHolds(w.stateRoot)['101']?.reason, 'DIRECTOR reads first', 'solving does not release the hold');
      assert.deepEqual(numbers(), [101, 104], 'the held one that is wanted and quiet, and the free one');
      const order = readFileSync(join(w.stateRoot, 'land-graph/head-moves.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { event: string; pr: number })
        .filter(r => r.event === 'submitted' && r.pr > 100).map(r => r.pr); // not-policy: fixture PR numbers
      assert.deepEqual(order, [104, 101], 'the held one after the free one');

      // CLASH-EASY-FIRST: the smallest clash goes first whatever the board says, a held one still after every free one
      for (const j of open()) done(j);
      await turn(); for (const j of open()) done(j);
      w.prs.clear();
      const blocks: Record<number, number> = { 201: 30, 202: 1, 203: 1, 204: 2 }; // Source: #56774 fixture: PR number → conflict blocks
      for (const n of Object.keys(blocks).map(Number)) w.addPr(n, { headMove: 'CONFLICTING' });
      setHold(w.stateRoot, 203, 'DIRECTOR reads first', 'OP', at); // not-policy: fixture PR number
      const counted: string[] = [], byHead = new Map([...w.prs.values()].map(p => [p.head, blocks[p.number]!]));
      Object.assign(io, { blocks: (_: string, head: string) => { counted.push(head); return byHead.get(head) ?? null; } });
      await turn(); await turn();
      assert.equal(new Set(counted).size, counted.length, 'a head is counted once');
      const small = readFileSync(join(w.stateRoot, 'land-graph/head-moves.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { event: string; pr: number }).filter(r => r.event === 'submitted' && r.pr > 200).map(r => r.pr); // not-policy: fixture PR numbers
      assert.deepEqual(small, [202, 204, 201, 203].slice(0, cap), 'the smallest first'); // not-policy: fixture PR numbers

      // the clock stops: the land tick has the line again
      for (const j of open()) done(j);
      w.now += (policy.headMoveClockAliveMin + 1) * 60_000; main = mains[1]!;
      assert.equal(headMoveClockAlive(w.stateRoot, w.now), false);
      // a turn that has no list to hand out from is not a clock at work: the line stays with the land tick
      const list = io.prs; io.prs = () => null as never;
      assert.equal((await turn()).skipped, 'the list of open pull requests is too old');
      assert.equal(headMoveClockAlive(w.stateRoot, w.now), false);
      io.prs = list;
      // … but not while the short clock holds the lock (it woke up inside a long land tick)
      const lock = join(w.stateRoot, 'land-graph', HEAD_MOVE_LOCK), count = w.store.list().length;
      writeFileSync(lock, String(process.pid));
      await tickLand(d as never);
      assert.equal(w.store.list().length, count, 'one hand at a time');
      rmSync(lock);
      w.addPr(105, { headMove: 'CONFLICTING' }); // not-policy: fixture PR number
      await tickLand(d as never);
      assert.ok(w.store.list().some(j => j.params.observed && !TERMINAL.has(j.status) && finisherCandidates(j)[0]!.pr.number === 105), 'the land tick hands out again'); // not-policy: fixture PR number
      // CLASH-HOUR-LINE: the turns above left one line for each hour they passed
      const { clashHours } = await import('../../../land-graph/smart-merge/clash-hour.js');
      minutes(60); await turn(); await turn(); // not-policy: into the next hour
      const hours = clashHours(w.stateRoot);
      assert.ok(hours.length > 0 && hours.at(-1)!.line.startsWith('clashes that came ') && new Set(hours.map(h => h.from)).size === hours.length, 'one line per hour');
      ctx.recorder.event('clash-line-own-clock', { cap, held: held.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
    finally { w.cleanup(); git.dispose(); }
  },
}];
