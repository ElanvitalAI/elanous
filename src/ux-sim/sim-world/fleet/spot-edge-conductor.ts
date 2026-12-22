// SPOT-EDGE-SCENES (0.4.12 · OP) — the fleet-conductor half of the SPOT-EDGE bundle: ⓐ notice → clean parking · ⓑ instant vanish
// without notice · ⓒ reclaimed while writing the checkpoint · ⓜ the same goal reclaimed again and again.
//
// S: 12-11 eleven spot workers vanished mid-work; SPOT-WORK-CHECKPOINT-TO-HQ (#45340) proved the clean path once (notice → checkpoint
//    → requeue → resume). C: the edges around it (no notice · torn checkpoint · repeat reclaims) were never walked. Q: what does the
//    REAL code do at each edge? A: synthetic events over the real conductor nodes (place · harvest · checkpoint), the real guardian
//    watch (nodeWatch → going-away fact) and the real reader the live conductor uses (readGoingAwayFacts), real git repos for the
//    checkpoint. Stand-ins only at external boundaries: the clock, the cloud/ssh actuator answer, the launch call.
// A scene whose real behaviour misses the expectation returns ok:false with a literal reason — the expect row marks it red (xfail)
// with the proposed cell named there. Honest table over green. Live by default — no shadow mode.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCheckpoint, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { emptyFleet, loadSpotPolicy, nodeWatch, saveFleet, spotEndedSince, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { readGoingAwayFacts } from '../../../worker/fleet-pool-live.js';
import { loadSpotCheckpointPolicy, snapshotCheckpoint, spotCheckpointPolicyPath, type SpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';
import { runSpotCheckpointScene } from './spot-work-checkpoint.js';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..');
const ENV = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
export const git = (cwd: string, args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...ENV } });
const at = (base: Date, min: number): Date => new Date(base.getTime() + min * 60_000);

// ── shared: one conductor with one cell goal ────────────────────────────────────────────────────────────────────────
interface Rig {
  readonly dir: string;
  readonly launches: Array<{ host: string; batch: string; goals: readonly BatchGoalRow[] }>;
  hosts: string[];
  silent: Set<string>;
  away: (host: string, now: Date) => boolean;
  readonly d: (now: Date) => ConductorDeps;
}

export function rig(dir: string, goalId: string, isSpot: (h: string) => boolean, extra: Partial<ConductorPorts> = {}, checkpoint?: SpotCheckpointPolicy): Rig {
  mkdirSync(dir, { recursive: true });
  const policy = loadFleetConductorPolicy();
  const text = writeGoal({ id: goalId, version: '0.4.12', priority: 'P0', title: `${goalId} title`, done: `${goalId} works`, kind: 'implement', world: 'fleet' }, `${goalId} brief`, policy);
  const goal: GoalRow = { id: goalId, version: '0.4.12', kind: 'implement', world: 'fleet', priority: 'P0', title: `${goalId} title`, done: `${goalId} works`,
    route: 'goal', why: 'small cell', status: 'verified', attempts: 0, at: '2026-12-11T12:00:00.000Z', triedHosts: [], goal: text, brain: 'template' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goalId]: goal }, batches: {}, pregates: {} }));
  const r: Rig = {
    dir, launches: [], hosts: [], silent: new Set(), away: () => false,
    d: (now) => ({ now, dir, runId: 'sim', policy, ports, ...(checkpoint ? { checkpoint } : {}) }),
  };
  let tickNow = new Date(0);
  const ports: ConductorPorts = {
    boards: () => ['0.4.12'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
    hosts: (purpose) => (purpose === 'ta-launch' ? r.hosts : []),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host, batch, goals) => { r.launches.push({ host, batch, goals }); return { ok: true, detail: 'launched' }; },
    readBatch: (host) => (r.silent.has(host) ? { unreachable: 'ssh: connect to host port 22: Connection timed out' } : null),
    pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
    preemptible: isSpot,
    goingAway: (host) => r.away(host, tickNow),
    ...extra,
  };
  const base = r.d;
  (r as { d: Rig['d'] }).d = (now) => { tickNow = now; return base(now); };
  return r;
}

