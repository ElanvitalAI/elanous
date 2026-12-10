// LAND-DECIDE-FANOUT: per-PR fact gathering mapped onto gate-desk jobs (fleet & HQ excluded) ·
// HQ tick performs only p0-first distribute/collect, pure decide(facts) reduce, and land submission ·
// tick budget = distribute + collect (constant HQ decide time regardless of backlog size; zero "tick budget spent" per hour).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, type Job, type RoomHost } from '../kit/gate-desk/index.js';
import {
  decide,
  readLedger,
  reviewHoldOf,
  tickLand,
  type Facts,
  type LandDeps,
  type LandDesk,
  type PrInfo,
  type Receipt,
} from './land-graph.js';
import { landDesk } from './land-desk.js';
import { parseLandTrainPolicy } from './train/plan.js';
import {
  factsDesk,
  gatherPrFactsLocal,
  LAND_FACTS_KIND,
  reduceCollectedFacts,
  writeLandFactsEnvelope,
} from './decide-fanout.js';

const REPO = resolve(import.meta.dir, '../..');
const SHIPPED_TRAIN_YAML = readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8');
const SHIPPED_KINDS_YAML = readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8');
const SHIPPED_POLICY = parseLandTrainPolicy(SHIPPED_TRAIN_YAML);
// LAND-DECIDE-INLINE-EMERGENCY (12-10): the shipped mode is inline until LAND-FACTS-HOST-INDEPENDENT — these scenes still prove
// the fanout path itself, so they run the shipped decide block with mode fanout.
const DECIDE_POLICY = { ...SHIPPED_POLICY.decide!, mode: 'fanout' as const };
const KINDS = parseJobKinds(SHIPPED_KINDS_YAML);

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const freshDir = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

const hx = (n: number): string => `${String(n).padStart(6, '0')}${'a'.repeat(34)}`;
const MIN = 60_000; // not-policy: simulation clock conversion (ms per minute)
const T0 = Date.UTC(2026, 11, 8, 12, 0);

function makePr(n: number, opts: Partial<PrInfo> = {}): PrInfo {
  return {
    number: n,
    head: hx(n),
    base: 'main',
    draft: false,
    state: 'OPEN',
    title: opts.title ?? `pr ${n}`,
    author: 'UX',
    files: opts.files ?? [`src/feature-${n}.ts`],
    headRef: `branch-${n}`,
    createdAt: '2026-12-08T00:00:00Z',
    ...opts,
  };
}

function makeReceipt(n: number, head: string, host = 'worker-1'): Receipt {
  return {
    dir: `/res/PREGATE-GREEN/${n}-${head.slice(0, 12)}-${host}`,
    head,
    host,
    focused: [`src/feature-${n}.test.ts`],
    rawDir: '',
    focusedExit: 0,
  };
}

interface SimPoolHost extends RoomHost {
  readonly free: number;
}

class FanoutSimWorld {
  readonly stateRoot: string;
  readonly store: ReturnType<typeof fileDeskStore>;
  readonly prs = new Map<number, PrInfo>();
  readonly receipts = new Map<number, Receipt | null>();
  readonly merged = new Set<number>();
  readonly launches: Array<{ key: string; kind: string; pr: number; host: string; attempt: number; p0: boolean }> = [];
  readonly factWorkerHosts: string[] = [];
  readonly landedOrder: number[] = [];
  readonly inlineCostCalls: number[] = [];
  nowMs = T0;
  tickCpuMs = 0;
  perPrFactMeasureMs = 45_000; // simulated heavy git diff / remote SSH raw read per PR if run on-box
  failFirstFactForPr: number | null = null;
  preemptFirstFactForPr: number | null = null;
  private preemptedOnce = false;
  private failedOnce = false;

  readonly poolHosts: SimPoolHost[] = [
    { host: 'hq-control', free: 8, hq: true, roles: ['hq', 'test'] },
    { host: 'fleet-1', free: 8, fleet: true, roles: ['hand', 'test'] },
    { host: 'fleet-2', free: 8, fleet: true, roles: ['hand', 'test'] },
    { host: 'worker-1', free: 4, roles: ['test', 'gate'] },
    { host: 'worker-2', free: 4, roles: ['test', 'gate'] },
    { host: 'worker-3', free: 4, roles: ['test', 'gate'] },
    { host: 'worker-4', free: 4, roles: ['test', 'gate'] },
    { host: 'worker-5', free: 4, roles: ['test', 'gate'] },
    { host: 'worker-6', free: 4, roles: ['test', 'gate'] },
  ];

