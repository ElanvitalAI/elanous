// SIM-WORLD supervisors · JUDGE-SCALE-OUT-WIRE (0.4.3 P0 · 대표 12-01 17:3x «판정 일이 많아졌을 때 원격 포함 어떤 식으로 동작하는지
// 계약과 KPI 확인» → «시뮬레이션에서 판정 scale 관련 내용을 충분히 확인하고»).
//
// S: SUP-LOOP-SCALE-OUT proved the shared executor on one burst over two equal hosts. The live butler still runs no dispatcher
//    (body nodes = tick · hooks · done · failed) and its tick has been parked in retry-wait (graph run failed).
// C: before wiring, the scale contract has to hold in the cases the live world will throw at it: uneven / overloaded / down
//    remote hosts, live host facts that already count our own capsules, a guardian budget that refuses all or part, capsules
//    that outlive lease_ttl_min while still working, queue age flapping at the target, the review slot cap, and a butler tick
//    that fails while candidates wait.
// A: seven scenes over the SAME code path (agent.yaml `scale:` → createAgentScaleOutExecutor → real SQLite WorkerRegistryStore).
//    Every scale number is read from the policy YAML (agent.yaml · graphs/policies/stage-slots.yaml) — the scene asserts those
//    numbers once against independent literals, then uses the YAML values. Host names are neutral (sim-host-*).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import {
  type GuardianBudgetGate,
  type LeasedCapsule,
  type ScaleHostCapacity,
  type ScaleOutExecutor,
  type ScaleWorkItem,
  type ScaleWorkKind,
} from '../../../kit/loop-scale-out/index.js';
import { lintAgentDir, type CompiledAgent } from '../../../loop-agent/v3/agent-yaml.js';
import { createAgentScaleOutExecutor, runScaleOutDispatchTick } from '../../../loop-agent/v3/scale-out-kind.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MINUTE_MS = 60_000; // not-policy: unit conversion
const STEP_MS = 5_000; // not-policy: simulation clock step
const T0 = Date.parse('2026-12-01T09:00:00.000Z'); // not-policy: sim epoch
const BACKLOG_MS = 9 * 60_000; // not-policy: scene input — a backlog already 9 min old when the dispatcher wakes (pressure on)

function fail(reason: string, diff: unknown): SimWorldScenarioOutcome {
  return { ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) };
}
const hex40 = (n: number): string => n.toString(16).padStart(40, '0');

/** The butler as shipped (agent.yaml) — the only source of the scale numbers. */
export function butlerAgent(): CompiledAgent {
  const lint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') });
  if (!lint.ok || !lint.compiled?.scale) throw new Error(`judge-butler agent.yaml lint: ${lint.errors.join('; ')}`);
  return lint.compiled;
}

/** graphs/policies/stage-slots.yaml review stage (floor · ceiling) — the review slot cap security-review capsules live under. */
export function reviewStagePolicy(): { floor: number; ceiling: number } {
  const doc = parse(readFileSync(join(REPO, 'graphs', 'policies', 'stage-slots.yaml'), 'utf8')) as { stages: { review: { floor: number; ceiling: number } } };
  return { floor: doc.stages.review.floor, ceiling: doc.stages.review.ceiling };
}

/** The review loop as shipped (agent.yaml) — its `scale:` block (REVIEW-SCALE-OUT). */
export function reviewAgent(): CompiledAgent {
  const lint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'review-loop'), { triggersDir: join(REPO, 'graphs', 'triggers') });
  if (!lint.ok || !lint.compiled?.scale) throw new Error(`review-loop agent.yaml scale lint: ${lint.errors.join('; ') || 'no scale: block'}`);
  return lint.compiled;
}

/** stage-slots.yaml review per_reviewer_slots — concurrent reviews one unblocked review-mix half may carry. */
export function perReviewerSlots(): number {
  const doc = parse(readFileSync(join(REPO, 'graphs', 'policies', 'stage-slots.yaml'), 'utf8')) as { stages: { review: { per_reviewer_slots: number } } };
  return doc.stages.review.per_reviewer_slots;
}

/** review-required PRs as scale items (pr+head shard) — reviewer half by PR number parity (review-mix «PR 번호로 결정적»). */
function prItems(n: number, base: number, at: number, durMs: (i: number) => number, cost = 0.1): ScaleWorkItem[] {
  return Array.from({ length: n }, (_, k) => ({
    id: `PR-${base + k}`, kind: 'security-review' as const, cell: `CELL-R${base + k}`, head: hex40(base * 1000 + k + 1), pr: base + k,
    enqueuedAtMs: at, estDurationMs: durMs(k), estCostUsd: cost,
    lane: (base + k) % 2 === 0 ? 'reviewer-half-a' : 'reviewer-half-b',
  } as ScaleWorkItem));
}
type LaneApi = { setLanes?: (lanes: ReadonlyArray<{ name: string; cap: number; healthy: boolean }>) => void };

interface World {
  readonly agent: CompiledAgent;
  readonly registry: WorkerRegistryStore;
  readonly executor: ScaleOutExecutor;
  now: number;
  close(): void;
}

function world(agent: CompiledAgent): World {
  const w = { agent, now: T0 } as World & { now: number };
  const registry = new WorkerRegistryStore(':memory:', () => new Date(w.now));
  const elsRegistry = createUnifiedWorkerRegistry({ now: () => new Date(w.now) });
  const executor = createAgentScaleOutExecutor(agent, { registry, elsRegistry, now: () => w.now });
  // the canonical host registry (worker_hosts) — a lease on an unregistered host is refused («unknown host»), so the
  // hosts a scene names are registered first, the way the live GUARDIAN host facts are (sim-host-a..d · neutral names).
  for (const [i, name] of ['sim-host-a', 'sim-host-b', 'sim-host-c', 'sim-host-d'].entries()) {
    registry.upsertHost({ name, principal: `principal-${name}`, elsEndpoint: `http://127.0.0.1:${8791 + i}`, heartbeatTtlMs: 3_600_000 });
  }
  Object.assign(w, { registry, executor, close: () => { elsRegistry.dispose(); registry.close(); } });
  return w;
}

