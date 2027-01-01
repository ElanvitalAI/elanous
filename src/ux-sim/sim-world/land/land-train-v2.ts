// LAND-TRAIN v2 (0.4.5 P0 · 대표 12-04 06:43 «열차 그래프 v2 도 바로 시작») — the real graphs/land/train.yaml (v2) run by the graph
// runner over a fake world: commits are named by the set of PRs in their tree, so «main moved to exactly train k» is checkable.
// Done when: a timeout red is retried by the brain and lands · a red that names the car's own type error is the culprit · with
//            no brain the v1 heuristic decides (deterministic fallback).
// Done when: a culprit goes through autopsy@1, one lesson line is written and a later car on the same path rides with a lower p.
// Done when: security review PASS boards · FAIL blocks its head (LAND-TRAIN-HOLD-REVIEW-REQUIRED 12-05) · a real security-4 defect is a stacked-fix
//            HOLD · a security car with no review door is left out with its reason (no person is asked) · a review with no
//            verdict (reviewer down) is transport: the car parks with a backoff, no card (LAND-TRAIN-EDGE-HOLD-NO-HOTLOOP).
// Done when: the train manager preserves train size after main-red in the run ledger and moves shards off a failing host.
// Done when: train k+1's check starts on «main ⊕ k»; it is reused when k lands exactly, rebuilt when k is red (seeds 1..3).
// Edge: a shard preempted on a spot host is unmeasured — cars go back, no culprit.
// Done when: a 30-PR queue (2 bad · 2 flaky) lands as many, sooner, than the v1 path of the same graph (no brain · no speculation).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failureReasonFromLog } from '../../../kit/review-loop/index.js';
import { loadReviewStagePolicy, memoryReviewLedgerStore, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { dispatchTrainReview, trainReviewVerdict } from '../../../land-graph/train/review-dispatch.js';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { runLandTrain, type CheckResult, type PoolHost, type ReviewResult, type ShardResult, type TrainPorts, type TrainRunResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car, type ShardKind } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

// LAND-TRAIN-BATCH-RESTORE: the sim clock starts at 0 — history events carry that time so the supervisor's window keeps them
const SIM_T0 = new Date(0).toISOString();
const repoRoot = join(import.meta.dir, '../../../..');
const policy = () => parseLandTrainPolicy(readFileSync(join(repoRoot, 'graphs/policies/land-train.yaml'), 'utf8'));
const situations = () => parseTrainSituations(readFileSync(join(repoRoot, 'graphs/land/train-situations.yaml'), 'utf8'));

function car(pr: number, files: string[], extra: Partial<Car> = {}): Car {
  const head = pr.toString(16).padStart(40, '0');
  return { pr, head, files, changedLines: 40, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, ...extra };
}

interface WorldOpts {
  bad?: ReadonlySet<number>;
  /** first check carrying this car fails with a timeout naming the car's own first file */ flakyOnce?: ReadonlySet<number>;
  /** v2 ports (shards · speculation · brain · history · situations) — false = the v1 path of the same graph */ v2?: boolean;
  brain?: boolean;
  pool?: PoolHost[];
  /** shards on these hosts always fail red (a broken host) */ brokenHosts?: ReadonlySet<string>;
  /** shards on spot hosts are preempted */ preemptSpot?: boolean;
  history?: Record<string, unknown>[];
  security?: Record<number, ReviewResult>;
  /** security cars but no review door at all (nothing can decide: the car is left out) */
  noReviewDoor?: boolean;
}

/** commit / main id = the sorted PRs in its tree ("t:" = plain main of the run). */
const treeOf = (id: string): number[] => id.slice(2).split('.').filter(Boolean).map(Number);
const idOf = (prs: Iterable<number>) => 't:' + [...new Set(prs)].sort((a, b) => a - b).join('.');

/** Virtual events complete in timestamp order, after all concurrent checks have started. */
export function createSimClock() {
  let clock = 0;
  const pending: { at: number; finish: () => void }[] = [];
  let scheduled = false;
  const advance = () => {
    scheduled = false;
    const next = Math.min(...pending.map((event) => event.at));
    clock = Math.max(clock, next);
    const ready = pending.filter((event) => event.at <= clock);
    pending.splice(0, pending.length, ...pending.filter((event) => event.at > clock));
    for (const event of ready) event.finish();
    if (pending.length && !scheduled) { scheduled = true; setImmediate(advance); }
  };
  const timed = <T>(f: () => T, duration = 300_000): Promise<T> => new Promise((resolve, reject) => {
    pending.push({ at: clock + duration, finish: () => { try { resolve(f()); } catch (e) { reject(e); } } });
    if (!scheduled) { scheduled = true; setImmediate(advance); }
  });
  return { now: () => clock, add: (ms: number) => { clock += ms; }, timed };
}

function world(o: WorldOpts = {}) {
  const landed: number[] = []; const clock = createSimClock();
  const checks: { prs: number[]; base: string }[] = []; const builds: { base: string; cars: number[] }[] = [];
  const ledger: Record<string, unknown>[] = []; const lessons: string[] = []; const fixes: number[] = []; const flaked = new Set<number>();
  const byPr = new Map<number, Car>();
  // a flake hits only the train's own cars (not its base) · a bad car anywhere in the tree breaks the check
  const judge = (commit: string, cars: readonly Car[], kind: ShardKind | 'all'): CheckResult => {
    const prs = treeOf(commit);
    const flaky = cars.map((c) => c.pr).find((p) => o.flakyOnce?.has(p) && !flaked.has(p));
    if (flaky !== undefined && (kind === 'all' || kind === 'ratchet')) {
      flaked.add(flaky);
      return { verdict: 'red', detail: '(fail) l8 merge-queue test timed out after 5000ms', signature: 'ratchet:timeout', failingFiles: [byPr.get(flaky)!.files![0]!] };
    }
    const bad = prs.find((p) => o.bad?.has(p));
    if (bad !== undefined && (kind === 'all' || kind === 'tsc'))
      return { verdict: 'red', detail: `TSC_ERR ${byPr.get(bad)!.files![0]} TS2322 introduced by #${bad}`, signature: `tsc:${bad}`, failingFiles: [...byPr.get(bad)!.files!] };
    return { verdict: 'green', detail: 'sim green', signature: '' };
  };
  const ports: TrainPorts = {
    async main() { return idOf(landed); },
    async build(base, cars) { for (const c of cars) byPr.set(c.pr, c); builds.push({ base, cars: cars.map((c) => c.pr) }); return { commit: idOf([...treeOf(base), ...cars.map((c) => c.pr)]), merged: [...cars], conflicts: [] }; },
    async check(commit, main, cars) { checks.push({ prs: treeOf(commit), base: main }); return clock.timed(() => judge(commit, cars, 'all')); },
    async land(c) { landed.push(c.pr); clock.add(60_000); return { landed: true, detail: 'sim land', mergeSha: idOf(landed) }; },
    now: clock.now,
    ledger: (e) => { ledger.push(e); },
    lesson: (l) => { lessons.push(l); },
  };
  if (o.v2 !== false) {
    ports.shards = {
      async pool() { return o.pool ?? [{ host: 'wk-a', spot: false }, { host: 'wk-b', spot: false }]; },
      async run(kind, host, commit, main, cars): Promise<ShardResult> {
        if (kind === 'ratchet') checks.push({ prs: treeOf(commit), base: main });
        return clock.timed((): ShardResult => {
          if (o.preemptSpot && host.spot) return { verdict: 'preempted', detail: `${kind} host ${host.host} preempted` };
          if (o.brokenHosts?.has(host.host)) return { verdict: 'red', detail: `${kind} host ${host.host} broken`, signature: `host:${host.host}` };
          return judge(commit, cars, kind);
        });
      },
    };
    ports.sameTree = async (a, b) => a === b;
    ports.history = () => o.history ?? [];
    ports.situations = () => situations();
    if (o.brain) {
      ports.brain = async (prompt) => {
        // reads red-evidence as the decision input carries it: the signature token of a timeout · whether it was re-checked
        const timeout = prompt.includes('ratchet:timeout');
        const rechecked = /rechecked\\?"\s*:\s*true/.test(prompt);
        const choice = timeout && !rechecked ? 'retry' : timeout ? 'hold' : 'culprit';
        return JSON.stringify({ choice, rationale: timeout ? 'a timeout under load, not the car' : 'the failure names a type error the car introduced', confidence: 0.9 });
      };
    }
  }
  if (o.security) {
    const sec = o.security;
    ports.securityRequired = (c) => Object.hasOwn(sec, c.pr);
    if (!o.noReviewDoor) ports.review = async (c) => sec[c.pr]!;
    ports.requestFix = (c) => { fixes.push(c.pr); };
  }
  return { ports, landed, checks, builds, ledger, lessons, fixes, clock: clock.now };
}

const run = (ctx: SimWorldScenarioContext, queue: Car[], o: WorldOpts = {}, tag = 'r') => {
  const w = world(o);
  return runLandTrain(queue, w.ports, policy(), { root: join(ctx.universeRoot, `graph-state-${tag}`) }).then((res) => ({ res, ...w }));
};
const prs = (xs: { pr: number }[]) => xs.map((x) => x.pr).sort((a, b) => a - b).join(',');
const fail = (reason: string, expected: string, observed: unknown) => ({ ok: false as const, reason, diff: `expected ${expected}; observed ${JSON.stringify(observed)}` });
const brief = (r: TrainRunResult) => ({ status: r.status, landed: prs(r.landed), culprits: prs(r.culprits), sentBack: prs(r.sentBack), human: prs(r.human), path: r.path.slice(-12) });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-TRAIN-V2-FLAKY-VS-REAL',
    title: 'the brain retries a timeout red (lands) and blames a type error (culprit); without a brain the v1 heuristic decides',
    async run(ctx) {
      // #1001 times out once in its own file · #1002 introduces a type error · they share a file → two trains.
      const queue = () => [car(1001, ['src/fv/a.ts', 'src/fv/shared.ts']), car(1002, ['src/fv/shared.ts', 'src/fv/b.ts'])];
      const withBrain = await run(ctx, queue(), { bad: new Set([1002]), flakyOnce: new Set([1001]), brain: true }, 'brain');
      const noBrain = await run(ctx, queue(), { bad: new Set([1002]), flakyOnce: new Set([1001]) }, 'nobrain');
      ctx.recorder.event('flaky-vs-real', { brain: brief(withBrain.res), noBrain: brief(noBrain.res) });
      const b = withBrain.res; const n = noBrain.res;
      if (b.status !== 'done' || prs(b.landed) !== '1001' || prs(b.culprits) !== '1002' || !b.path.includes('classify-red') || b.path.includes('heuristic'))
        return fail('brain path wrong', 'with brain: 1001 landed after retry, 1002 culprit, classify-red without heuristic', brief(b));
      // cfe21c7277: a timeout is infrastructure evidence and is rehosted before either classifier blames a car.
      const rehosted = noBrain.ledger.some(e => e.event === 'train.shard-rehost' && e.from !== e.to);
      if (n.status !== 'done' || !n.path.includes('heuristic') || prs(n.culprits) !== '1002' || prs(n.landed) !== '1001' || !rehosted)
        return fail('fallback path wrong', 'without brain: timeout rehosted, 1001 landed, heuristic identifies only 1002 as culprit', { ...brief(n), rehosted });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-AUTOPSY-LESSON',
    title: 'a culprit goes through autopsy@1, writes one lesson line, and a later car on the same path rides with a lower p',
    async run(ctx) {
      const queue = [car(1101, ['src/al/a.ts']), car(1102, ['src/al/a.ts', 'src/al/b.ts'])];
      const { res, lessons, ledger } = await run(ctx, queue, { bad: new Set([1101]) });
      const p1102 = ledger.filter((e) => e.event === 'train.compose').flatMap((e) => (e.p as { pr: number; p: number }[])).filter((x) => x.pr === 1102).map((x) => x.p);
      ctx.recorder.event('autopsy-lesson', { ...brief(res), lessons, p1102 });
      // .98 base − .04 per refusal on its most-refused path (src/al/a.ts) after the autopsy of #1101
      if (res.status !== 'done' || prs(res.culprits) !== '1101' || prs(res.landed) !== '1102' || !res.path.includes('autopsy') || !res.path.includes('lesson')
        || lessons.length !== 1 || !lessons[0]!.includes('#1101') || p1102.at(-1) !== 0.94)
        return fail('autopsy did not teach the predictor', '1101 culprit via autopsy → 1 lesson naming #1101 · 1102 lands with p 0.94', { ...brief(res), lessons, p1102 });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-SECURITY-REVIEW',
    title: 'security review: PASS boards · FAIL parks its head (no overruling · 12-05) · a real security-4 defect is a stacked-fix HOLD',
    async run(ctx) {
      const queue = [car(1201, ['src/auth/a.ts']), car(1202, ['src/auth/b.ts']), car(1203, ['src/auth/c.ts']), car(1204, ['src/plain/d.ts'])];
      const security: Record<number, ReviewResult> = {
        1201: { verdict: 'PASS', securityFindings: [], findings: [] },
        1202: { verdict: 'FAIL', securityFindings: [], findings: ['rename this variable', 'add an edge test'] },
        1203: { verdict: 'FAIL', securityFindings: ['secret: token written to the log'], findings: [] },
      };
      const { res, fixes } = await run(ctx, queue, { security });
      ctx.recorder.event('security-review', { ...brief(res), fixes });
      const parked1202 = res.sentBack.find((s) => s.pr === 1202)?.park;
      if (res.status !== 'done' || prs(res.landed) !== '1201,1204' || fixes.join(',') !== '1203' || prs(res.sentBack) !== '1202,1203' || !parked1202 || parked1202.head !== queue[1]!.head || res.human.length)
        return fail('review routing wrong', 'lands 1201,1204 · 1202 FAIL parked on its head · 1203 stacked-fix HOLD · nobody for a person', { ...brief(res), fixes });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-REVIEW-CWD',
    title: 'A review refusal appears on the train review row and parks the exact head',
    async run(ctx) {
      const pending = car(1205, ['src/auth/e.ts']);
      const refusal = 'PR head could not be pinned before review';
      const childOutput = JSON.stringify({ pr: pending.pr, reviewed: false, error: refusal });
      const { policy: reviewPolicy } = loadReviewStagePolicy();
      if (!reviewPolicy) return fail('Review policy unavailable', 'a loaded review policy', null);
      const io = { policy: reviewPolicy, store: memoryReviewLedgerStore() };
      const dispatch = () => dispatchTrainReview(io, pending.pr, pending.head, new Date(SIM_T0));
      dispatch();
      const failureReason = failureReasonFromLog(childOutput);
      const result = recordReviewResult(io, {
        pr: pending.pr, head: pending.head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra',
        reviewed: false, verdict: null, failed: true, failureReason: failureReason ?? 'failed',
      }, new Date(SIM_T0));
      if (!result.ok) return fail('Could not record the child result', 'a failed review result', result.reason);
      const review = trainReviewVerdict({
        admission: { admit: false, cls: 'review-required', why: 'Review required' },
        terra: null, supplyEmpty: 'no reviewers available', dispatch, record: () => {},
      });
      const { res, ledger } = await run(ctx, [pending], { security: { [pending.pr]: review } });
      const row = ledger.find(e => e.event === 'train.review' && e.pr === pending.pr);
      const park = res.sentBack.find(e => e.pr === pending.pr)?.park;
      ctx.recorder.event('train.review', { row, park });
      if (row?.verdict !== 'none' || row.head !== pending.head || typeof row.why !== 'string'
        || !row.why.includes(refusal) || park?.head !== pending.head || park.backoff !== true || res.landed.length)
        return fail('Review refusal was not recorded with the parked head', refusal, { row, park, landed: res.landed });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-HUMAN-ONLY-UNRESOLVED',
    title: 'a security car nothing can review (no review door) is left out with its reason after the rest has landed, and no person is asked',
    async run(ctx) {
      const queue = [car(1301, ['src/auth/x.ts']), car(1302, ['src/plain/y.ts'])];
      const { res, ledger } = await run(ctx, queue, { security: { 1301: { verdict: 'none', securityFindings: [], findings: [] } }, noReviewDoor: true });
      ctx.recorder.event('human', brief(res));
      const reason = ledger.find(e => e.event === 'train.human' && e.pr === 1301)?.why, park = res.sentBack.find(s => s.pr === 1301)?.park;
      if (res.status !== 'done' || prs(res.landed) !== '1302' || prs(res.human) !== '1301' || !reason || park?.backoff !== true)
        return fail('unresolved car misused', 'the run ends with 1302 landed, 1301 held with its reason and nobody asked', { ...brief(res), reason, park });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-ARG-SHRINK',
    title: 'after main-red in the run ledger the train keeps its full size',
    async run(ctx) {
      // 10 recent checks, 3 of them main-red (0.3 ≥ 0.15) → diagnostic only
      // timed on the sim clock (t = 0): the supervisor's window (train-situations window_min) reads only events it can place in time
      const history = [...Array.from({ length: 10 }, () => ({ event: 'train.check', verdict: 'red' })), ...Array.from({ length: 3 }, () => ({ event: 'train.main-red' }))].map((e) => ({ at: SIM_T0, ...e }));
      const queue = Array.from({ length: 8 }, (_, i) => car(1400 + i, [`src/as-${i}/a.ts`]));
      const { res, ledger } = await run(ctx, queue, { history });
      const firstTrain = res.trains[0]?.cars.length;
      ctx.recorder.event('main-red', { adjustments: res.adjustments, firstTrain });
      if (res.status !== 'done' || res.adjustments.length || firstTrain !== 8 || res.landed.length !== 8
        || ledger.some(e => e.event === 'train.adapt'))
        return fail('main red slowed boarding', '8 cars, 8 lands, zero adjustments', { adjustments: res.adjustments, firstTrain, ...brief(res) });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-ARG-HOST',
    title: 'a host failing most shards in the run ledger is moved out of placement; flaky spike adds an eject',
    async run(ctx) {
      const history = [
        ...Array.from({ length: 4 }, () => ({ event: 'train.shard', host: 'wk-a', verdict: 'unmeasured' })),
        ...Array.from({ length: 4 }, () => ({ event: 'train.shard', host: 'wk-b', verdict: 'green' })),
        ...Array.from({ length: 5 }, () => ({ event: 'train.check', verdict: 'green' })), { event: 'train.flaky' }, { event: 'train.flaky' },
      ].map((e) => ({ at: SIM_T0, ...e }));
      // The policy starts at zero; the flaky spike must raise the limit to one.
      const queue = [car(1501, ['src/ah/a.ts']), car(1502, ['src/ah/b.ts'])];
      const { res, ledger } = await run(ctx, queue, { history, brokenHosts: new Set(['wk-a']) });
      const hosts = [...new Set(ledger.filter((e) => e.event === 'train.shard').map((e) => e.host))];
      ctx.recorder.event('arg-host', { adjustments: res.adjustments, hosts, ...brief(res) });
      if (res.status !== 'done' || hosts.join(',') !== 'wk-b' || !res.adjustments.some((a) => a.knob === 'check.avoid_host' && a.to === 'avoid wk-a')
        || !res.adjustments.some((a) => a.knob === 'isolate.max_ejects' && a.from === 0 && a.to === 1) || prs(res.landed) !== '1501,1502')
        return fail('placement not adapted', 'shards only on wk-b · avoid wk-a · max_ejects increases by one · both land', { adjustments: res.adjustments, hosts, ...brief(res) });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-SPECULATIVE-KEPT',
    title: 'train k+1 is checked on «main ⊕ k» while k lands and is reused when main moved to exactly k',
    async run(ctx) {
      const queue = Array.from({ length: 12 }, (_, i) => car(1600 + i, [`src/sk-${i}/a.ts`]));
      const { res, builds } = await run(ctx, queue, {});
      ctx.recorder.event('spec-kept', { trains: res.trains, speculation: res.speculation, builds });
      const t2 = res.trains[1];
      // build 1 = train 1 on the empty main · build 2 = train 2 on main ⊕ train 1 (1600..1607)
      if (res.status !== 'done' || res.landed.length !== 12 || res.trains.length !== 2 || res.speculation.kept !== 1 || res.speculation.discarded !== 0 || !t2?.speculative
        || builds.length !== 2 || builds[1]!.base !== 't:1600.1601.1602.1603.1604.1605.1606.1607' || builds[1]!.cars.join(',') !== '1608,1609,1610,1611')
        return fail('speculation not reused', '2 checks · train 2 speculative on main ⊕ train 1 · kept 1 · 12 lands', { trains: res.trains, speculation: res.speculation, builds });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-SPECULATIVE-INVALIDATED',
    title: 'train k is red → the speculated k+1 is discarded and rebuilt on the real main (seeded bad car)',
    async run(ctx) {
      const queue = Array.from({ length: 12 }, (_, i) => car(1700 + i, [`src/si-${i}/a.ts`]));
      // the bad car is one of train 1's eight cars, chosen by the seed
      const bad = 1700 + (Math.abs(ctx.seed * 3) % 8);
      const { res, builds } = await run(ctx, queue, { bad: new Set([bad]) });
      const t2cars = '1708,1709,1710,1711';
      const rebuilt = builds.filter((b) => b.cars.join(',') === t2cars);
      ctx.recorder.event('spec-invalidated', { bad, speculation: res.speculation, trains: res.trains, rebuiltBases: rebuilt.map((b) => b.base) });
      const last = rebuilt.at(-1);
      if (res.status !== 'done' || res.speculation.discarded < 1 || res.speculation.kept !== 0 || prs(res.culprits) !== String(bad) || res.landed.length !== 11
        || rebuilt.length < 2 || !rebuilt[0]!.base.includes(String(bad)) || !last || last.base.includes(String(bad)) || res.trains.at(-1)?.speculative)
        return fail('speculation not invalidated', `k+1 (${t2cars}) first built on train 1 (with ${bad}), discarded, rebuilt on the real main without ${bad}; 11 lands, culprit ${bad}`,
          { speculation: res.speculation, rebuiltBases: rebuilt.map((b) => b.base), ...brief(res) });
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-PREEMPTED-SHARD',
    title: 'a shard preempted on a spot host is unmeasured: asked again, and then nobody is blamed or held for it',
    async run(ctx) {
      const queue = [car(1801, ['src/ps/a.ts']), car(1802, ['src/ps/b.ts'])];
      const { res, ledger } = await run(ctx, queue, { pool: [{ host: 'wk-s', spot: true }], preemptSpot: true });
      ctx.recorder.event('preempt', { ...brief(res), shards: ledger.filter((e) => e.event === 'train.shard').map((e) => e.verdict) });
      if (res.status !== 'done' || res.culprits.length || res.refused.length || res.sentBack.length || prs(res.landed) !== '1801,1802' || res.trains[0]?.verdict !== 'unmeasured' || !ledger.some(e => e.event === 'train.unmeasured-lands'))
        return fail('preemption treated as red', 'unmeasured · asked again · 1801,1802 land and are named · no culprit', brief(res));
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-V2-QUEUE-VS-V1',
    title: '30 PRs (2 bad · 2 flaky): v2 lands as many, sooner, than the v1 path of the same graph',
    async run(ctx) {
      const queue = () => Array.from({ length: 30 }, (_, i) => car(1900 + i, [`src/qv-${i}/a.ts`]));
      const o = { bad: new Set([1907, 1922]), flakyOnce: new Set([1903, 1915]) };
      const v1 = await run(ctx, queue(), { ...o, v2: false }, 'v1');
      const v2 = await run(ctx, queue(), { ...o, brain: true }, 'v2');
      const m = (r: typeof v1) => ({ lands: r.res.landed.length, checks: r.res.kpis.checks, checksPerLanding: r.res.kpis.checksPerLanding, wasted: r.res.kpis.wastedChecks, elapsedMin: r.clock() / 60_000 });
      ctx.recorder.event('queue-vs-v1', { v1: m(v1), v2: m(v2) });
      if (v1.res.status !== 'done' || v2.res.status !== 'done' || m(v2).lands !== 28 || m(v2).lands < m(v1).lands || m(v2).elapsedMin >= m(v1).elapsedMin)
        return fail('v2 not better', 'v2 lands 28 (≥ v1) in less sim time', { v1: m(v1), v2: m(v2) });
      return { ok: true };
    },
  },
];