  constructor(private readonly slots = 8) {
    this.stateRoot = freshDir('decide-fanout-sim-');
    this.store = fileDeskStore(join(this.stateRoot, 'gate-desk'), () => this.nowMs);
  }

  addPr(n: number, opts: Partial<PrInfo> = {}, receipt: Receipt | null = makeReceipt(n, opts.head ?? hx(n))): void {
    const pr = makePr(n, opts);
    this.prs.set(n, pr);
    this.receipts.set(n, receipt);
  }

  workerDeps(): Pick<LandDeps, 'receipt' | 'olderReceiptHead' | 'focused' | 'baselineDiff' | 'security' | 'terra' | 'reviewHold' | 'securityReview'> {
    return {
      receipt: (n, h) => {
        const r = this.receipts.get(n) ?? null;
        return r && r.head === h ? r : null;
      },
      olderReceiptHead: () => null,
      focused: (r) => {
        if (r.red?.failed.length) return { pass: 0, fail: r.red.failed.length };
        return { pass: 5, fail: 0 };
      },
      security: () => [],
    };
  }

  landDeps(useFanout: boolean, overrides: Partial<LandDeps> = {}): LandDeps {
    const desk = landDesk(this.store, KINDS, () => this.nowMs);
    const fDesk = useFanout ? factsDesk(this.store, KINDS, { policy: DECIDE_POLICY, nowMs: () => this.nowMs }) : null;
    const worker = this.workerDeps();
    return {
      now: () => new Date(this.nowMs),
      clock: () => this.tickCpuMs,
      stateRoot: this.stateRoot,
      mode: 'live',
      slots: this.slots,
      tickBudgetSec: 600,
      decideBudgetSec: 180,
      listPrs: async () => [...this.prs.values()].filter((p) => !this.merged.has(p.number)).map((p) => ({ ...p })),
      prNow: async (n) => {
        const p = this.prs.get(n);
        if (!p) return null;
        return { ...p, state: this.merged.has(n) ? 'MERGED' : p.state };
      },
      // Inline measurement intentionally charges heavy per-PR time if HQ touches it directly:
      receipt: (n, h) => {
        this.inlineCostCalls.push(n);
        this.tickCpuMs += this.perPrFactMeasureMs;
        return worker.receipt(n, h);
      },
      olderReceiptHead: worker.olderReceiptHead,
      focused: worker.focused,
      security: worker.security,
      land: async (pr) => {
        this.merged.add(pr.number);
        this.landedOrder.push(pr.number);
        return { rc: 0, text: 'merged' };
      },
      post: () => {},
      record: () => {},
      desk,
      decidePolicy: DECIDE_POLICY,
      ...(fDesk ? { factsDesk: fDesk } : {}),
      ...overrides,
    };
  }