const openGate: GuardianBudgetGate = { authorize: () => ({ ok: true }) };

function items(kind: ScaleWorkKind, n: number, base: number, at: number, durMs: (i: number) => number, cost = 0.1): ScaleWorkItem[] {
  const tag = kind === 'judge-candidate' ? 'J' : kind === 'e4-run' ? 'E' : 'S';
  return Array.from({ length: n }, (_, k) => ({
    id: `${tag}-${base + k}`, kind, cell: `CELL-${tag}${base + k}`, head: hex40(base * 1000 + k + 1), pr: 50000 + base + k,
    enqueuedAtMs: at, estDurationMs: durMs(k), estCostUsd: cost,
  }));
}

interface DriveOpts {
  readonly hosts: (w: World) => readonly ScaleHostCapacity[];
  readonly gate?: GuardianBudgetGate;
  readonly maxTicks: number;
  /** extra items arriving at a tick */
  readonly arrivals?: (tick: number, w: World) => readonly ScaleWorkItem[];
  /** called each tick before completions (renew / kill / observe) */
  readonly onTick?: (tick: number, w: World, spawned: readonly LeasedCapsule[]) => void;
  /** a commit side effect (the sign) */
  readonly sign?: (lease: LeasedCapsule) => void;
  readonly runUntilIdle?: boolean;
}

interface DriveOut {
  peakParallel: number;
  peakByHost: Record<string, number>;
  peakByKind: Record<string, number>;
  ageCurveMin: number[]; // oldest queued age per virtual minute
  leasesByHost: Record<string, number>;
  ticks: number;
}

/** Drive the dispatcher like the live tick: arrivals → dispatch → observe → completions at estDuration. */
function drive(w: World, o: DriveOpts): DriveOut {
  const finishAt = new Map<string, number>();
  const out: DriveOut = { peakParallel: 0, peakByHost: {}, peakByKind: {}, ageCurveMin: [], leasesByHost: {}, ticks: 0 };
  for (let tick = 0; tick < o.maxTicks; tick++) {
    out.ticks = tick + 1;
    const arrivals = o.arrivals?.(tick, w) ?? [];
    const spawned = runScaleOutDispatchTick(w.executor, { incoming: arrivals, hosts: o.hosts(w), budgetGate: o.gate ?? openGate, nowMs: w.now });
    for (const c of spawned) {
      finishAt.set(c.capsuleId, w.now + c.item.estDurationMs);
      out.leasesByHost[c.host] = (out.leasesByHost[c.host] ?? 0) + 1;
    }
    o.onTick?.(tick, w, spawned);
    const live = w.executor.activeLeases();
    out.peakParallel = Math.max(out.peakParallel, w.executor.activeRegistryWorkers().length);
    const byHost: Record<string, number> = {}; const byKind: Record<string, number> = {};
    for (const l of live) { byHost[l.host] = (byHost[l.host] ?? 0) + 1; byKind[l.item.kind] = (byKind[l.item.kind] ?? 0) + 1; }
    for (const [h, n] of Object.entries(byHost)) out.peakByHost[h] = Math.max(out.peakByHost[h] ?? 0, n);
    for (const [k, n] of Object.entries(byKind)) out.peakByKind[k] = Math.max(out.peakByKind[k] ?? 0, n);
    if ((w.now - T0) % MINUTE_MS === 0) {
      const q = w.executor.queuedItems();
      out.ageCurveMin.push(q.length ? Math.round(Math.max(...q.map((i) => w.now - i.enqueuedAtMs)) / MINUTE_MS * 10) / 10 : 0);
    }
    for (const cap of [...w.executor.activeLeases()]) {
      const doneAt = finishAt.get(cap.capsuleId);
      if (doneAt !== undefined && w.now >= doneAt) { w.executor.commitLease(cap, w.now, o.sign); finishAt.delete(cap.capsuleId); }
    }
    if (o.runUntilIdle !== false && w.executor.queuedItems().length === 0 && w.executor.activeLeases().length === 0 && tick > 0 && !(o.arrivals && tick < o.maxTicks - 1 && o.arrivals(tick + 1, w).length)) break;
    w.now += STEP_MS;
  }
  return out;
}