const goalOf = (r: Rig, id: string, now: Date): GoalRow => readLedger(r.d(now)).goals[id]!;
const batchOn = (r: Rig, host: string, now: Date) => Object.values(readLedger(r.d(now)).batches).find(b => b.host === host) ?? null;

// ── ⓐ 2-min notice → clean parking ──────────────────────────────────────────────────────────────────────────────────
export async function sceneA(universe: string) {
  const run = await runSpotCheckpointScene(universe, true);
  return {
    lost: run.lost, waited: run.waited, resume: run.resume, files: run.next.files, spotCommits: run.next.spotCommits,
    ok: run.lost.batch === 'lost' && run.lost.attempts === 0 && run.waited.outcome === 'none' && run.resume.seededRef && run.resume.preface
      && run.resume.host === 'hand-next' && JSON.stringify(run.next.files) === JSON.stringify(['a.ts', 'b.ts', 'c.ts', 'd.ts']) && run.next.spotCommits === 2,
  };
}

// ── ⓑ instant vanish without notice ─────────────────────────────────────────────────────────────────────────────────
/** The guardian watch sees the cloud say «terminated» (no notice) and writes the going-away fact; the conductor's next harvest reads
 *  it through the live reader (readGoingAwayFacts at the tick's clock). `harvestAfterWatchMin` = minutes from the watch to that harvest
 *  (fleet-conductor trigger cron 3-59/10 · guardian watch every minute → 0..9). Returns the tick at which the batch was lost. */
export async function sceneBTimeline(universe: string, seed: number, harvestAfterWatchMin: number) {
  const spot = `spot-b${seed}`;
  const t0 = new Date('2026-12-11T12:03:00.000Z');
  const vanish = at(t0, 2); const watchAt = at(vanish, 1);
  // guardian side: a ready spot row, the cloud answers terminated, no notice file
  const res = join(universe, 'res');
  const spotPol = loadSpotPolicy();
  const pol = { ...spotPol, watch: { ...spotPol.watch, concurrency: 2, deadlineS: 2, writeReserveS: 0.2 } };
  const offer = pol.offers[0]!;
  const row: SpotWorker = { host: spot, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone, type: offer.type,
    instanceId: `i-${spot}`, publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd, state: 'ready', launchedAt: t0.toISOString(), stateAt: t0.toISOString() };
  saveFleet({ root: res, now: t0 }, { ...emptyFleet(), workers: [row] });
  const awayDir = join(res, pol.goingAway.dir);
  // conductor side: the goal placed on the spot at t0
  const r = rig(join(universe, 'conductor'), 'VANISH-CELL', h => h.startsWith('spot-'),
    { machineEnded: (host, since) => spotEndedSince(res, host, since) });
  r.away = (host, now) => readGoingAwayFacts(awayDir, now.getTime()).has(host);
  r.hosts = [spot];
  nodePlace(r.d(t0));
  r.hosts = ['hand-next'];   // the reclaimed spot leaves the placement purpose
  r.silent.add(spot);
  await nodeWatch({ root: res, now: watchAt, policy: pol, facts: { register() {}, retire() {} }, meter() {},
    spotAsync: async (step: string) => (step === 'cloud' ? { status: 0, stdout: JSON.stringify({ state: 'terminated', reason: 'Server.SpotInstanceTermination' }), stderr: '' }
      : { status: 1, stdout: '', stderr: '' }) } as unknown as SpotDeps);
  const factWritten = existsSync(join(awayDir, `${spot}.json`));
  const fact = factWritten ? JSON.parse(readFileSync(join(awayDir, `${spot}.json`), 'utf8')) as { goneBy: string } : null;
  // harvest ticks every 10 minutes from the first one after the watch
  let lostTick: number | null = null; let lostAtMin: number | null = null;
  for (let tick = 1; tick <= 3 && lostTick === null; tick++) {
    const now = at(watchAt, harvestAfterWatchMin + (tick - 1) * 10);
    nodeHarvest(r.d(now));
    if (batchOn(r, spot, now)?.state === 'lost') { lostTick = tick; lostAtMin = Math.round((now.getTime() - vanish.getTime()) / 60_000); }
  }
  const g = goalOf(r, 'VANISH-CELL', at(watchAt, 40));
  return { factWritten, goneByMinAfterWatch: fact ? (Date.parse(fact.goneBy) - watchAt.getTime()) / 60_000 : null, lostTick, lostAtMin,
    goal: { status: g.status, attempts: g.attempts, cls: g.cls ?? null } };
}