  /** Step gate-desk: launch eligible jobs on non-HQ/non-fleet hosts, simulate 1 preemption + 1 retryable fact fail, finish work. */
  stepDeskAndWorkers(): { launchedFacts: Job[]; launchedLands: Job[] } {
    const activePids = new Map<string, number>();
    const launchedJobs: Job[] = [];
    const dispatchReport = dispatchOnce(this.store, KINDS, {
      nowMs: this.nowMs,
      runnerHost: 'worker-runner',
      alive: (pid) => pid !== 99991, // pid 99991 simulates preemption/runner death
      kill: () => {},
      room: (lane) => (lane === 'test-run' ? this.poolHosts : []),
      registryHosts: () => new Set(this.poolHosts.filter((h) => !h.hq && !h.fleet).map((h) => h.host)),
      launch: (job) => {
        launchedJobs.push(job);
        const pr = Number(job.params.pr);
        this.launches.push({
          key: job.key,
          kind: job.kind,
          pr,
          host: job.host ?? 'unknown',
          attempt: job.attempt,
          p0: job.params.p0 === '1',
        });
        if (job.kind === LAND_FACTS_KIND) {
          this.factWorkerHosts.push(job.host!);
        }
        // Trigger 1 preemption loss (dead runner pid) once on target PR's attempt 1:
        if (
          job.kind === LAND_FACTS_KIND &&
          !this.preemptedOnce &&
          this.preemptFirstFactForPr !== null &&
          pr === this.preemptFirstFactForPr &&
          job.attempt === 1
        ) {
          this.preemptedOnce = true;
          activePids.set(job.key, 99991);
          return 99991;
        }
        const pid = 10_000 + this.launches.length;
        activePids.set(job.key, pid);
        return pid;
      },
    });
    void dispatchReport;

    // Advance worker clock past execution (facts finish inside one worker pulse), settle running jobs:
    for (const job of this.store.list()) {
      if (job.status !== 'running') continue;
      if (job.runner?.pid === 99991) continue; // preempted runner stays dead for next reap pass
      const prNum = Number(job.params.pr);
      if (job.kind === LAND_FACTS_KIND) {
        if (
          !this.failedOnce &&
          this.failFirstFactForPr !== null &&
          prNum === this.failFirstFactForPr &&
          job.attempt === 1
        ) {
          this.failedOnce = true;
          finish(this.store, job.key, job.attempt, { rc: 1, why: 'transient worker fact read failure', failed: true }, this.nowMs);
          continue;
        }
        const pr = this.prs.get(prNum)!;
        const w = this.workerDeps();
        const facts = gatherPrFactsLocal(pr, w, {
          mainSha: job.params.main === 'none' ? null : (job.params.main ?? null),
          fp: job.params.fp!,
          hold: null,
          basePr: null,
          now: new Date(this.nowMs),
          reviewHoldOf: (p, r) => reviewHoldOf({}, p, r),
          host: job.host,
          jobKey: job.key,
        });
        const receiptPath = writeLandFactsEnvelope(this.stateRoot, facts);
        finish(this.store, job.key, job.attempt, { rc: 0, receiptPath }, this.nowMs);
      } else if (job.kind === 'land-run') {
        this.merged.add(prNum);
        this.landedOrder.push(prNum);
        finish(this.store, job.key, job.attempt, { rc: 0, outTail: 'merged' }, this.nowMs);
      }
    }

    // Run reap pass immediately if any runner was preempted so infra_requeue places it back onto queue (avoiding lost host):
    if (launchedJobs.some((j) => activePids.get(j.key) === 99991)) {
      this.nowMs += 1000;
      dispatchOnce(this.store, KINDS, {
        nowMs: this.nowMs,
        runnerHost: 'worker-runner',
        alive: (pid) => pid !== 99991,
        kill: () => {},
        room: (lane) => (lane === 'test-run' ? this.poolHosts : []),
        registryHosts: () => new Set(this.poolHosts.filter((h) => !h.hq && !h.fleet).map((h) => h.host)),
        launch: (job) => {
          this.launches.push({
            key: job.key,
            kind: job.kind,
            pr: Number(job.params.pr),
            host: job.host ?? 'unknown',
            attempt: job.attempt,
            p0: job.params.p0 === '1',
          });
          if (job.kind === LAND_FACTS_KIND) this.factWorkerHosts.push(job.host!);
          return 20_000 + this.launches.length;
        },
      });
      // Settle the infra-requeued preemption job as done on the new healthy host:
      for (const job of this.store.list()) {
        if (job.status !== 'running' || job.kind !== LAND_FACTS_KIND) continue;
        const prNum = Number(job.params.pr);
        const pr = this.prs.get(prNum)!;
        const facts = gatherPrFactsLocal(pr, this.workerDeps(), {
          mainSha: job.params.main === 'none' ? null : (job.params.main ?? null),
          fp: job.params.fp!,
          hold: null,
          basePr: null,
          now: new Date(this.nowMs),
          reviewHoldOf: (p, r) => reviewHoldOf({}, p, r),
          host: job.host,
          jobKey: job.key,
        });
        const receiptPath = writeLandFactsEnvelope(this.stateRoot, facts);
        finish(this.store, job.key, job.attempt, { rc: 0, receiptPath }, this.nowMs);
      }
    }

    return {
      launchedFacts: launchedJobs.filter((j) => j.kind === LAND_FACTS_KIND),
      launchedLands: launchedJobs.filter((j) => j.kind === 'land-run'),
    };
  }
}

function fakeDesk(w: FanoutSimWorld): LandDesk {
  return landDesk(w.store, KINDS, () => w.nowMs);
}

