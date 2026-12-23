// Done-when: A ship-mode capsule on a preemptible host names its in-flight work (commits ⊕ uncommitted files) as a local checkpoint ref — on its interval and at once on the cloud's interruption notice — with no push and no credential.
// Done-when: HQ pulls that ref over its own door into its bare checkpoint store and records the newest checkpoint per goal (checkpoints.json · events checkpoint / checkpoint-notice).
// Done-when: The spot is lost (silent under a going-away fact) → its batch is lost at once and the goal is placed again on another host without spending an attempt.
// Done-when: HQ seeds the checkpoint commit into the next host's fleet checkout and the goal text starts with the resume preface — the next host continues from it to a PR branch that holds both spot commits and the uncommitted file.
// Done-when: The old code path (no checkpoint policy) places the same goal from main — both spot commits are lost.
//
// SPOT-WORK-CHECKPOINT-TO-HQ (0.4.12 P0 · 12-11: 11 spot workers vanished mid-work — AWS Server.SpotInstanceTermination, some
// unreachable over ssh — and the goals and branches on them were lost). The scene walks the REAL capsule snapshot ⊕ supervisor loop
// (src/worker/spot-checkpoint.ts), the REAL HQ pull ⊕ resume seed (spot-checkpoint-hq.ts live ports, the ssh hop swapped for a local
// path) and the REAL conductor place / harvest / checkpoint node bodies over the shipped policies, against real git repos in the
// universe: origin (bare) · the spot's fleet checkout · HQ's checkout · HQ's bare checkpoint store · the next host's fleet checkout.
// Live by default — no shadow mode.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCheckpoint, nodeHarvest, nodePlace, readCheckpointState, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, snapshotCheckpoint, spotCheckpointPolicyPath, startCapsuleCheckpointer, type CheckpointGit, type SpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-11T12:00:00Z');
const SPOT = 'spot-sim-ck';
const NEXT = 'hand-next';
const GOAL = 'CK-CELL';
const ENV = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
const git = (cwd: string, args: string[], env: Record<string, string> = {}): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...ENV, ...env } });
const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..');

export interface SpotCheckpointRun {
  readonly snapshot: { interval: string; notice: string; refOnSpot: boolean; noticeLine: string | null };
  readonly pull: { outcome: string; storeHasRef: boolean; event: string | null; reason: string | null };
  readonly lost: { batch: string; goal: string; cls: string | null; attempts: number };
  readonly waited: { outcome: string; launchedNext: boolean };
  readonly resume: { host: string | null; seededRef: boolean; preface: boolean; event: boolean };
  readonly next: { files: string[]; spotCommits: number };
}

interface World { readonly universe: string; readonly origin: string; readonly spot: string; readonly next: string; readonly hq: string }

export function makeWorld(universe: string): World {
  const origin = join(universe, 'origin.git'); const spot = join(universe, 'spot-fleet-repo'); const next = join(universe, 'next-fleet-repo'); const hq = join(universe, 'hq');
  mkdirSync(origin, { recursive: true }); git(origin, ['init', '-q', '--bare', '-b', 'main']);
  const seed = join(universe, 'seed'); mkdirSync(seed, { recursive: true }); git(seed, ['init', '-q', '-b', 'main']);
  writeFileSync(join(seed, 'README.md'), 'base\n'); git(seed, ['add', '-A']); git(seed, ['commit', '-q', '-m', 'base']);
  git(seed, ['remote', 'add', 'origin', origin]); git(seed, ['push', '-q', 'origin', 'main']);
  for (const c of [spot, next, hq]) git(universe, ['clone', '-q', origin, c]);
  return { universe, origin, spot, next, hq };
}

