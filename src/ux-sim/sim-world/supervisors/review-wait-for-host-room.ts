// REVIEW-WAIT-FOR-HOST-ROOM: the review loop's real tick against a real git remote (refs/pull/<n>/head) and the placement rule that the
// started review body uses. Only the review process itself is replaced by a recorder.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { placementRoom, type PlacementHost } from '../../../agent-substrate/review-placement.js';
import { countsSameHeadRun, emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { TickReport } from '../../../loop-agent/runtime-types.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

const AT = Date.parse('2026-12-22T06:38:00Z');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@elanous.local', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** A PR host with one commit per push. `push` moves refs/pull/<pr>/head as GitHub does. */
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
  const started: string[] = [], mail: string[] = [];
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
    landQueueP0: () => new Set(), judgeRequests: () => [], trainRequests: () => [], p0GreenWaits: () => [], proactiveGreenWaits: () => [],
    decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
      claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture reviewer available' }),
    result: () => null, alive: () => true, logTail: () => '',
    // The guardian's capacity table is this machine's own state, so the order of the offered hosts stands in for it.
    hostRoom: () => placementRoom({ localHost: 'hq', hosts }, request => request.candidates.map(c => c.host)),
    post: (_key, _to, body) => { mail.push(body); return null; },
    ...over,
  };
  delete (deps as { fleetRoom?: unknown }).fleetRoom;
  delete (deps as { production?: unknown }).production;
  delete (deps as { directRounds?: unknown }).directRounds;
  const tick = async (): Promise<TickReport> => {
    const { report } = await supervisorTick(card, createReviewLoopBody(env, deps), { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(clock), root);
    deepStrictEqual([report.error, report.failed], [undefined, []]);
    clock += 10 * 60_000;
    return report;
  };
  return { tick, started, mail, state: () => readReviewLoopState(home),
    seed: (state: Partial<ReturnType<typeof emptyReviewLoopState>>) => ok(writeReviewLoopState(home, { ...emptyReviewLoopState(), ...state })),
    learn: (headNow: NonNullable<ReturnType<typeof emptyReviewLoopState>['headNow']>) => ok(writeReviewLoopState(home, { ...emptyReviewLoopState(), headNow })) };
}