test('shipped land-train.yaml decide: section and job-kinds.yaml land-facts parse cleanly', () => {
  expect(SHIPPED_POLICY.decide!.mode).toBe('inline');
  expect(DECIDE_POLICY.mode).toBe('fanout');
  expect(DECIDE_POLICY.jobKind).toBe('land-facts');
  expect(DECIDE_POLICY.excludeHq).toBe(true);
  expect(DECIDE_POLICY.excludeFleet).toBe(false);
  expect(DECIDE_POLICY.excludeRoles).toEqual(['hq']);
  expect(DECIDE_POLICY.priorityMode).toBe('p0-first');
  expect(DECIDE_POLICY.failRetries).toBe(1);
  expect(DECIDE_POLICY.budgetScope).toBe('distribute-and-collect');
  expect(DECIDE_POLICY.p0Pattern.test('[P0] urgent fix')).toBe(true);
  expect(DECIDE_POLICY.p0Pattern.test('regular fix')).toBe(false);

  const kind = KINDS.kinds.get('land-facts')!;
  expect(kind.lane).toBe('test-run');
  expect(kind.hostRegistry).toBe(true);
  expect(kind.infraRequeue).toBe(true);
  expect(kind.maxAttempts).toBe(2);
  expect(() => parseLandTrainPolicy(SHIPPED_TRAIN_YAML.replace('mode: inline', 'mode: invalid'))).toThrow('decide.mode');
});

test('HQ tick decide duration stays O(1) constant across 10 vs 120 waiting PRs under fanout (inline scales linearly and hits budget)', async () => {
  // Small cohort: 10 PRs
  const w10 = new FanoutSimWorld(8);
  for (let i = 1; i <= 10; i++) w10.addPr(90100 + i);
  const t10 = await tickLand(w10.landDeps(true));
  expect(w10.inlineCostCalls).toEqual([]);
  expect(t10.phases!.decideMs).toBeLessThanOrEqual(50);

  // Large cohort: 120 PRs
  const w120 = new FanoutSimWorld(8);
  for (let i = 1; i <= 120; i++) w120.addPr(91000 + i);
  const t120Fanout = await tickLand(w120.landDeps(true));
  expect(w120.inlineCostCalls).toEqual([]);
  // Fanout distribute cost on HQ does NOT charge per-PR heavy fact-collection cost (45s/PR * 120 = 5400s):
  expect(t120Fanout.phases!.decideMs).toBeLessThanOrEqual(50);
  expect(t120Fanout.budget?.deferredLands).toBe(0);
  expect(t120Fanout.budget?.deferredDecides).toBe(0);

  // Contrast with legacy inline path on the same 120 PRs: hits decide budget immediately after measuring only a few PRs
  const wLegacy = new FanoutSimWorld(8);
  for (let i = 1; i <= 120; i++) wLegacy.addPr(92000 + i);
  const tLegacy = await tickLand(wLegacy.landDeps(false));
  expect(wLegacy.inlineCostCalls.length).toBe(4); // 180s budget / 45s per PR = 4 PRs before Decide Budget Spent
  expect(tLegacy.budget?.deferredDecides).toBe(116);
  expect(tLegacy.phases!.decideMs).toBe(180_000);
});