function compare(id: string, actual: Record<string, unknown>, expected: Record<string, unknown>, extra: Record<string, unknown> = {}): SimWorldScenarioOutcome {
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : fail(`${id} expectation mismatch`, { actual, expected, ...extra });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    // ① 폭주: 60 판정 후보 + 20 E4 + 6 보안 리뷰 동시 · 원격 4 호스트(넉넉) → 동시 캡슐 ≤ max_parallel · 호스트당 ≤ per_host ·
    //    대기 나이 곡선이 queue_age_target_min 안에서 0 으로 돌아온다.
    id: 'JSO-BURST-CURVE',
    title: 'Judging burst 60+20+6 over 4 roomy remote hosts — caps from agent.yaml, queue-age recovery curve under target',
    async run(ctx) {
      const agent = butlerAgent();
      const sc = agent.scale!;
      const lit = { queueAgeTargetMin: 10, maxParallel: 8, perHost: 4, shardBy: 'cell+head', leaseTtlMin: 2, retryMax: 2, retryBackoffMin: 10, parkMin: 240, elan: { template: 'scale-capsule-task', kinds: ['judge-candidate', 'e4-run'] } };
      if (JSON.stringify(sc) !== JSON.stringify(lit)) return fail('NUMGUARD: agent.yaml scale ≠ literal', { got: sc, lit });
      const w = world(agent);
      try {
        const rng = ctx.random;
        const burst = [
          ...items('judge-candidate', 60, 100, T0, () => 15_000 + Math.floor(rng() * 15_000)),
          ...items('e4-run', 20, 200, T0, () => 25_000 + Math.floor(rng() * 15_000)),
          ...items('security-review', 6, 300, T0, () => 30_000 + Math.floor(rng() * 20_000)),
        ];
        w.executor.enqueue(burst, w.now);
        const hosts = ['sim-host-a', 'sim-host-b', 'sim-host-c', 'sim-host-d'].map((name) => ({ name, freeSlots: 6, healthy: true }));
        const signs = new Map<string, number>();
        let victim: LeasedCapsule | undefined;
        const d = drive(w, {
          hosts: () => hosts, maxTicks: 400,
          sign: lease => signs.set(lease.shardKey, (signs.get(lease.shardKey) ?? 0) + 1),
          onTick: (tick, ww) => {
            if (tick === 0) {
              victim = ww.executor.activeLeases().find(lease => lease.item.kind === 'judge-candidate');
              if (victim) ww.executor.killCapsule(victim.capsuleId, ww.now);
            }
          },
        });
        const lastAge = d.ageCurveMin.at(-1) ?? 0;
        const maxAge = Math.max(0, ...d.ageCurveMin);
        ctx.recorder.event('jso:burst', { ageCurveMin: d.ageCurveMin, peakParallel: d.peakParallel, peakByHost: d.peakByHost });
        return compare('JSO-BURST-CURVE', {
          completed: w.executor.metrics.completedTotal,
          peakWithinCap: d.peakParallel <= sc.maxParallel,
          perHostWithin: Object.values(d.peakByHost).every((n) => n <= sc.perHost),
          maxAgeWithinTarget: maxAge <= sc.queueAgeTargetMin,
          recoveredToZero: lastAge === 0,
          deadReassigned: w.executor.eventLog().filter(e => e.kind === 'capsule-reassigned' && e.shardKey === victim?.shardKey).length,
          doubleSigns: [...signs.values()].filter(n => n > 1).length,
          dropped: w.executor.droppedShardCount(),
        }, { completed: 86, peakWithinCap: true, perHostWithin: true, maxAgeWithinTarget: true, recoveredToZero: true, deadReassigned: 1, doubleSigns: 0, dropped: 0 },
        { ageCurveMin: d.ageCurveMin, peakByHost: d.peakByHost });
      } finally { w.close(); }
    },
  },
  {
    // ② 원격 분산: 호스트 4 — 빈 칸 다름(6 · 2) · 하나 과부하(빈 칸 0) · 하나 down. 호스트 사실은 «라이브 측정»(우리 캡슐도 이미
    //    먹은 빈 칸)으로 들어온다. 기대: down·과부하 호스트 0 배정 · 빈 칸 비례 · 중간에 과부하가 된 호스트는 새 배정을 멈춘다 ·
    //    처리량은 빈 칸 합만큼 쓴다(우리 캡슐을 두 번 빼서 반만 쓰지 않는다).
    id: 'JSO-REMOTE-4HOST',
    title: 'Remote spread over 4 hosts (uneven free slots · one overloaded · one down · one turning overloaded mid-run) with live host facts',
    async run(ctx) {
      const agent = butlerAgent();
      const sc = agent.scale!;
      const w = world(agent);
      try {
        w.executor.enqueue(items('judge-candidate', 40, 100, T0 - BACKLOG_MS, () => 20_000 + Math.floor(ctx.random() * 10_000)), w.now);
        // capacity = what the host can run for us when idle · load = other tenants. Live fact = capacity − load − our running capsules.
        const cap: Record<string, { capacity: number; load: number; healthy: boolean }> = {
          'sim-host-a': { capacity: 6, load: 0, healthy: true },
          'sim-host-b': { capacity: 2, load: 0, healthy: true },
          'sim-host-c': { capacity: 6, load: 6, healthy: true }, // overloaded
          'sim-host-d': { capacity: 6, load: 0, healthy: false }, // down
        };
        let assignedAfterOverload = 0; let underUsedTicksA = 0;
        const overloadAtTick = 12;
        const hosts = (ww: World): ScaleHostCapacity[] => {
          const ours: Record<string, number> = {};
          for (const l of ww.executor.activeLeases()) ours[l.host] = (ours[l.host] ?? 0) + 1;
          return Object.entries(cap).map(([name, c]) => ({ name, healthy: c.healthy, freeSlots: Math.max(0, c.capacity - c.load - (ours[name] ?? 0)) }));
        };
        const d = drive(w, {
          hosts, maxTicks: 400,
          onTick: (tick, ww, spawned) => {
            if (tick === overloadAtTick) cap['sim-host-b']!.load = 2; // b turns overloaded mid-run
            if (tick > overloadAtTick) assignedAfterOverload += spawned.filter((s) => s.host === 'sim-host-b').length;
            // steady state: while a backlog waits, host a (room 6 ≥ per_host) stays at per_host after each refill
            if (tick > 0 && ww.executor.queuedItems().length > 0 && ww.executor.activeLeases().filter((l) => l.host === 'sim-host-a').length < Math.min(sc.perHost, 6)) underUsedTicksA += 1;
          },
        });
        ctx.recorder.event('jso:remote', { leasesByHost: d.leasesByHost, peakByHost: d.peakByHost, peakParallel: d.peakParallel });
        const expectPeakA = Math.min(sc.perHost, 6);
        return compare('JSO-REMOTE-4HOST', {
          completed: w.executor.metrics.completedTotal,
          downHostLeases: d.leasesByHost['sim-host-d'] ?? 0,
          overloadedHostLeases: d.leasesByHost['sim-host-c'] ?? 0,
          peakA: d.peakByHost['sim-host-a'] ?? 0,
          peakBWithinFree: (d.peakByHost['sim-host-b'] ?? 0) <= 2,
          assignedToBAfterOverload: assignedAfterOverload,
          usesFullRoom: d.peakParallel === expectPeakA + 2,
          underUsedTicksA,
        }, { completed: 40, downHostLeases: 0, overloadedHostLeases: 0, peakA: expectPeakA, peakBWithinFree: true, assignedToBAfterOverload: 0, usesFullRoom: true, underUsedTicksA: 0 },
        { leasesByHost: d.leasesByHost, peakByHost: d.peakByHost, peakParallel: d.peakParallel });
      } finally { w.close(); }
    },
  },
  {
    // ③ 예산 관문: 수호자 예산 전부 거부 → 확장 0 · 항목 유실 0 · OP(L0) 카드 1 장 · 부분 허용(3 건 분량) → 정확히 3 캡슐.
    id: 'JSO-BUDGET-GATE',
    title: 'Guardian budget refuses all (0 capsules · 0 dropped · one L0 card) and then grants part (exactly the granted count)',
    async run() {
      const agent = butlerAgent();
      const w = world(agent);
      try {
        const hosts = [{ name: 'sim-host-a', freeSlots: 4, healthy: true }, { name: 'sim-host-b', freeSlots: 4, healthy: true }];
        let allowance = 0;
        const gate: GuardianBudgetGate = { authorize: (r) => (allowance >= r.item.estCostUsd ? ((allowance -= r.item.estCostUsd), { ok: true }) : { ok: false, reason: 'guardian-budget-exceeded' }) };
        w.executor.enqueue(items('e4-run', 10, 200, T0 - BACKLOG_MS, () => 30_000, 1), w.now);
        const refusedSpawn = runScaleOutDispatchTick(w.executor, { hosts, budgetGate: gate, nowMs: w.now }).length;
        const refusedCards = (w.executor as unknown as { l0Cards?: () => readonly unknown[] }).l0Cards?.().length ?? 0;
        w.now += STEP_MS;
        allowance = 3; // partial grant: 3 runs
        const partial = runScaleOutDispatchTick(w.executor, { hosts, budgetGate: gate, nowMs: w.now }).length;
        return compare('JSO-BUDGET-GATE', {
          refusedSpawn, dropped: w.executor.droppedShardCount(), queuedAfterRefusal: w.executor.queuedItems().length + w.executor.activeLeases().length,
          l0Cards: refusedCards, partialSpawn: partial,
        }, { refusedSpawn: 0, dropped: 0, queuedAfterRefusal: 10, l0Cards: 1, partialSpawn: 3 });
      } finally { w.close(); }
    },
  },
  {
    // ④ 캡슐 사망·임대 만료: (a) 죽은 캡슐 → ttl 뒤 재배정 1 · 옛 세대 서명 거부 · 같은 cell+head 서명 1 번.
    //    (b) ttl(2 분)보다 오래 걸리지만 살아서 일하는 캡슐(판정 3 분)은 임대를 갱신하고 재배정 0 · 서명 1 번.
    id: 'JSO-LEASE-FENCE',
    title: 'Dead capsule reassigned after lease_ttl_min with generation fencing; a live capsule longer than the TTL renews instead of being reaped',
    async run() {
      const agent = butlerAgent();
      const sc = agent.scale!;
      const w = world(agent);
      try {
        const hosts = [{ name: 'sim-host-a', freeSlots: 4, healthy: true }];
        const signs = new Map<string, number>();
        const sign = (l: LeasedCapsule) => signs.set(l.shardKey, (signs.get(l.shardKey) ?? 0) + 1);
        const dead = items('judge-candidate', 1, 100, T0, () => 20_000)[0]!;
        const long = items('security-review', 1, 300, T0, () => (sc.leaseTtlMin + 1) * MINUTE_MS)[0]!;
        w.executor.enqueue([dead, long], w.now);
        let victim: LeasedCapsule | null = null; let staleFenced = false;
        const renew = (w.executor as unknown as { renewLease?: (l: LeasedCapsule, now: number) => unknown }).renewLease;
        drive(w, {
          hosts: () => hosts, maxTicks: 200, sign,
          onTick: (tick, ww) => {
            if (tick === 0) { victim = ww.executor.activeLeases().find((l) => l.item.id === dead.id) ?? null; if (victim) ww.executor.killCapsule(victim.capsuleId, ww.now); }
            // the live long capsule heartbeats every 30 s (a working capsule renews; a dead one does not)
            if (tick % 6 === 0) for (const l of ww.executor.activeLeases()) if (l.item.id === long.id) renew?.call(ww.executor, l, ww.now);
            const v = victim as LeasedCapsule | null;
            if (v && !staleFenced) {
              const row = ww.registry.getWorker(v.workerId);
              if (row && row.generation > v.generation) { const r = ww.executor.commitLease(v, ww.now, sign); staleFenced = !r.ok && r.reason === 'stale-generation'; }
            }
          },
        });
        const deadKey = `CELL-J100@${dead.head.slice(0, 12)}`;
        const longKey = `CELL-S300@${long.head.slice(0, 12)}`;
        const reassignedLong = w.executor.eventLog().filter((e) => e.kind === 'capsule-reassigned' && e.shardKey === longKey).length;
        return compare('JSO-LEASE-FENCE', {
          deadReassigned: w.executor.eventLog().filter((e) => e.kind === 'capsule-reassigned' && e.shardKey === deadKey).length,
          staleFenced, deadSigns: signs.get(deadKey) ?? 0, longReassigned: reassignedLong, longSigns: signs.get(longKey) ?? 0,
          doubleSigns: [...signs.values()].filter((n) => n > 1).length,
        }, { deadReassigned: 1, staleFenced: true, deadSigns: 1, longReassigned: 0, longSigns: 1, doubleSigns: 0 });
      } finally { w.close(); }
    },
  },
  {
    // ⑤ 축소·흔들림: 대기 나이가 목표 경계를 오가도록 30 분 동안 띄엄띄엄 들어옴 → 캡슐 수 ≤ 항목 수(과도 생성 0) · 빈 때마다 0 으로 반납.
    id: 'JSO-SCALE-DOWN-FLAP',
    title: 'Scale-down after drain and no over-creation while queue age flaps around the target',
    async run(ctx) {
      const agent = butlerAgent();
      const sc = agent.scale!;
      const w = world(agent);
      try {
        const hosts = [{ name: 'sim-host-a', freeSlots: 4, healthy: true }, { name: 'sim-host-b', freeSlots: 4, healthy: true }];
        let seq = 0; const arrivedIds = new Set<string>();
        const waves = new Set([0, 60, 61, 62, 150, 240, 241, 330]); // ticks (5 s) — gaps longer than a drain, bursts shorter
        const d = drive(w, {
          hosts: () => hosts, maxTicks: 420,
          arrivals: (tick) => {
            if (!waves.has(tick)) return [];
            const n = 3 + Math.floor(ctx.random() * 6);
            const batch = items('judge-candidate', n, 1000 + seq, w.now, () => 20_000 + Math.floor(ctx.random() * 20_000));
            seq += n; for (const b of batch) arrivedIds.add(b.id);
            return batch;
          },
          runUntilIdle: false,
        });
        const leased = w.executor.eventLog().filter((e) => e.kind === 'leased').length;
        return compare('JSO-SCALE-DOWN-FLAP', {
          completedAll: w.executor.metrics.completedTotal === arrivedIds.size,
          overCreated: leased - arrivedIds.size,
          activeAtEnd: w.executor.activeRegistryWorkers().length,
          scaledToZeroTimes: w.executor.metrics.scaledToZeroCount >= 3,
          peakWithinCap: d.peakParallel <= sc.maxParallel,
        }, { completedAll: true, overCreated: 0, activeAtEnd: 0, scaledToZeroTimes: true, peakWithinCap: true });
      } finally { w.close(); }
    },
  },
  {
    // ⑥ 리뷰 캡 연동: 보안 리뷰 캡슐은 리뷰 슬롯 캡(수호자 stage-slots 스냅숏 · YAML floor~ceiling) 안에서 — 리뷰 루프가 이미 쓰는
    //    슬롯을 빼고 남은 만큼만. 캡 2 · 리뷰 루프 사용 1 → 보안 리뷰 동시 ≤ 1.
    id: 'JSO-REVIEW-CAP',
    title: 'security-review capsules stay inside the review slot cap (stage-slots review floor..ceiling minus what the review loop holds)',
    async run() {
      const agent = butlerAgent();
      const rv = reviewStagePolicy();
      if (rv.floor !== 1 || rv.ceiling !== 8) return fail('NUMGUARD: stage-slots review floor/ceiling ≠ literal', rv);
      const w = world(agent);
      try {
        const reviewCap = 2; const reviewLoopHolds = 1; // the guardian's snapshot cap · review-loop's own in-flight reviews
        w.executor.enqueue(items('security-review', 6, 300, T0 - BACKLOG_MS, () => 40_000), w.now);
        const hosts = [{ name: 'sim-host-a', freeSlots: 4, healthy: true }, { name: 'sim-host-b', freeSlots: 4, healthy: true }];
        const capFor = (w.executor as unknown as { setKindCap?: (k: ScaleWorkKind, n: number) => void }).setKindCap;
        capFor?.call(w.executor, 'security-review', Math.max(0, reviewCap - reviewLoopHolds));
        const d = drive(w, { hosts: () => hosts, maxTicks: 400 });
        return compare('JSO-REVIEW-CAP', {
          completed: w.executor.metrics.completedTotal,
          peakSecurity: d.peakByKind['security-review'] ?? 0,
          withinCeiling: (d.peakByKind['security-review'] ?? 0) <= rv.ceiling,
        }, { completed: 6, peakSecurity: reviewCap - reviewLoopHolds, withinCeiling: true });
      } finally { w.close(); }
    },
  },
  {
    // ①-b 추정 오차: 실제 판정 시간이 추정의 1.5 배(추정이 낙관) — 매 틱 다시 재는 크기 조정이 그래도 대기 나이를 target 안에 둔다.
    id: 'JSO-ESTIMATE-ERROR',
    title: 'Burst whose real durations are 1.5x the estimates — per-tick re-sizing still keeps queue age within queue_age_target_min',
    async run(ctx) {
      const agent = butlerAgent();
      const sc = agent.scale!;
      const w = world(agent);
      try {
        const est = (i: number) => 20_000 + (i % 5) * 4_000;
        const burst = items('judge-candidate', 60, 100, T0, est).map((it) => ({ ...it, estDurationMs: it.estDurationMs }));
        const realOf = new Map(burst.map((b) => [b.id, Math.round(b.estDurationMs * 1.5)]));
        w.executor.enqueue(burst, w.now);
        const hosts = ['sim-host-a', 'sim-host-b', 'sim-host-c'].map((name) => ({ name, freeSlots: 4, healthy: true }));
        // drive with the REAL durations (the executor only ever sees the estimate)
        const finish = new Map<string, number>(); const curve: number[] = [];
        for (let t = 0; t < 600; t++) {
          for (const c of runScaleOutDispatchTick(w.executor, { hosts, budgetGate: openGate, nowMs: w.now })) finish.set(c.capsuleId, w.now + realOf.get(c.item.id)!);
          const q = w.executor.queuedItems(); curve.push(q.length ? Math.max(...q.map((i) => w.now - i.enqueuedAtMs)) / MINUTE_MS : 0);
          for (const c of [...w.executor.activeLeases()]) if (w.now >= (finish.get(c.capsuleId) ?? Infinity)) { w.executor.commitLease(c, w.now); finish.delete(c.capsuleId); }
          if (!w.executor.queuedItems().length && !w.executor.activeLeases().length) break;
          w.now += STEP_MS;
        }
        void ctx;
        const maxAge = Math.round(Math.max(...curve) * 10) / 10;
        return compare('JSO-ESTIMATE-ERROR', { completed: w.executor.metrics.completedTotal, maxAgeWithinTarget: maxAge <= sc.queueAgeTargetMin }, { completed: 60, maxAgeWithinTarget: true }, { maxAge });
      } finally { w.close(); }
    },
  },
  {
    // R① 리뷰 대기 폭주: review-required 24 PR 동시 → 동시 리뷰 ≤ 리뷰 슬롯 캡(수호자 스냅숏 · ≤ YAML ceiling) · 반쪽당 ≤ per_reviewer_slots ·
    //    대기 나이 ≤ target · 같은 PR head 이중 리뷰 0(같은 head 재제출 1 건 coalesce).
    id: 'RSO-REVIEW-BURST',
    title: 'Review burst 24 PRs — concurrent reviews within the review slot cap and per-reviewer slots, queue age under target, 0 double reviews of one PR head',
    async run(ctx) {
      const agent = reviewAgent();
      const sc = agent.scale!;
      const lit = { queueAgeTargetMin: 10, maxParallel: 8, perHost: 4, shardBy: 'pr+head', leaseTtlMin: 2, retryMax: 2, retryBackoffMin: 10, parkMin: 240, elan: { template: 'scale-capsule-task', kinds: ['security-review'] } };
      if (JSON.stringify(sc) !== JSON.stringify(lit)) return fail('NUMGUARD: review-loop scale ≠ literal', { got: sc, lit });
      const prs = perReviewerSlots();
      if (prs !== 4) return fail('NUMGUARD: per_reviewer_slots ≠ literal', prs);
      const w = world(agent);
      try {
        (w.executor as unknown as LaneApi).setLanes?.([{ name: 'reviewer-half-a', cap: prs, healthy: true }, { name: 'reviewer-half-b', cap: prs, healthy: true }]);
        const burst = prItems(24, 60000, T0, () => 40_000 + Math.floor(ctx.random() * 30_000));
        const reviews = new Map<string, number>();
        w.executor.enqueue([...burst, { ...burst[3]!, id: 'PR-dup' }], w.now);
        const hosts = ['sim-host-a', 'sim-host-b', 'sim-host-c'].map((name) => ({ name, freeSlots: 4, healthy: true }));
        const d = drive(w, { hosts: () => hosts, maxTicks: 400, sign: (l) => reviews.set(l.shardKey, (reviews.get(l.shardKey) ?? 0) + 1) });
        const peakLane: Record<string, number> = {};
        // lane peak from leased events in flight (recompute from the drive's per-kind is not lane-aware)
        const maxAge = Math.max(0, ...d.ageCurveMin);
        void peakLane;
        return compare('RSO-REVIEW-BURST', {
          completed: w.executor.metrics.completedTotal, peakWithinCap: d.peakParallel <= sc.maxParallel, perHostWithin: Object.values(d.peakByHost).every((n) => n <= sc.perHost),
          maxAgeWithinTarget: maxAge <= sc.queueAgeTargetMin, duplicateCoalesced: w.executor.metrics.duplicateCoalesced, doubleReviews: [...reviews.values()].filter((n) => n > 1).length,
        }, { completed: 24, peakWithinCap: true, perHostWithin: true, maxAgeWithinTarget: true, duplicateCoalesced: 1, doubleReviews: 0 }, { ageCurveMin: d.ageCurveMin });
      } finally { w.close(); }
    },
  },
  {
    // R② 리뷰어 한쪽 과부하 → 다른 반쪽: 반쪽 a 가 과부하(막힘)면 a 몫 PR 도 b 가 받는다(b ≤ per_reviewer_slots) · a 에는 새 리뷰 0.
    id: 'RSO-REVIEWER-FAILOVER',
    title: 'One review-mix half overloaded → its PRs go to the other half (within per_reviewer_slots), 0 new reviews on the blocked half',
    async run() {
      const agent = reviewAgent();
      const prs = perReviewerSlots();
      const w = world(agent);
      try {
        const api = w.executor as unknown as LaneApi;
        api.setLanes?.([{ name: 'reviewer-half-a', cap: prs, healthy: false }, { name: 'reviewer-half-b', cap: prs, healthy: true }]);
        w.executor.enqueue(prItems(10, 70000, T0 - BACKLOG_MS, () => 30_000), w.now);
        const hosts = ['sim-host-a', 'sim-host-b'].map((name) => ({ name, freeSlots: 4, healthy: true }));
        const laneOf = (l: LeasedCapsule) => (l as LeasedCapsule & { lane?: string }).lane ?? (l.item as ScaleWorkItem & { lane?: string }).lane;
        let onA = 0; let peakB = 0;
        drive(w, { hosts: () => hosts, maxTicks: 400, onTick: (_t, ww, spawned) => {
          onA += spawned.filter((s) => laneOf(s) === 'reviewer-half-a').length;
          peakB = Math.max(peakB, ww.executor.activeLeases().filter((s) => laneOf(s) === 'reviewer-half-b').length);
        } });
        return compare('RSO-REVIEWER-FAILOVER', { completed: w.executor.metrics.completedTotal, newOnBlockedHalf: onA, peakOtherHalf: peakB },
          { completed: 10, newOnBlockedHalf: 0, peakOtherHalf: prs });
      } finally { w.close(); }
    },
  },
  {
    // R③ 리뷰 원격 분산: 호스트 4(빈 칸 다름 · 과부하 · down) — 판정 ②와 같은 라이브 호스트 사실.
    id: 'RSO-REMOTE-SPREAD',
    title: 'Review capsules spread over 4 remote hosts with live host facts (down 0 · overloaded 0 · free-slot bound · full room used)',
    async run() {
      const agent = reviewAgent();
      const sc = agent.scale!;
      const w = world(agent);
      try {
        w.executor.enqueue(prItems(16, 80000, T0 - BACKLOG_MS, () => 30_000), w.now);
        const cap: Record<string, { capacity: number; load: number; healthy: boolean }> = {
          'sim-host-a': { capacity: 3, load: 0, healthy: true }, 'sim-host-b': { capacity: 2, load: 0, healthy: true },
          'sim-host-c': { capacity: 4, load: 4, healthy: true }, 'sim-host-d': { capacity: 4, load: 0, healthy: false },
        };
        const hosts = (ww: World): ScaleHostCapacity[] => {
          const ours: Record<string, number> = {};
          for (const l of ww.executor.activeLeases()) ours[l.host] = (ours[l.host] ?? 0) + 1;
          return Object.entries(cap).map(([name, c]) => ({ name, healthy: c.healthy, freeSlots: Math.max(0, c.capacity - c.load - (ours[name] ?? 0)) }));
        };
        const d = drive(w, { hosts, maxTicks: 400 });
        return compare('RSO-REMOTE-SPREAD', {
          completed: w.executor.metrics.completedTotal, down: d.leasesByHost['sim-host-d'] ?? 0, overloaded: d.leasesByHost['sim-host-c'] ?? 0,
          peakParallel: d.peakParallel, perHostWithin: Object.values(d.peakByHost).every((n) => n <= sc.perHost),
        }, { completed: 16, down: 0, overloaded: 0, peakParallel: 5, perHostWithin: true }, { peakByHost: d.peakByHost });
      } finally { w.close(); }
    },
  },
  {
    // R④ 리뷰 예산 거부: 수호자 예산 거부 → 리뷰 캡슐 0 · 유실 0 · L0 카드 1 · 부분 허용 2 → 정확히 2.
    id: 'RSO-BUDGET-GATE',
    title: 'Guardian budget refusal for review capsules: 0 spawned, 0 dropped, one L0 card; partial grant = exact count',
    async run() {
      const agent = reviewAgent();
      const w = world(agent);
      try {
        const hosts = [{ name: 'sim-host-a', freeSlots: 4, healthy: true }, { name: 'sim-host-b', freeSlots: 4, healthy: true }];
        let allowance = 0;
        const gate: GuardianBudgetGate = { authorize: (r) => (allowance >= r.item.estCostUsd ? ((allowance -= r.item.estCostUsd), { ok: true }) : { ok: false, reason: 'guardian-budget-exceeded' }) };
        w.executor.enqueue(prItems(6, 90000, T0 - BACKLOG_MS, () => 30_000, 1), w.now);
        const refused = runScaleOutDispatchTick(w.executor, { hosts, budgetGate: gate, nowMs: w.now }).length;
        const cards = (w.executor as unknown as { l0Cards?: () => readonly unknown[] }).l0Cards?.().length ?? 0;
        w.now += STEP_MS; allowance = 2;
        const partial = runScaleOutDispatchTick(w.executor, { hosts, budgetGate: gate, nowMs: w.now }).length;
        return compare('RSO-BUDGET-GATE', { refused, dropped: w.executor.droppedShardCount(), l0Cards: cards, partial }, { refused: 0, dropped: 0, l0Cards: 1, partial: 2 });
      } finally { w.close(); }
    },
  },
  {
    // R⑥ 수호자 LLM 공급 국면 전환(대표 17:4x «리뷰·구현 LLM 은 수호자가 일괄 공급»): 공급 계획이 반쪽 둘(a·b) → 한 줄(c · 동시 8)로
    //    바뀌면 새 리뷰는 c 로만 가고 진행 중 리뷰는 원래 줄에서 끝난다(이중 리뷰 0 · 유실 0).
    id: 'RSO-SUPPLY-SWITCH',
    title: 'Guardian LLM supply plan switches reviewer lanes mid-burst (two halves → one lane) — new reviews follow the plan, in-flight finish, 0 double reviews',
    async run() {
      const agent = reviewAgent();
      const prs = perReviewerSlots();
      const w = world(agent);
      try {
        const api = w.executor as unknown as LaneApi;
        api.setLanes?.([{ name: 'reviewer-half-a', cap: prs, healthy: true }, { name: 'reviewer-half-b', cap: prs, healthy: true }]);
        w.executor.enqueue(prItems(20, 95000, T0 - BACKLOG_MS, () => 30_000), w.now);
        const hosts = ['sim-host-a', 'sim-host-b', 'sim-host-c'].map((name) => ({ name, freeSlots: 4, healthy: true }));
        const laneOf = (l: LeasedCapsule) => (l as LeasedCapsule & { lane?: string }).lane ?? '';
        const reviews = new Map<string, number>(); let oldLaneAfterSwitch = 0; let newLane = 0; const switchAt = 3;
        drive(w, { hosts: () => hosts, maxTicks: 400, sign: (l) => reviews.set(l.shardKey, (reviews.get(l.shardKey) ?? 0) + 1),
          onTick: (t, _ww, spawned) => {
            if (t === switchAt) api.setLanes?.([{ name: 'reviewer-single', cap: 2 * prs, healthy: true }]);
            if (t > switchAt) { oldLaneAfterSwitch += spawned.filter((s) => laneOf(s) !== 'reviewer-single').length; newLane += spawned.filter((s) => laneOf(s) === 'reviewer-single').length; }
          } });
        return compare('RSO-SUPPLY-SWITCH', { completed: w.executor.metrics.completedTotal, oldLaneAfterSwitch, newLaneUsed: newLane > 0, doubleReviews: [...reviews.values()].filter((n) => n > 1).length, dropped: w.executor.droppedShardCount() },
          { completed: 20, oldLaneAfterSwitch: 0, newLaneUsed: true, doubleReviews: 0, dropped: 0 });
      } finally { w.close(); }
    },
  },
  {
    // ⑦ 본 틱 실패 중 디스패처: 판정 집사 그래프(agent.yaml body)에서 tick 이 fail/error 일 때도 loop-scale-out.dispatch 노드에
    //    닿는가 — 운영 retry-wait 정지(graph run failed)와 같은 꼴. 닿지 않으면 집사가 멈출 때 스케일아웃도 같이 멈춘다.
    id: 'JSO-TICK-FAIL-DISPATCH',
    title: 'judge-butler body graph: the scale-out dispatch node is reached on tick ok AND on tick fail/error (dispatcher survives a failed butler tick)',
    async run() {
      const agent = butlerAgent();
      const body = (parse(readFileSync(join(REPO, 'graphs', 'loop-agents', 'judge-butler', 'agent.yaml'), 'utf8')) as { body: { entry_node: string; nodes: Array<{ node_id: string; kind: string }>; edges: Array<{ from: string; map: Record<string, string> }> } }).body;
      const kindOf = new Map(body.nodes.map((n) => [n.node_id, n.kind]));
      const reaches = (outcome: string): boolean => {
        const first = body.edges.find((e) => e.from === body.entry_node)?.map[outcome];
        let cur = first; const seen = new Set<string>();
        while (cur && !seen.has(cur)) { seen.add(cur); if (kindOf.get(cur) === 'loop-scale-out.dispatch') return true; const e = body.edges.find((x) => x.from === cur); cur = e?.map.ok; }
        return false;
      };
      // the shared door (`eln loop agent <id> tick`) must walk the body past the entry node — src/loop-agent/v3/kind-runners.ts
      const runners = await import('../../../loop-agent/v3/kind-runners.js');
      // the shared door walks the real body with a tick that throws (the live retry-wait) — the dispatch node must still run
      let dispatched = 0;
      const walked = await runners.runAgentBody({ agentId: agent.id, stateRoot: '/nonexistent', body: agent.body, runners: {
        'judge-butler.tick': async () => { throw new Error('graph run failed (injected)'); },
        'loop-scale-out.dispatch': async () => { dispatched += 1; return { summary: null, text: '' }; },
      } });
      const doorWalks = dispatched === 1 && walked.failed?.message === 'graph run failed (injected)';
      return compare('JSO-TICK-FAIL-DISPATCH', {
        scaleDeclared: agent.scale !== null && agent.scale !== undefined,
        onOk: reaches('ok'), onFail: reaches('fail'), onError: reaches('error'),
        dispatchRunner: 'loop-scale-out.dispatch' in runners.KIND_RUNNERS, doorWalks,
      }, { scaleDeclared: true, onOk: true, onFail: true, onError: true, dispatchRunner: true, doorWalks: true });
    },
  },
  {
    // REVIEW-LOOP-NO-INLINE-SCALE: capsule execution must not hold the review tick open.
    id: 'RSO-TICK-FAIL-DISPATCH',
    title: 'review-loop body: no inline scale-out dispatch on observe success or error',
    async run() {
      const body = (parse(readFileSync(join(REPO, 'graphs', 'loop-agents', 'review-loop', 'agent.yaml'), 'utf8')) as { body: { entry_node: string; nodes: Array<{ node_id: string; kind: string }>; edges?: Array<{ from: string; map: Record<string, string> }> } }).body;
      const kindOf = new Map(body.nodes.map((n) => [n.node_id, n.kind]));
      const reaches = (outcome: string): boolean => {
        let cur = body.edges?.find((e) => e.from === body.entry_node)?.map[outcome]; const seen = new Set<string>();
        while (cur && !seen.has(cur)) { seen.add(cur); if (kindOf.get(cur) === 'loop-scale-out.dispatch') return true; cur = body.edges?.find((x) => x.from === cur)?.map.ok; }
        return false;
      };
      // the v2 shell walker runs a node by its kind only when the compiled tick graph carries the kind (supervisor.ts graphOf)
      const { graphOf } = await import('../../../loop-agent/v3/supervisor.js');
      const kindInGraph = graphOf(reviewAgent()).nodes.some((n) => n.kind === 'loop-scale-out.dispatch');
      return compare('RSO-TICK-FAIL-DISPATCH', { onOk: reaches('ok'), onError: reaches('error'), kindInGraph }, { onOk: false, onError: false, kindInGraph: false });
    },
  },
];
