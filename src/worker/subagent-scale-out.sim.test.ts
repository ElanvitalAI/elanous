// SUBAGENT-SCALE-OUT sim (대표 12-04 01:09 «위에 모두 시뮬레이션으로 강화해서 진행»). One session fans out N subagents over a
// fake world: in-process slots, worker hosts (child harness) and a Pod pool, each child a deferred the scene settles on a
// virtual clock. Covered: 30 items with 11 local slots → 19 remote · a host goes offline → re-dispatch · a child crashes → one
// failure notification and its lease released · the parent turn ended → results still delivered · nested fan-out refused ·
// remote budget cap · a duplicate result dropped · throughput vs the old fixed 11. Expectations are independent literals (규칙 11).
import { describe, expect, test } from 'bun:test';
import {
  createSubagentScaleOut, formatScaleOutKpiLine, HostOfflineError, liveScaleOutHost, liveSubagentCeiling, loadSubagentScaleOutPolicy, localSubagentCeiling,
  parseSubagentScaleOutPolicy, placeSubagent, type ChildResult, type OverflowHost, type OverflowTarget, type SubagentEnvelope,
  type SubagentNotification, type SubagentScaleOutPolicy,
} from './subagent-scale-out.js';

const policy = loadSubagentScaleOutPolicy();
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setTimeout(r, 0)); };
const env = (i: number, extra: Partial<SubagentEnvelope> = {}): SubagentEnvelope =>
  ({ taskId: `t${String(i).padStart(2, '0')}`, description: `research ${i}`, prompt: `item ${i}`, subagentType: 'general-purpose', depth: 0, ...extra });

interface Pending { readonly taskId: string; readonly where: string; readonly resolve: (r: ChildResult) => void; readonly reject: (e: unknown) => void }

/** A fake world: hosts with a capacity · a live lease count per host · a virtual clock · every child a deferred. */
function world(opts: { hosts?: Record<string, { target: OverflowTarget; cap: number }>; ceiling?: number; policy?: SubagentScaleOutPolicy } = {}) {
  const hostCaps = opts.hosts ?? { 'worker-b': { target: 'child-harness', cap: 10 }, 'worker-a': { target: 'child-harness', cap: 9 }, 'pod-a': { target: 'pod', cap: 5 } };
  const offline = new Set<string>();
  const used: Record<string, number> = {};
  const pending: Pending[] = [];
  const notes: (SubagentNotification & { turnOpen: boolean })[] = [];
  let clock = Date.UTC(2026, 11, 3, 16, 10, 0);
  let turnOpen = true;
  const deferred = (taskId: string, where: string): Promise<ChildResult> => new Promise((resolve, reject) => {
    used[where] = (used[where] ?? 0) + 1;
    const done = (): void => { used[where] = (used[where] ?? 1) - 1; };
    pending.push({ taskId, where, resolve: (r) => { done(); resolve(r); }, reject: (e) => { done(); reject(e); } });
  });
  const so = createSubagentScaleOut({
    policy: opts.policy ?? policy,
    localCeiling: opts.ceiling ?? 11,
    ports: {
      runLocal: (e) => deferred(e.taskId, 'local'),
      runRemote: (e, host) => deferred(e.taskId, host),
      hosts: (): OverflowHost[] => Object.entries(hostCaps).map(([name, h]) =>
        ({ name, target: h.target, online: !offline.has(name), freeSlots: Math.max(0, h.cap - (used[name] ?? 0)) })),
      deliver: (n) => { notes.push({ ...n, turnOpen }); },
      now: () => clock,
    },
  });
  const take = (pred: (p: Pending) => boolean): Pending[] => {
    const out = pending.filter(pred);
    for (const p of out) pending.splice(pending.indexOf(p), 1);
    return out;
  };
  return {
    so, notes, pending, offline,
    advance: (min: number): void => { clock += min * 60_000; },
    closeTurn: (): void => { turnOpen = false; },
    finish: async (pred: (p: Pending) => boolean = () => true): Promise<number> => {
      const done = take(pred);
      for (const p of done) p.resolve({ ok: true, output: `answer ${p.taskId}` });
      await flush();
      return done.length;
    },
    crash: async (taskId: string, why: unknown): Promise<void> => { for (const p of take((x) => x.taskId === taskId)) p.reject(why); await flush(); },
    where: (): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const p of pending) out[p.where] = (out[p.where] ?? 0) + 1;
      return out;
    },
  };
}