test('identical Facts produce bit-for-bit identical Decision between inline decide and fanout reduce', () => {
  const secPolicy = { advisory: false, source: 'test', why: 'test', receiptLine: 'test' };
  const cases: Array<{ name: string; pr: PrInfo; facts: Omit<Facts, 'pr'> }> = [
    {
      name: 'ready-to-land',
      pr: makePr(1001),
      facts: { receipt: makeReceipt(1001, hx(1001)), olderReceiptHead: null, focused: { pass: 5, fail: 0 }, hold: null, security: [], landedBefore: false },
    },
    {
      name: 'no-receipt',
      pr: makePr(1002),
      facts: { receipt: null, olderReceiptHead: null, focused: null, hold: null, security: [], landedBefore: false },
    },
    {
      name: 'pregate-red',
      pr: makePr(1003),
      facts: {
        receipt: { ...makeReceipt(1003, hx(1003)), red: { failed: [{ name: 'focused', exit: 1 }] } },
        olderReceiptHead: null,
        focused: { pass: 3, fail: 2 },
        hold: null,
        security: [],
        landedBefore: false,
      },
    },
    {
      name: 'held',
      pr: makePr(1004),
      facts: { receipt: makeReceipt(1004, hx(1004)), olderReceiptHead: null, focused: { pass: 5, fail: 0 }, hold: 'manual freeze', security: [], landedBefore: false },
    },
    {
      name: 'review-required',
      pr: makePr(1005),
      facts: {
        receipt: makeReceipt(1005, hx(1005)),
        olderReceiptHead: null,
        focused: { pass: 5, fail: 0 },
        hold: null,
        security: [],
        reviewHold: { admit: false, cls: 'review-required', why: 'no same-head review' },
        landedBefore: false,
      },
    },
    {
      name: 'security-finding',
      pr: makePr(1006, { files: ['src/auth/token.ts'] }),
      facts: {
        receipt: makeReceipt(1006, hx(1006)),
        olderReceiptHead: null,
        focused: { pass: 5, fail: 0 },
        hold: null,
        security: ['auth:unverified'],
        terra: { verdict: 'FAIL', securityFindings: ['missing token verify'] },
        securityReview: secPolicy,
        landedBefore: false,
      },
    },
    {
      name: 'waits-on-base',
      pr: makePr(1007, { base: 'parent-branch' }),
      facts: {
        receipt: makeReceipt(1007, hx(1007)),
        olderReceiptHead: null,
        focused: { pass: 5, fail: 0 },
        hold: null,
        security: [],
        basePr: { state: 'OPEN', number: 1006 },
        landedBefore: false,
      },
    },
    {
      name: 'draft',
      pr: makePr(1008, { draft: true }),
      facts: { receipt: makeReceipt(1008, hx(1008)), olderReceiptHead: null, focused: { pass: 5, fail: 0 }, hold: null, security: [], landedBefore: false },
    },
  ];

  for (const c of cases) {
    const inlineDec = decide({ pr: c.pr, ...c.facts });
    const gathered = gatherPrFactsLocal(
      c.pr,
      {
        receipt: () => c.facts.receipt,
        olderReceiptHead: () => c.facts.olderReceiptHead,
        focused: () => c.facts.focused!,
        security: () => c.facts.security,
        ...(c.facts.terra !== undefined ? { terra: () => c.facts.terra! } : {}),
        ...(c.facts.baselineDiff !== undefined ? { baselineDiff: () => c.facts.baselineDiff! } : {}),
        ...(c.facts.reviewHold !== undefined ? { reviewHold: () => c.facts.reviewHold! } : {}),
        ...(c.facts.securityReview ? { securityReview: () => c.facts.securityReview! } : {}),
      },
      {
        mainSha: 'm'.repeat(40),
        fp: 'fp-1',
        hold: c.facts.hold,
        basePr: c.facts.basePr ?? null,
        now: new Date(T0),
        reviewHoldOf: () => c.facts.reviewHold ?? null,
      },
    );
    const fanoutDec = reduceCollectedFacts(
      gathered,
      {
        pr: c.pr,
        hold: c.facts.hold,
        basePr: c.facts.basePr ?? null,
        ...(c.facts.securityReview ? { securityReview: c.facts.securityReview } : {}),
        landedBefore: c.facts.landedBefore,
      },
      decide,
    );
    expect(fanoutDec).toEqual(inlineDec);
  }
});