// ── ⓒ reclaimed while writing the checkpoint (torn object) ──────────────────────────────────────────────────────────
export async function sceneC(universe: string) {
  const SPOT = 'spot-ck-torn'; const NEXT = 'hand-next'; const GOAL = 'TORN-CELL';
  const origin = join(universe, 'origin.git'); const spotRepo = join(universe, 'spot-fleet-repo'); const nextRepo = join(universe, 'next-fleet-repo'); const hq = join(universe, 'hq');
  mkdirSync(origin, { recursive: true }); git(origin, ['init', '-q', '--bare', '-b', 'main']);
  const seed = join(universe, 'seed'); mkdirSync(seed, { recursive: true }); git(seed, ['init', '-q', '-b', 'main']);
  writeFileSync(join(seed, 'README.md'), 'base\n'); git(seed, ['add', '-A']); git(seed, ['commit', '-q', '-m', 'base']);
  git(seed, ['remote', 'add', 'origin', origin]); git(seed, ['push', '-q', 'origin', 'main']);
  for (const c of [spotRepo, nextRepo, hq]) git(universe, ['clone', '-q', origin, c]);
  const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO_ROOT));
  const store = join(universe, 'hq-store', 'spot-checkpoints');
  const ck: SpotCheckpointPolicy = { ...shipped, hq: { ...shipped.hq, store } };
  const url = (host: string): string => (host === SPOT ? spotRepo : nextRepo);
  let away = false;
  const r = rig(join(universe, 'conductor'), GOAL, h => h === SPOT, {
    fetchCheckpoints: (host: string) => liveFetchCheckpoints(host, { policy: ck, storeAbs: store, objectsFromAbs: hq, remoteRepo: '~/fleet-repo', url }),
    seedResume: (host, row) => liveSeedResume(host, row, { policy: ck, storeAbs: store, remoteRepo: '~/fleet-repo', url }),
  }, ck);
  r.away = (host) => away && host === SPOT;
  const T = new Date('2026-12-11T12:00:00.000Z');
  r.hosts = [SPOT];
  nodePlace(r.d(T));
  const baseSha = git(spotRepo, ['rev-parse', 'HEAD']).trim();
  const wt = join(universe, 'spot-capsule-wt');
  git(spotRepo, ['worktree', 'add', '--detach', '-q', wt, baseSha]);
  const snap = (reason: string, force: boolean) => snapshotCheckpoint({ goalId: GOAL, baseSha, reason, refPrefix: ck.capsule.refPrefix,
    git: (args, env = {}) => execFileSync('git', [...args], { cwd: wt, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...ENV, ...env } }),
    tmpIndex: join(universe, 'ckpt-index'), force });
  // interval checkpoint: a.ts committed → HQ pulls it
  writeFileSync(join(wt, 'a.ts'), 'export const a = 1;\n'); git(wt, ['add', '-A']); git(wt, ['commit', '-q', '-m', 'capsule: a']);
  const first = snap('interval', false);
  nodeCheckpoint(r.d(at(T, 1)));
  // more work, then the notice snapshot — the machine dies while writing it: the ref names a commit whose object is torn (0 bytes)
  writeFileSync(join(wt, 'b.ts'), 'export const b = 2;\n'); git(wt, ['add', '-A']); git(wt, ['commit', '-q', '-m', 'capsule: b']);
  const torn = snap('interruption-notice action=terminate time=2026-12-11T12:05:00Z', true);
  if (torn.head) { const p = join(spotRepo, '.git', 'objects', torn.head.slice(0, 2), torn.head.slice(2)); if (existsSync(p)) { execFileSync('chmod', ['u+w', p]); writeFileSync(p, ''); } }
  away = true; r.hosts = [NEXT]; r.silent.add(SPOT);
  nodeHarvest(r.d(at(T, 1.2)));
  const pull = nodeCheckpoint(r.d(at(T, 1.5)));
  const events = readFileSync(join(r.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  const pullFailed = events.some(e => e.kind === 'checkpoint-pull-failed' && e.host === SPOT);
  let placeErr: string | null = null;
  try { nodePlace(r.d(at(T, 1.5 + ck.hq.resumeWaitMin + 0.5))); } catch (e) { placeErr = e instanceof Error ? e.message.split('\n')[0]! : String(e); }
  const g = goalOf(r, GOAL, at(T, 6));
  const placedNext = r.launches.find(x => x.host === NEXT);
  const start = /`git merge --ff-only ([0-9a-f]{40})`/.exec(placedNext?.goals[0]?.goal ?? '')?.[1] ?? null;
  let files: string[] = [];
  if (placedNext) {
    const nwt = join(universe, 'next-capsule-wt');
    git(nextRepo, ['worktree', 'add', '--detach', '-q', nwt, 'origin/main']);
    try { if (start) git(nwt, ['merge', '-q', '--ff-only', start]); } catch (e) { placeErr ??= `next host merge: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`; }
    files = git(nwt, ['ls-files']).trim().split('\n').filter(f => f !== 'README.md').sort();
  }
  return { firstRef: !!first.ref, tornHead: !!torn.head, pull: String(pull.outcome), pullFailed, placeErr,
    resumed: g.resumedFrom ? g.resumedFrom.head === first.head : null, placedOn: placedNext?.host ?? null, status: g.status, files };
}

// ── ⓜ requeue loop: the same goal reclaimed on spot after spot ──────────────────────────────────────────────────────
export function sceneM(universe: string, seed: number) {
  const GOAL = 'LOOP-CELL'; const FIXED = 'hand-fixed';
  const r = rig(join(universe, 'conductor'), GOAL, h => h.startsWith('spot-'));
  r.away = (host) => host.startsWith('spot-');
  const requeueMax = loadFleetConductorPolicy().infraFailure.requeueMax;
  const placements: string[] = [];
  let end: 'fixed' | 'card' | 'open' = 'open';
  const T = new Date('2026-12-11T12:03:00.000Z');
  for (let i = 0; i < requeueMax + 4; i++) {
    const now = at(T, i * 10);
    // a fresh spot every round (the guardian replaces the reclaimed one) — listed first, as the live host list does for a new spot
    r.hosts = [`spot-m${seed}-${i}`, FIXED];
    nodePlace(r.d(now));
    const g = goalOf(r, GOAL, now);
    if (g.status !== 'placed') { end = g.status === 'card' || g.status === 'carded' ? 'card' : 'open'; break; }
    placements.push(g.host!);
    if (g.host === FIXED) { end = 'fixed'; break; }
    r.silent.add(g.host!);
    nodeHarvest(r.d(at(now, 5)));
    const after = goalOf(r, GOAL, at(now, 5));
    if (after.status === 'card' || after.status === 'carded') { end = 'card'; break; }
  }
  const g = goalOf(r, GOAL, at(T, 200));
  return { requeueMax, spotPlacements: placements.filter(h => h.startsWith('spot-')).length, demotedToFixed: end === 'fixed', end,
    goal: { status: g.status, cls: g.cls ?? null, attempts: g.attempts, infraRequeues: g.infraRequeues ?? 0 } };
}

// ── scenes ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type Ctx = Parameters<SimWorldScenario['run']>[0];
const fail = (reason: string, data: unknown) => ({ ok: false as const, reason, diff: `${reason} — ${JSON.stringify(data).slice(0, 1800)}` });

export const SPOT_EDGE_REASON = {
  B: 'a spot that vanishes without notice is lost only after placement.unreachable_ticks — the going-away fact expires at goneBy (watch + going_away.gone_grace_s) before the next 10-minute conductor harvest reads it',
  M: 'a goal reclaimed on spot after spot is never demoted to a fixed host — it is placed on a fresh spot every time until infra_failure.requeue_max, then cards',
} as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-EDGE-A',
    title: 'ⓐ 2-min notice → clean parking: capsule checkpoint → batch lost at once without an attempt → the next host resumes from it',
    async run(ctx: Ctx) {
      ctx.recorder.step('spot-edge-a');
      const o = await sceneA(join(ctx.universeRoot, `edge-a-s${ctx.seed}`));
      ctx.recorder.event('spot-edge.a', o as unknown as Record<string, unknown>);
      return o.ok ? { ok: true } : fail('the notice path did not park the work and resume it on the next host', o);
    },
  },
  {
    id: 'SPOT-EDGE-B',
    title: 'ⓑ instant vanish without notice: the cloud says terminated → going-away fact → the conductor loses the batch on its next harvest',
    async run(ctx: Ctx) {
      ctx.recorder.step('spot-edge-b');
      // the live cadence: watch every minute, conductor at 3-59/10 → the next harvest lands 0..9 minutes after the watch (seed picks one
      // in the window that lies beyond going_away.gone_grace_s) · control: a harvest inside the grace window
      const grace = loadSpotPolicy().goingAway.goneGraceS / 60;
      const lag = Math.ceil(grace) + 1 + (ctx.seed % Math.max(1, 9 - Math.ceil(grace) - 1));
      const live = await sceneBTimeline(join(ctx.universeRoot, `edge-b-s${ctx.seed}`), ctx.seed, lag);
      const control = await sceneBTimeline(join(ctx.universeRoot, `edge-b-ctl-s${ctx.seed}`), ctx.seed, Math.min(1, grace / 2));
      const o = { lagMin: lag, live, control };
      ctx.recorder.event('spot-edge.b', o as unknown as Record<string, unknown>);
      if (!live.factWritten || live.goal.attempts !== 0 || live.lostTick === null) return fail('the vanished spot was never lost or its goal spent an attempt', o);
      return live.lostTick === 1 ? { ok: true } : fail(SPOT_EDGE_REASON.B, o);
    },
  },
  {
    id: 'SPOT-EDGE-C',
    title: 'ⓒ reclaimed while writing the notice checkpoint (torn object): HQ\'s pull fails cleanly and the goal resumes from the last intact checkpoint',
    async run(ctx: Ctx) {
      ctx.recorder.step('spot-edge-c');
      const o = await sceneC(join(ctx.universeRoot, `edge-c-s${ctx.seed}`));
      ctx.recorder.event('spot-edge.c', o as unknown as Record<string, unknown>);
      const ok = o.firstRef && o.tornHead && o.pullFailed && o.placeErr === null && o.placedOn === 'hand-next' && o.resumed === true && JSON.stringify(o.files) === JSON.stringify(['a.ts']);
      return ok ? { ok: true } : fail('a torn notice checkpoint did not fall back to the last intact checkpoint', o);
    },
  },
  {
    id: 'SPOT-EDGE-M',
    title: 'ⓜ requeue loop: the same goal reclaimed N times → bounded (attempt cap) and demoted to a fixed host',
    async run(ctx: Ctx) {
      ctx.recorder.step('spot-edge-m');
      const o = sceneM(join(ctx.universeRoot, `edge-m-s${ctx.seed}`), ctx.seed);
      ctx.recorder.event('spot-edge.m', o as unknown as Record<string, unknown>);
      if (o.end === 'open') return fail('the requeue loop did not end inside requeue_max + 4 rounds', o);
      return o.demotedToFixed ? { ok: true } : fail(SPOT_EDGE_REASON.M, o);
    },
  },
];
