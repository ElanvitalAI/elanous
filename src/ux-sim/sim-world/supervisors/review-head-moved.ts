// REVIEW-HEAD-MOVED — a replaced head and our GitHub-limited run are not review rounds; review continues on the new head.
// The error events below enter through the real review supervisor tick. Only the GitHub host and review child are synthetic.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { placementRoom, type PlacementHost } from '../../../agent-substrate/review-placement.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { projectReviewLedger, readReviewRoundStats } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { TickReport } from '../../../loop-agent/runtime-types.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

const AT = Date.parse('2026-12-22T06:38:00Z');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@elanous.local', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function pullHost(root: string) {
  const work = join(root, 'pull-host');
  mkdirSync(work, { recursive: true });
  git(work, 'init', '-q');
  git(work, 'remote', 'add', 'origin', work);
  return { work, push(pr: number, message: string): string {
    git(work, 'commit', '-q', '--allow-empty', '-m', message);
    const head = git(work, 'rev-parse', 'HEAD');
    git(work, 'update-ref', `refs/pull/${pr}/head`, head);
    return head;
  } };
}

function fixture(stateRoot: string, rows: { pr: number; head: string }[], work: string, hosts: PlacementHost[], over: Partial<ReviewLoopDeps> = {}) {
  const root = cardsRoot() + '/';
  const card = loadCard('review-loop', root);
  const env = { stateRoot, card };
  const home = agentHome(stateRoot, card.id);
  const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
  const started: string[] = [];
  let clock = AT;
  ok(writeReviewLoopState(home, emptyReviewLoopState()));
  const live = liveReviewLoopDeps(env, {
    slotRoot: join(stateRoot, 'review-slots'), reviewCap: () => 18, now: () => clock,
    resolveRepo: () => ({ root: work, slug: null }),
    runGh: () => ({ ok: true, stdout: JSON.stringify({ headRefName: 'fixture/room', commits: [] }) }),
    spawnReview: (args, opts) => {
      started.push(`${args[2]}@${opts.env.ELANOUS_REVIEW_LOOP_HEAD}`);
      return { pid: Number(args[2]), unref: () => {} };
    },
  });
  const deps: ReviewLoopDeps = {
    ...live,
    nowMs: () => clock,
    landRows: () => rows.map(r => ({ at: new Date(AT).toISOString(), ...r, event: 'decision', cls: 'review-required' })),
    landQueueP0: () => new Set(), judgeRequests: () => [], trainRequests: () => [],
    p0GreenWaits: () => [], proactiveGreenWaits: () => [],
    decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
      claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture reviewer available' }),
    authorFamilies: () => [],
    result: () => null, alive: () => true, logTail: () => '',
    hostRoom: () => placementRoom({ localHost: 'hq', hosts }, request => request.candidates.map(c => c.host)),
    post: () => null,
    ...over,
  };
  delete (deps as { fleetRoom?: unknown }).fleetRoom;
  delete (deps as { production?: unknown }).production;
  delete (deps as { directRounds?: unknown }).directRounds;
  const tick = async (): Promise<TickReport> => {
    const { report } = await supervisorTick(card, createReviewLoopBody(env, deps),
      { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(clock), root);
    deepStrictEqual([report.error, report.failed], [undefined, []]);
    clock += 10 * 60_000;
    return report;
  };
  const rounds = () => {
    const io = liveReviewIo(stateRoot);
    ok(io, 'review ledger policy unavailable');
    const read = io.store.read();
    ok(read.ok, 'review ledger unreadable');
    const projection = projectReviewLedger(read.rows);
    return { projection, stats: readReviewRoundStats(projection) };
  };
  return { tick, started, state: () => readReviewLoopState(home), rounds };
}

const host = (name: string, cap: number, inflight = 0): PlacementHost => ({ host: name, route: 'review', cap, load1: 1, ncpu: 16, inflight });

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'REVIEW-HEAD-MOVED',
    title: 'A replaced head and our GitHub-limited run do not count as review rounds and review continues on the new head',
    engines: ['legacy', 'graph'],
    async run(ctx) {
      const remote = pullHost(ctx.universeRoot);
      const pr = 58000 + ctx.seed;
    const oldHead = remote.push(pr, 'old head');
    const changedRows = [{ pr, head: oldHead }];
    let newHead = oldHead;
    let completed = false;
    const changed = fixture(join(ctx.universeRoot, 'head-moved'), changedRows, join(ctx.universeRoot, 'unreadable-remote'),
      [host('msb1', 8)], { alive: () => false, logTail: () => JSON.stringify({ refusal: 'reviewer-mix-head-changed', stale: true, expectedHeadCommit: oldHead, headCommit: newHead }),
        result: (_pr, head) => completed && head === newHead
          ? { verdict: 'pass', reviewer: 'terra', security: [], mustFix: [], shouldFix: [] } : null });

    // Start the old head, then inject a pushed head and replay the same stale-head event through supervisorTick.
    await changed.tick();
    newHead = remote.push(pr, 'new head');
    changedRows[0]!.head = newHead;
    const changedReports: TickReport[] = [];
    changedReports.push(await changed.tick());
    ctx.recorder.event('debug.review-head-moved', { reports: changedReports, started: changed.started, state: changed.state() });
    deepStrictEqual(changed.started, [`${pr}@${oldHead}`, `${pr}@${newHead}`]);
      deepStrictEqual(changed.state().headRuns ?? {}, {});
      const changedLedger = changed.rounds();
      deepStrictEqual(changedLedger.stats.prs, 0);
      ok(changedLedger.projection.list.some(e => e.pr === pr && e.head === oldHead && !e.reviewed && e.state === 'result'), 'stale refusal was not recorded');

    const budgetRows = [{ pr, head: newHead }];
    const budget = fixture(join(ctx.universeRoot, 'github-budget'), budgetRows, remote.work,
      [host('msb1', 8)], { alive: () => false, logTail: () =>
        JSON.stringify({ refusal: 'github-budget-refused', failureReason: 'github-budget-refused: 1001/1000 per hour' }) });
      // A GitHub-limit error is retried for the unread operation, never charged as a review round.
      for (let i = 0; i < 8; i++) await budget.tick();
      deepStrictEqual(budget.state().headRuns ?? {}, {});
      ok(budget.started.length > 3, `review did not continue after GitHub budget: ${budget.started.length}`);
      const budgetLedger = budget.rounds();
      deepStrictEqual(budgetLedger.stats.prs, 0);
      ok(budgetLedger.projection.list.some(e => e.pr === pr && e.head === newHead && !e.reviewed && e.state === 'result'), 'budget refusal was not recorded');

      // Positive control: finish the new-head run and read the same product round KPI again.
      completed = true;
      await changed.tick();
      const completedLedger = changed.rounds();
      deepStrictEqual([completedLedger.stats.prs, completedLedger.stats.max], [1, 1]);
      ok(completedLedger.projection.list.some(e => e.pr === pr && e.head === newHead && e.reviewed));

      ctx.recorder.event('review-head-moved.synthetic-errors', {
        engine: ctx.engine,
        oldHead,
        newHead,
        changedStarts: changed.started.length,
        changedRounds: Object.keys(changed.state().headRuns ?? {}).length,
        budgetStarts: budget.started.length,
        budgetRounds: Object.keys(budget.state().headRuns ?? {}).length,
        changedReviewRoundStats: changedLedger.stats,
        budgetReviewRoundStats: budgetLedger.stats,
        completedReviewRoundStats: completedLedger.stats,
      });
      return { ok: true };
    },
  },
];