test('sim (120 waiting · 10 p0 · 6 hosts · 1 preemption loss · 1 fact failure retry): fleet/HQ excluded · p0 first · 0 tick-budget-spent/h', async () => {
  const w = new FanoutSimWorld(24);
  const p0Numbers = new Set([95015, 95027, 95041, 95055, 95069, 95083, 95097, 95104, 95113, 95120]);
  for (let i = 1; i <= 120; i++) {
    const prNum = 95000 + i;
    const isP0 = p0Numbers.has(prNum);
    w.addPr(prNum, isP0 ? { title: `[P0] urgent change ${i}`, labels: ['p0'] } : { title: `regular change ${i}` });
  }
  w.preemptFirstFactForPr = 95005; // 1 spot preemption loss
  w.failFirstFactForPr = 95041;    // 1 p0 fact-collection failure -> retry on another host

  let maxTickDecideMs = 0;
  let totalTickBudgetSpentRows = 0;
  const landedSequenceByTick: number[] = [];

  // Simulate 10 ticks spanning ~60 min virtual window (6 min apart):
  for (let tickIdx = 0; tickIdx < 10; tickIdx++) {
    w.tickCpuMs = 0;
    const tickRes = await tickLand(w.landDeps(true, { desk: fakeDesk(w) }));
    maxTickDecideMs = Math.max(maxTickDecideMs, tickRes.phases!.decideMs);
    expect(w.inlineCostCalls).toEqual([]); // HQ never ran inline fact gathering
    expect(tickRes.budget?.deferredLands).toBe(0);
    expect(tickRes.budget?.deferredDecides).toBe(0);

    if (w.merged.size === 120) break;

    // Drain desk jobs across worker waves inside this tick interval:
    for (let wave = 0; wave < 6; wave++) {
      const hasWork = w.store.list().some((j) => j.status === 'queued' || j.status === 'running');
      if (!hasWork) break;
      w.nowMs += 20_000;
      w.stepDeskAndWorkers();
    }
    for (const pr of w.landedOrder) {
      if (!landedSequenceByTick.includes(pr)) landedSequenceByTick.push(pr);
    }
    w.nowMs += 5 * MIN;
  }

  // Final settle tick if any remained queued on the last pass:
  w.tickCpuMs = 0;
  await tickLand(w.landDeps(true, { desk: fakeDesk(w) }));
  for (let wave = 0; wave < 10; wave++) {
    if (!w.store.list().some((j) => j.status === 'queued' || j.status === 'running')) break;
    w.nowMs += 20_000;
    w.stepDeskAndWorkers();
    w.tickCpuMs = 0;
    await tickLand(w.landDeps(true, { desk: fakeDesk(w) }));
  }

  // 1) Fleet and HQ hosts were NEVER used for land-facts jobs; only the 6 worker hosts were used:
  expect(w.factWorkerHosts.includes('hq-control')).toBe(false);
  expect(w.factWorkerHosts.includes('fleet-1')).toBe(false);
  expect(w.factWorkerHosts.includes('fleet-2')).toBe(false);
  expect(new Set(w.factWorkerHosts).size).toBe(6);

  // 2) Preemption loss (95005) & failure retry (95041) both recovered on alternative hosts and all 120 landed once:
  const preemptLaunches = w.launches.filter((l) => l.kind === LAND_FACTS_KIND && l.pr === 95005);
  expect(preemptLaunches.length).toBe(2);
  expect(preemptLaunches[1]!.host).not.toBe(preemptLaunches[0]!.host);

  const retryLaunches = w.launches.filter((l) => l.kind === LAND_FACTS_KIND && l.pr === 95041);
  expect(retryLaunches.length).toBe(2);
  expect(retryLaunches[1]!.host).not.toBe(retryLaunches[0]!.host);

  expect(w.merged.size).toBe(120);

  // 3) p0 PRs were submitted first to land-facts AND submitted first to land-run (9 ready p0 in tick 2 ahead of normal PRs;
  //    the retried p0 #95041 is submitted first in tick 3 ahead of the remaining normal backlog once retry completes):
  const first10FactLaunches = w.launches.filter((l) => l.kind === LAND_FACTS_KIND).slice(0, 10);
  expect(first10FactLaunches.every((l) => l.p0)).toBe(true);
  const landLaunches = w.launches.filter((l) => l.kind === 'land-run');
  expect(landLaunches.length).toBe(120);
  const first9LandLaunches = landLaunches.slice(0, 9);
  expect(first9LandLaunches.every((l) => p0Numbers.has(l.pr))).toBe(true);
  // Slot capacity is 24/tick, so tick 2 submits 9 p0 + 15 normal, and tick 3 starts at index 24 with retried p0 #95041:
  expect(landLaunches[24]!.pr).toBe(95041);

  // 4) Constant HQ decide time and 0 "tick budget spent" refusals per hour:
  expect(maxTickDecideMs).toBeLessThanOrEqual(50);
  const ledger = readLedger(w.stateRoot);
  totalTickBudgetSpentRows = ledger.filter((r) => (r.why ?? '').includes('tick budget spent')).length;
  expect(totalTickBudgetSpentRows).toBe(0);
});