describe('policy and local ceiling — numbers from graphs/policies/subagent-scale-out.yaml', () => {
  test('the policy file reads as written', () => {
    // UNIFIED-FLEET-POOL: no local floor/cap and no remote budget / live / per-host count in the file any more
    expect(Object.keys(policy).sort()).toEqual(['kpiLedgerMaxLines', 'kpiStaleMin', 'kpiWindowMin', 'maxDepth', 'overflow', 'sessionFanoutCeiling']);
    expect(policy.overflow).toEqual({ targets: ['child-harness', 'pod'], heavyBudgetMinutes: 30, heavySubagentTypes: [], maxRedispatch: 2, remoteTimeoutMin: 30 });
    expect(policy.maxDepth).toBe(1);
    expect([policy.kpiWindowMin, policy.kpiLedgerMaxLines, policy.kpiStaleMin]).toEqual([60, 5000, 120]);
  });

  test('a malformed file names every bad key', () => {
    expect(() => parseSubagentScaleOutPolicy({ overflow: { targets: ['vm'] }, nesting: {}, kpi: {} }))
      .toThrow('graphs/policies/subagent-scale-out.yaml: overflow.targets: a list of child-harness | pod is required; session_fanout_ceiling: a positive integer is required; overflow.heavy.budget_minutes_at_least: a positive integer is required');
  });

  test('ceiling = min(RAM · CPU) of the fleet pool in-process body — no floor 11, no cap 24, never below 1 (liveness)', () => {
    expect(localSubagentCeiling({ totalRamMb: 16384, freeRamMb: 16000, cpus: 4, load1: 0 })).toEqual({ ceiling: 16, ramSlots: 76, cpuSlots: 16, limitedBy: 'cpu' });
    expect(localSubagentCeiling({ totalRamMb: 16384, freeRamMb: 16000, cpus: 4, load1: 3 })).toEqual({ ceiling: 4, ramSlots: 76, cpuSlots: 4, limitedBy: 'cpu' });
    expect(localSubagentCeiling({ totalRamMb: 65536, freeRamMb: 60000, cpus: 32, load1: 2 })).toEqual({ ceiling: 120, ramSlots: 375, cpuSlots: 120, limitedBy: 'cpu' });
    expect(localSubagentCeiling({ totalRamMb: 8192, freeRamMb: 2000, cpus: 16, load1: 0 })).toEqual({ ceiling: 12, ramSlots: 12, cpuSlots: 64, limitedBy: 'ram' });
    expect(localSubagentCeiling({ totalRamMb: 8192, freeRamMb: 100, cpus: 4, load1: 4 })).toEqual({ ceiling: 1, ramSlots: 0, cpuSlots: 0, limitedBy: 'liveness' });
  });
});

describe('placement (pure)', () => {
  const hosts: OverflowHost[] = [
    { name: 'worker-b', target: 'child-harness', online: true, freeSlots: 3 },
    { name: 'worker-a', target: 'child-harness', online: true, freeSlots: 5 },
    { name: 'pod-a', target: 'pod', online: true, freeSlots: 9 },
  ];
  const base = { localLive: 11, localCeiling: 11, hosts, tried: [] as string[], remoteLive: 0, remoteDispatched: 0, policy };
  test('local while a slot is free', () => {
    expect(placeSubagent({ ...base, envelope: env(1), localLive: 10 })).toEqual({ kind: 'local' });
  });
  test('ceiling full → the child-harness host with most free slots (targets before pod)', () => {
    expect(placeSubagent({ ...base, envelope: env(1) })).toEqual({ kind: 'remote', host: 'worker-a', target: 'child-harness', reason: 'ceiling' });
  });
  test('a host already tried for this launch is skipped', () => {
    expect(placeSubagent({ ...base, envelope: env(1), tried: ['worker-a'] })).toEqual({ kind: 'remote', host: 'worker-b', target: 'child-harness', reason: 'ceiling' });
  });
  test('heavy (budget ≥ 30 min) goes remote even with a free local slot', () => {
    expect(placeSubagent({ ...base, envelope: env(1, { budgetMinutes: 45 }), localLive: 0 })).toEqual({ kind: 'remote', host: 'worker-a', target: 'child-harness', reason: 'heavy' });
  });
  test('no host left → queue with the reason', () => {
    expect(placeSubagent({ ...base, envelope: env(1), hosts: [] })).toEqual({ kind: 'queue', reason: 'local ceiling 11 full · no worker host with a free slot' });
  });
  test('nested launch is refused with one line', () => {
    expect(placeSubagent({ ...base, envelope: env(1, { depth: 1 }) })).toEqual({ kind: 'refused', reason: 'nested fan-out refused — a subagent (depth 1) does not launch subagents (nesting.max_depth 1)' });
  });
});