/** One run of the scene · `withCheckpoint` = the new code path (policy present) · false = the old one (no pull, no resume). */
export async function runSpotCheckpointScene(universe: string, withCheckpoint: boolean): Promise<SpotCheckpointRun> {
  const w = makeWorld(universe);
  const policy = loadFleetConductorPolicy();
  const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO_ROOT));
  const store = join(universe, 'hq-store', 'spot-checkpoints');
  const ck: SpotCheckpointPolicy = { ...shipped, capsule: { ...shipped.capsule, interruption: { ...shipped.capsule.interruption, noticeFile: join(universe, 'no-spot/notice.json') } }, hq: { ...shipped.hq, store } };
  const url = (host: string): string => (host === SPOT ? w.spot : w.next);

  // ── the conductor: one goal, first on the spot host ──
  const cdir = join(universe, 'conductor'); mkdirSync(cdir, { recursive: true });
  const text = writeGoal({ id: GOAL, version: '0.4.12', priority: 'P0', title: `${GOAL} title`, done: `${GOAL} works`, kind: 'implement', world: 'fleet' }, `${GOAL} brief`, policy);
  const goal: GoalRow = { id: GOAL, version: '0.4.12', kind: 'implement', world: 'fleet', priority: 'P0', title: `${GOAL} title`, done: `${GOAL} works`,
    route: 'goal', why: 'small cell', status: 'verified', attempts: 0, at: NOW.toISOString(), triedHosts: [], goal: text, brain: 'template' };
  writeFileSync(join(cdir, 'ledger.json'), JSON.stringify({ goals: { [GOAL]: goal }, batches: {}, pregates: {} }));
  const launches: Array<{ host: string; batch: string; goals: readonly BatchGoalRow[] }> = [];
  let hosts = [SPOT];
  let away = false;
  const ports: ConductorPorts = {
    boards: () => ['0.4.12'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
    hosts: (purpose) => (purpose === 'ta-launch' ? hosts : []),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host, batch, goals) => { launches.push({ host, batch, goals }); return { ok: true, detail: 'launched' }; },
    // the spot answers nothing once it is reclaimed · the next host's batch is still running
    readBatch: (host) => (host === SPOT && away ? { unreachable: 'ssh: connect to host port 22: Connection timed out' } : null),
    pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
    preemptible: (host) => host === SPOT,
    goingAway: (host) => away && host === SPOT,
    ...(withCheckpoint ? {
      fetchCheckpoints: (host: string) => liveFetchCheckpoints(host, { policy: ck, storeAbs: store, objectsFromAbs: w.hq, remoteRepo: '~/fleet-repo', url }),
      seedResume: (host: string, row: Parameters<NonNullable<ConductorPorts['seedResume']>>[1]) => liveSeedResume(host, row, { policy: ck, storeAbs: store, remoteRepo: '~/fleet-repo', url }),
    } : {}),
  };
  const d = (min: number): ConductorDeps => ({ now: new Date(NOW.getTime() + min * 60_000), dir: cdir, runId: 'sim', policy, ports, ...(withCheckpoint ? { checkpoint: ck } : {}) });

  // ① placed on the spot (ship mode)
  nodePlace(d(0));
  const baseSha = git(w.spot, ['rev-parse', 'HEAD']).trim();
  // ② the spot capsule works: two commits ⊕ one file not yet committed, in its own worktree
  const wt = join(universe, 'spot-capsule-wt');
  git(w.spot, ['worktree', 'add', '--detach', '-q', wt, baseSha]);
  writeFileSync(join(wt, 'a.ts'), 'export const a = 1;\n'); git(wt, ['add', '-A']); git(wt, ['commit', '-q', '-m', 'capsule: a']);
  writeFileSync(join(wt, 'b.ts'), 'export const b = 2;\n'); git(wt, ['add', '-A']); git(wt, ['commit', '-q', '-m', 'capsule: b']);
  writeFileSync(join(wt, 'c.ts'), 'export const c = 3; // not committed yet\n');
  const ckGit: CheckpointGit = (args, env = {}) => git(wt, [...args], env);
  const tmpIndex = join(universe, 'ckpt-index');
  const snap = (reason: string, force: boolean) => snapshotCheckpoint({ goalId: GOAL, baseSha, reason, refPrefix: ck.capsule.refPrefix, git: ckGit, tmpIndex, force });
  // the capsule supervisor loop with sim timers: the interval tick, then the notice poll
  const ticks: Array<{ ms: number; fn: () => void }> = [];
  const lines: string[] = [];
  let noticeUp = false;
  const loop = startCapsuleCheckpointer({ policy: ck.capsule, snapshot: snap, emit: l => lines.push(l),
    poll: async () => (noticeUp ? { action: 'terminate', time: '2026-12-11T12:12:00Z' } : null),
    timers: { every: (ms, fn) => { ticks.push({ ms, fn }); return () => undefined; } } });
  const interval = ticks.find(t => t.ms === ck.capsule.everyMin * 60_000)!; const poll = ticks.find(t => t.ms === ck.capsule.interruption.pollS * 1000)!;
  interval.fn();
  const intervalLine = lines.at(-1) ?? '';
  // HQ's first pull (due: never pulled)
  nodeCheckpoint(d(1));
  // ③ the cloud's notice: the poll sees it → forced snapshot at once
  noticeUp = true; away = true;
  poll.fn(); await new Promise(r => setTimeout(r, 0));
  loop.stop();
  const noticeLine = lines.find(l => l.startsWith('CHECKPOINT') && l.includes('interruption-notice')) ?? '';
  const spotRef = `${ck.capsule.refPrefix}${GOAL}`;
  const refOnSpot = git(w.spot, ['for-each-ref', spotRef]).trim() !== '';
  // ④ the race: the conductor's harvest sees the silent host under the going-away fact FIRST and loses the batch (goal → verified)
  hosts = [NEXT];
  nodeHarvest(d(1.2));
  const l1 = readLedger(d(1.2));
  const spotBatch = Object.values(l1.batches).find(b => b.host === SPOT)!;
  const lost = { batch: spotBatch.state, goal: l1.goals[GOAL]!.status, cls: l1.goals[GOAL]!.cls ?? null, attempts: l1.goals[GOAL]!.attempts };
  // the conductor's place runs before HQ's next pull: the goal waits for that pull (resume_wait_min) instead of starting from main
  const early = nodePlace(d(1.3));
  const waited = { outcome: String(early.outcome), launchedNext: launches.some(x => x.host === NEXT) };
  // ⑤ … and the pull still runs on the just-lost host (hq.after_lost_min · its ssh answered once more) → the notice checkpoint is on HQ
  const pullOut = nodeCheckpoint(d(1.5));
  const state = readCheckpointState({ dir: cdir });
  const events = existsSync(join(cdir, 'events.jsonl')) ? readFileSync(join(cdir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : [];
  const ckEvent = events.filter(e => e.kind === 'checkpoint' || e.kind === 'checkpoint-notice').at(-1);
  const storeHasRef = withCheckpoint && existsSync(store) && git(store, ['for-each-ref', `${ck.hq.fetchRefPrefix}${SPOT}/${GOAL}`]).trim() !== '';
  // ⑥ placed again on the next host — resumed from the checkpoint when there is one
  nodePlace(d(2));
  const l2 = readLedger(d(2));
  const placedNext = launches.find(x => x.host === NEXT);
  const g2 = l2.goals[GOAL]!;
  const seededRef = g2.resumedFrom ? git(w.next, ['for-each-ref', g2.resumedFrom.ref]).trim() !== '' : false;
  const events2 = readFileSync(join(cdir, 'events.jsonl'), 'utf8');
  const resume = { host: placedNext?.host ?? null, seededRef, preface: (placedNext?.goals[0]?.goal ?? '').startsWith('RESUME FROM CHECKPOINT'), event: events2.includes('"resume-seeded"') };
  // ⑦ the next host's capsule follows its goal: start at the checkpoint when the text names one, then its own commit → the PR branch
  const nwt = join(universe, 'next-capsule-wt');
  git(w.next, ['worktree', 'add', '--detach', '-q', nwt, 'origin/main']);
  // the capsule runs the exact start command its goal text gives (no command = nothing to resume) — the sim stands in for the agent,
  // never for the text: the sha comes from what HQ launched, not from the ledger
  const start = /`git merge --ff-only ([0-9a-f]{40})`/.exec(placedNext?.goals[0]?.goal ?? '')?.[1];
  if (start) git(nwt, ['merge', '-q', '--ff-only', start]);
  writeFileSync(join(nwt, 'd.ts'), 'export const d = 4;\n'); git(nwt, ['add', '-A']); git(nwt, ['commit', '-q', '-m', 'capsule: d (continued)']);
  git(nwt, ['branch', '-q', `fleet/${GOAL.toLowerCase()}`]);
  const files = git(nwt, ['ls-files']).trim().split('\n').filter(f => f !== 'README.md').sort();
  const spotCommits = git(nwt, ['log', '--format=%s', 'origin/main..HEAD']).split('\n').filter(s => s.startsWith('capsule: a') || s.startsWith('capsule: b')).length;
  return {
    snapshot: { interval: intervalLine.replace(/head=[0-9a-f]+/, 'head=<sha>'), notice: noticeLine.replace(/head=[0-9a-f]+/, 'head=<sha>'), refOnSpot,
      noticeLine: lines.find(l => l.startsWith('INTERRUPTION-NOTICE')) ?? null },
    pull: { outcome: String(pullOut.outcome), storeHasRef, event: (ckEvent?.kind as string | undefined) ?? null, reason: state.goals[GOAL]?.reason ?? null },
    lost, waited, resume, next: { files, spotCommits },
  };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-WORK-CHECKPOINT-TO-HQ',
  title: 'A spot capsule\'s in-flight work is pulled to HQ (no credential on the spot) and a goal lost with its spot resumes from it on the next host',
  async run(ctx) {
    ctx.recorder.step('spot-work-checkpoint');
    const now = await runSpotCheckpointScene(join(ctx.universeRoot, 'new'), true);
    const old = await runSpotCheckpointScene(join(ctx.universeRoot, 'old'), false);
    const checks = [
      { ok: eq(now.snapshot, { interval: 'CHECKPOINT CK-CELL ref=refs/elanous-checkpoint/CK-CELL head=<sha> reason=interval',
        notice: 'CHECKPOINT CK-CELL ref=refs/elanous-checkpoint/CK-CELL head=<sha> reason=interruption-notice action=terminate time=2026-12-11T12:12:00Z',
        refOnSpot: true, noticeLine: 'INTERRUPTION-NOTICE action=terminate time=2026-12-11T12:12:00Z' }), reason: 'the capsule did not name its work on the interval and at once on the notice' },
      { ok: eq(now.pull, { outcome: 'ok', storeHasRef: true, event: 'checkpoint-notice', reason: 'interruption-notice action=terminate time=2026-12-11T12:12:00Z' }), reason: 'HQ did not pull the notice checkpoint into its store' },
      { ok: eq(now.lost, { batch: 'lost', goal: 'verified', cls: 'infra', attempts: 0 }), reason: 'the reclaimed spot\'s goal was not placed again at once without an attempt' },
      { ok: eq(now.waited, { outcome: 'none', launchedNext: false }) && eq(old.waited, { outcome: 'placed', launchedNext: true }),
        reason: 'a goal lost with its spot did not wait for the last checkpoint pull (or the old path waited)' },
      { ok: eq(now.resume, { host: 'hand-next', seededRef: true, preface: true, event: true }), reason: 'the next host was not seeded with the checkpoint and told to resume' },
      { ok: eq(now.next, { files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'], spotCommits: 2 }), reason: 'the continued PR branch does not hold the spot\'s two commits and its uncommitted file' },
      { ok: eq(old.resume, { host: 'hand-next', seededRef: false, preface: false, event: false }) && eq(old.next, { files: ['d.ts'], spotCommits: 0 }) && old.pull.storeHasRef === false,
        reason: 'the old path (no checkpoint) did not lose the spot work — the scene does not show the difference' },
    ];
    for (const check of checks) ctx.recorder.event('spot-work-checkpoint.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify({ now, old }).slice(0, 2000)}`, reason: failed.reason } : { ok: true };
  },
}];