// LAND-FACTS-HQ-ONLY (12-10 08:1x KST live): every ready gate host in the world ledger also carries role:hand. Under the old
// exclusions (fleet ⊕ roles [hand, hq]) the test-run lane showed room 17 and launched nothing — 82 land-facts queued 154 min.
test('12-10 live shape: every gate host is also a hand host → land-facts run there (never HQ) · a job queued under the old exclusions is re-routed', () => {
  const w = new FanoutSimWorld(8);
  const hosts: RoomHost[] = [
    { host: 'mshq', free: 8, hq: true, roles: ['hq', 'hand'] },
    { host: 'msb1', free: 4, roles: ['gate', 'hand', 'test'] },
    { host: 'aws2', free: 4, roles: ['gate', 'hand', 'test'] },
  ];
  const fDesk = factsDesk(w.store, KINDS, { policy: DECIDE_POLICY, nowMs: () => w.nowMs });
  const oldPolicy = { ...DECIDE_POLICY, excludeFleet: true, excludeRoles: ['hand', 'hq'] };
  const oldDesk = factsDesk(w.store, KINDS, { policy: oldPolicy, nowMs: () => w.nowMs });
  const pr = makePr(96001);
  oldDesk.submit({ pr, fp: 'fp1', mainSha: 'm1', p0: false, policy: oldPolicy });
  const launched: Job[] = [];
  const step = () => dispatchOnce(w.store, KINDS, {
    nowMs: w.nowMs, runnerHost: 'msb1', alive: () => true, kill: () => {},
    room: (lane) => (lane === 'test-run' ? hosts : []),
    registryHosts: () => new Set(hosts.map((h) => h.host)),
    launch: (job) => { launched.push(job); return 4242; },
  });
  // the old exclusions starve the job: no eligible host while the lane has room
  const before = step();
  expect(launched).toEqual([]);
  expect(before.stalled?.['test-run']?.queued).toBe(1);
  // the train's next tick re-submits the same PR under the shipped policy → the queued job takes the new exclusions
  const again = fDesk.submit({ pr, fp: 'fp1', mainSha: 'm1', p0: false, policy: DECIDE_POLICY });
  expect(again.reused).toBe(true);
  const job = w.store.read(again.key)!;
  expect(job.params.exclude_roles).toBe('hq');
  expect(job.params.exclude_fleet).toBe('0');
  w.nowMs += 20_000;
  step();
  expect(launched.length).toBe(1);
  expect(['msb1', 'aws2']).toContain(launched[0]!.host!);
});

// LAND-FACTS-OPEN-REFRESH (12-10 09:5x live: 444 queued land-facts · 228 PRs · every job still on exclude_roles hand,hq after
// #44925 — the tick never re-submits a key it holds open · up to 5 stale fingerprints per PR, never cancelled).
test('the tick read of open facts re-routes queued jobs to the policy exclusions · a new fingerprint cancels the PR\'s older queued job', () => {
  const w = new FanoutSimWorld(8);
  const oldPolicy = { ...DECIDE_POLICY, excludeFleet: true, excludeRoles: ['hand', 'hq'] };
  const oldDesk = factsDesk(w.store, KINDS, { policy: oldPolicy, nowMs: () => w.nowMs });
  const fDesk = factsDesk(w.store, KINDS, { policy: DECIDE_POLICY, nowMs: () => w.nowMs });
  const pr = makePr(96101);
  const stale = oldDesk.submit({ pr, fp: 'fp-old', mainSha: 'm1', p0: false, policy: oldPolicy });
  // open() under the shipped policy re-routes the queued job (same key · no new job)
  const open = fDesk.open();
  expect(open.map((o) => o.key)).toEqual([stale.key]);
  expect(w.store.read(stale.key)!.params.exclude_roles).toBe('hq');
  expect(w.store.read(stale.key)!.params.exclude_fleet).toBe('0');
  // main moved → a new fingerprint for the same PR supersedes the queued old one
  w.nowMs += 60_000;
  const fresh = fDesk.submit({ pr, fp: 'fp-new', mainSha: 'm2', p0: false, policy: DECIDE_POLICY });
  expect(fresh.key).not.toBe(stale.key);
  expect(w.store.read(stale.key)!.status).toBe('cancelled');
  expect(fDesk.open().map((o) => o.key)).toEqual([fresh.key]);
});