const host = (name: string, cap: number, inflight = 0): PlacementHost => ({ host: name, route: 'review', cap, load1: 1, ncpu: 16, inflight });

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'REVIEW-WAIT-FOR-HOST-ROOM',
    title: 'With no host room no review starts or is charged, and the same heads start once a host has room',
    async run({ universeRoot, seed }) {
      const remote = pullHost(universeRoot);
      const rows = [0, 1, 2, 3].map(i => ({ pr: 52000 + seed + i, head: remote.push(52000 + seed + i, `pr ${i}`) }));
      const hosts = [host('msb1', 8, 8)];
      const f = fixture(universeRoot, rows, remote.work, hosts);
      for (let i = 0; i < 3; i++) await f.tick();
      const held = f.state();
      deepStrictEqual([f.started, held.runs, held.retries, held.headRuns ?? {}, f.mail], [[], [], {}, {}, []]);
      deepStrictEqual([held.kpi?.review_waiting, (held.kpi as { host_room?: number }).host_room], [4, 0]);
      // Three free places for four waiting heads: three start, the fourth waits without a run.
      hosts[0] = host('msb1', 8, 5);
      await f.tick();
      deepStrictEqual(f.started.length, 3);
      ok(f.started.every(s => rows.some(r => s === `${r.pr}@${r.head}`)));
      deepStrictEqual(f.state().runs.length, 3);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-WAIT-CURRENT-HEAD',
    title: 'A PR pushed while it waited is reviewed on the head it has now',
    async run({ universeRoot, seed }) {
      const remote = pullHost(universeRoot);
      const moved = 53000 + seed, still = moved + 1;
      const old = remote.push(moved, 'first');
      const kept = remote.push(still, 'untouched');
      const now = remote.push(moved, 'fix pushed while waiting');
      const f = fixture(universeRoot, [{ pr: moved, head: old }, { pr: still, head: kept }], remote.work, [host('msb1', 8)]);
      await f.tick();
      deepStrictEqual([...f.started].sort(), [`${moved}@${now}`, `${still}@${kept}`]);
      // The remote cannot be read: the waits keep the heads they were asked on, and reviews still start.
      const dark = fixture(join(universeRoot, 'dark'), [{ pr: moved, head: old }], join(universeRoot, 'missing'), [host('msb1', 8)]);
      await dark.tick();
      deepStrictEqual(dark.started, [`${moved}@${old}`]);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-WAIT-KEEPS-BOUND-HEAD',
    title: 'A judgment on a landed head keeps that head, and a GREEN never moves to a pushed head',
    async run({ universeRoot, seed }) {
      const remote = pullHost(universeRoot);
      const landed = 54000 + seed, green = landed + 1, since = new Date(AT).toISOString();
      const landedHead = remote.push(landed, 'landed'), greenHead = remote.push(green, 'green');
      const later = remote.push(landed, 'later'), pushed = remote.push(green, 'pushed after the GREEN');
      const f = fixture(universeRoot, [], remote.work, [host('msb1', 8)], {
        judgeRequests: () => [{ pr: landed, head: landedHead, since, scope: 'core', postLand: true }],
        p0GreenWaits: () => [{ pr: green, head: greenHead, since }],
      });
      await f.tick();
      deepStrictEqual(f.started, [`${landed}@${landedHead}`]);
      // The same after earlier runs taught the loop the newer heads, with the remote unreadable.
      const known = fixture(join(universeRoot, 'known'), [], join(universeRoot, 'missing'), [host('msb1', 8)], {
        judgeRequests: () => [{ pr: landed, head: landedHead, since, scope: 'core', postLand: true }],
        p0GreenWaits: () => [{ pr: green, head: greenHead, since }],
      });
      known.learn({ [landed]: { old: landedHead, now: later, at: since }, [green]: { old: greenHead, now: pushed, at: since } });
      await known.tick();
      deepStrictEqual(known.started, [`${landed}@${landedHead}`]);
      // Both newer heads already have a review: the landed head is still reviewed, and the GREEN wait starts nothing.
      const reviewed = fixture(join(universeRoot, 'reviewed'), [], remote.work, [host('msb1', 8)], {
        judgeRequests: () => [{ pr: landed, head: landedHead, since, scope: 'core', postLand: true }],
        p0GreenWaits: () => [{ pr: green, head: greenHead, since }],
        result: (_pr, head) => head === later || head === pushed ? { verdict: 'warn', reviewer: 'terra', security: [], mustFix: [], shouldFix: [] } : null,
      });
      reviewed.learn({ [landed]: { old: landedHead, now: later, at: since }, [green]: { old: greenHead, now: pushed, at: since } });
      await reviewed.tick();
      deepStrictEqual(reviewed.started, [`${landed}@${landedHead}`]);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-UNREAD-RUN-NOT-CHARGED',
    title: 'A run that found no host, a replaced head or no GitHub budget read nothing, so it does not count toward the same-head cap',
    async run({ universeRoot, seed }) {
      const remote = pullHost(universeRoot);
      const pr = 55000 + seed, head = remote.push(pr, 'only head'), later = 'f'.repeat(40);
      const ended = (name: string, log: string) => fixture(join(universeRoot, name), [{ pr, head }], join(universeRoot, 'unreadable-remote'),
        [host('msb1', 8)], { alive: () => false, logTail: () => log });
      // This has held since the count exists (12-13), so no head is stuck at the cap from earlier «no host» runs.
      deepStrictEqual(countsSameHeadRun('review-placement-unavailable'), false);
      const noHost = ended('no-host', '{"refusal":"review-placement-unavailable"}');
      for (let i = 0; i < 8; i++) await noHost.tick();
      deepStrictEqual(noHost.state().headRuns ?? {}, {});
      ok(noHost.started.length > 3, `started ${noHost.started.length}`);
      // The run reports the head the PR has now: that head starts next, and the shared count of the PR's diff stays empty.
      const moved = ended('moved', `{"headCommit":"${later}"}`);
      for (let i = 0; i < 3; i++) await moved.tick();
      deepStrictEqual([moved.started, moved.state().headRuns ?? {}], [[`${pr}@${head}`, `${pr}@${later}`], {}]);
      // The reviewer mix names the same event differently (12-22: 7 PRs sat at the cap although no reviewer had ever read them).
      const mix = ended('moved-in-mix', `{"refusal":"reviewer-mix-head-changed","stale":true,"expectedHeadCommit":"${head}","headCommit":"${later}"}`);
      for (let i = 0; i < 3; i++) await mix.tick();
      deepStrictEqual([mix.started, mix.state().headRuns ?? {}], [[`${pr}@${head}`, `${pr}@${later}`], {}]);
      // A security judgment asked for the replaced head ends the same way: one run, no round, and it is not started again.
      const asked = fixture(join(universeRoot, 'judge-asked'), [], join(universeRoot, 'unreadable-remote'), [host('msb1', 8)], { alive: () => false,
        judgeRequests: () => [{ pr, head, since: new Date(AT).toISOString(), scope: 'security-4', postLand: true }],
        logTail: () => `{"refusal":"reviewer-mix-head-changed","stale":true,"expectedHeadCommit":"${head}","headCommit":"${later}"}` });
      for (let i = 0; i < 4; i++) await asked.tick();
      deepStrictEqual([asked.started, asked.state().headRuns ?? {}], [[`${pr}@${head}`], {}]);
      // Our own GitHub budget refusing the read is no round of the PR.
      const budget = ended('budget', '{"refusal":"github-budget-refused","failureReason":"github-budget-refused: 1001/1000 per hour"}');
      for (let i = 0; i < 8; i++) await budget.tick();
      deepStrictEqual(budget.state().headRuns ?? {}, {});
      ok(budget.started.length > 3, `started ${budget.started.length}`);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-UNREAD-RUN-RETURNED',
    title: 'A PR an older build held after unread runs starts again, once; a PR whose runs were real stays held',
    async run({ universeRoot, seed }) {
      const remote = pullHost(universeRoot);
      const unread = { pr: 56000 + seed, head: '' }, real = { pr: 57000 + seed, head: '' };
      unread.head = remote.push(unread.pr, 'never read'); real.head = remote.push(real.pr, 'read three times');
      const stateRoot = join(universeRoot, 'held');
      const loop = fixture(stateRoot, [unread, real], remote.work, [host('msb1', 8)]);
      const io = liveReviewIo(stateRoot); ok(io);
      const times = [3, 2, 1].map(h => new Date(AT - h * 3_600_000));
      for (const at of times) for (const [p, refused] of [[unread, 'reviewer-mix-head-changed'], [real, 'input-too-large']] as const) {
        const row = recordReviewResult(io, { ...p, actor: 'fixture', via: 'review-loop', reviewer: 'terra', reviewed: false, verdict: null, failed: false, refused, failureReason: `failed: ${refused}` }, at); ok(row.ok, JSON.stringify(row));
      }
      const last = times[2]!.toISOString();
      const held = (p: typeof unread) => `${p.pr}@${p.head.slice(0, 12)}`;
      loop.seed({ headRuns: { [held(unread)]: { n: 3, at: last }, [held(real)]: { n: 3, at: last } } });
      await loop.tick();
      deepStrictEqual(loop.started, [`${unread.pr}@${unread.head}`]);
      const after = loop.state();
      deepStrictEqual([after.unreadRunsReturned, after.headRuns?.[held(unread)]?.n, after.headRuns?.[held(real)]?.n], [true, 0, 3]);
      return { ok: true };
    },
  },
];