describe('scene — one session fans out over in-process slots, worker hosts and a Pod pool', () => {
  test('30 items with 11 local slots → 11 local · 19 remote (worker-b 10 · worker-a 9) · 30 notifications, one per task id · 0 leases left', async () => {
    const w = world();
    for (let i = 1; i <= 30; i++) w.so.launch(env(i));
    expect(w.where()).toEqual({ local: 11, 'worker-b': 10, 'worker-a': 9 });
    expect(w.so.snapshot()).toMatchObject({ localLive: 11, remoteLive: 19, queued: 0, concurrent: 30, peakConcurrent: 30, remoteDispatched: 19 });
    expect(w.so.snapshot().leases.length).toBe(19);
    w.advance(10);
    expect(await w.finish()).toBe(30);
    expect(w.notes.length).toBe(30);
    expect(new Set(w.notes.map((n) => n.taskId)).size).toBe(30);
    expect(w.so.snapshot()).toMatchObject({ concurrent: 0, delivered: 30, failed: 0, duplicatesDropped: 0, leases: [], byHost: { local: 11, 'worker-b': 10, 'worker-a': 9 } });
  });

  test('a worker host goes offline → its 10 children re-dispatch (pod 5 · local queue 5) · every task delivered once', async () => {
    const w = world();
    for (let i = 1; i <= 30; i++) w.so.launch(env(i));
    w.offline.add('worker-b');
    for (const p of w.pending.filter((x) => x.where === 'worker-b')) w.crash(p.taskId, new HostOfflineError('worker-b'));
    await flush();
    expect(w.where()).toEqual({ local: 11, 'worker-a': 9, 'pod-a': 5 });
    expect(w.so.snapshot()).toMatchObject({ queued: 5, redispatched: 10, remoteDispatched: 19 });
    expect(await w.finish((p) => p.where === 'local')).toBe(11);
    expect(w.where()).toEqual({ local: 5, 'worker-a': 9, 'pod-a': 5 });
    expect(await w.finish()).toBe(19);
    expect(w.notes.length).toBe(30);
    expect(new Set(w.notes.map((n) => n.taskId)).size).toBe(30);
    expect(w.so.snapshot()).toMatchObject({ delivered: 30, failed: 0, queued: 0, leases: [], byHost: { local: 16, 'worker-a': 9, 'pod-a': 5 } });
  });

  test('re-dispatch spent → one failure notification naming the host', async () => {
    const w = world({ hosts: { a: { target: 'child-harness', cap: 1 }, b: { target: 'child-harness', cap: 1 }, c: { target: 'child-harness', cap: 1 } }, ceiling: 0 });
    // ceiling 0 is only reachable here (the policy floor is 11) — every launch goes remote
    w.so.launch(env(1));
    for (const h of ['a', 'b', 'c']) { w.offline.add(h); await w.crash('t01', new HostOfflineError(h)); }
    expect(w.notes).toEqual([{ taskId: 't01', ok: false, output: 'worker host c went offline and re-dispatch is spent (2/2)', ranOn: 'c', at: Date.UTC(2026, 11, 3, 16, 10, 0), turnOpen: true }]);
    expect(w.so.snapshot()).toMatchObject({ redispatched: 2, failed: 1, leases: [], concurrent: 0 });
  });

  test('a child crashes → exactly one failure notification · its lease released · the others still delivered', async () => {
    const w = world();
    for (let i = 1; i <= 15; i++) w.so.launch(env(i));
    const remoteOne = w.pending.find((p) => p.where !== 'local')!;
    await w.crash(remoteOne.taskId, new Error('segfault'));
    expect(w.notes).toEqual([{ taskId: 't12', ok: false, output: 'child crashed on worker-b: segfault', ranOn: 'worker-b', at: Date.UTC(2026, 11, 3, 16, 10, 0), turnOpen: true }]);
    expect(w.so.snapshot().leases.map((l) => l.taskId)).toEqual(['t13', 't14', 't15']);
    await w.finish();
    expect(w.notes.length).toBe(15);
    expect(w.notes.filter((n) => !n.ok).map((n) => n.taskId)).toEqual(['t12']);
    expect(w.so.snapshot()).toMatchObject({ delivered: 14, failed: 1, leases: [] });
  });

  test('the parent turn ended → every result is still delivered to the session sink', async () => {
    const w = world();
    for (let i = 1; i <= 20; i++) w.so.launch(env(i));
    w.closeTurn();
    await w.finish();
    expect(w.notes.length).toBe(20);
    expect(w.notes.every((n) => n.turnOpen === false)).toBe(true);
  });

  test('nested fan-out from inside a subagent is refused — no notification, no slot', async () => {
    const w = world();
    expect(w.so.launch(env(1, { depth: 1 }))).toEqual({ accepted: false, taskId: 't01', reason: 'nested fan-out refused — a subagent (depth 1) does not launch subagents (nesting.max_depth 1)' });
    await flush();
    expect(w.notes).toEqual([]);
    expect(w.so.snapshot()).toMatchObject({ launched: 0, refused: 1, concurrent: 0 });
  });

  test('no session count (old budget 40 · live 20 gone): 60 launches → 11 local · every free host slot (10 · 9 · 5) · 25 queued', async () => {
    const w = world();
    for (let i = 1; i <= 60; i++) w.so.launch(env(i));
    expect(w.where()).toEqual({ local: 11, 'worker-b': 10, 'worker-a': 9, 'pod-a': 5 });
    expect(w.so.snapshot()).toMatchObject({ queued: 25, concurrent: 35, remoteDispatched: 24 });
    for (let wave = 0; wave < 4; wave++) await w.finish();
    expect(w.notes.length).toBe(60);
    expect(w.so.snapshot()).toMatchObject({ delivered: 60, leases: [] });
  });

  test('a duplicate result (late envelope after the task was answered) is dropped and counted', async () => {
    const w = world();
    w.so.launch(env(1));
    await w.finish();
    expect(w.so.acceptResult('t01', 'worker-b', { ok: true, output: 'late copy' })).toBe(false);
    expect(w.notes.map((n) => n.output)).toEqual(['answer t01']);
    expect(w.so.snapshot()).toMatchObject({ delivered: 1, duplicatesDropped: 1 });
  });

  test('an out-of-band result wins over the in-flight attempt · that attempt finishing later is a counted duplicate', async () => {
    const w = world({ ceiling: 0 });
    w.so.launch(env(1));
    expect(w.so.acceptResult('t01', 'worker-a', { ok: true, output: 'from the first host' })).toBe(true);
    expect(w.so.snapshot().leases).toEqual([]);
    await w.finish();
    expect(w.notes.map((n) => `${n.taskId}:${n.output}`)).toEqual(['t01:from the first host']);
    expect(w.so.snapshot()).toMatchObject({ delivered: 1, duplicatesDropped: 1, concurrent: 0 });
  });

  test('throughput: 30 ten-minute items — fixed 11 takes 3 waves (30 min) · scale-out takes 1 wave (10 min) · peak 11 vs 30', async () => {
    const fixed = world({ hosts: {} });
    for (let i = 1; i <= 30; i++) fixed.so.launch(env(i));
    let waves = 0;
    while (fixed.pending.length > 0) { fixed.advance(10); await fixed.finish(); waves++; }
    expect(waves).toBe(3);
    const out = world();
    for (let i = 1; i <= 30; i++) out.so.launch(env(i));
    out.advance(10);
    await out.finish();
    expect(out.notes.length).toBe(30);
    // at the 10-minute mark: fixed delivered 11 (one wave) · scale-out 30 — per hour inside a 60-min window
    expect(out.so.snapshot()).toMatchObject({ outputsInWindow: 30, outputsPerHour: 30 });
    expect(fixed.so.snapshot()).toMatchObject({ outputsInWindow: 30, peakConcurrent: 11 });
    expect(out.so.snapshot().peakConcurrent).toBe(30);
    expect(formatScaleOutKpiLine(out.so.snapshot())).toBe('subagents: 0 running (local 0/11 · remote 0) · queued 0 · peak 30 · outputs/h 30 · delivered 30 · failed 0 · redispatched 0 · duplicates dropped 0');
  });
});

test('a test process sizes itself from the fixed idle host, whatever the load of the machine', () => {
  expect(liveScaleOutHost()).toEqual({ totalRamMb: 16_384, freeRamMb: 16_000, cpus: 4, load1: 0 });
  expect(liveSubagentCeiling()).toEqual({ ceiling: 16, ramSlots: 76, cpuSlots: 16, limitedBy: 'cpu' });
});
