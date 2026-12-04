// SIM-WORLD worker · MAP-REDUCE@1 (SUBAGENT-SCALE-OUT core · 대표 12-04 01:55). The real map (src/worker/map-reduce.ts) over a
// fake world: 11 local slots, two worker hosts and a Pod pool, every shard a deferred the scene settles in a seed-shuffled order.
// Five scenes: 30 shards over 11 local slots · a host dies mid-shard · one shard always fails · a duplicate result · cancel
// mid-run. Every scene ends with 0 shard leases held.
import type { ChildResult, OverflowHost, OverflowTarget } from '../../../worker/subagent-scale-out.js';
import { HostOfflineError } from '../../../worker/subagent-scale-out.js';
import { decideMapReduce, loadMapReducePolicy, reduceRows, runMapReduceMap, splitShards, type MapReduceProgress, type MapResult, type Shard } from '../../../worker/map-reduce.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setTimeout(r, 0)); };

interface Pending { readonly taskId: string; readonly where: string; readonly resolve: (r: ChildResult) => void; readonly reject: (e: unknown) => void }

export const MR_HOSTS: Readonly<Record<string, { target: OverflowTarget; cap: number }>> = {
  'worker-b': { target: 'child-harness', cap: 10 }, 'worker-a': { target: 'child-harness', cap: 9 }, 'pod-a': { target: 'pod', cap: 5 },
};

/** A fake world for the map: shards resolve when the scene says so; `alwaysFails` shards answer failed wherever they run. */
export function mapWorld(opts: { random?: () => number; alwaysFails?: readonly string[] } = {}) {
  const offline = new Set<string>();
  const used: Record<string, number> = {};
  const pending: Pending[] = [];
  const deferred = (taskId: string, where: string): Promise<ChildResult> => {
    const shard = taskId.slice(0, taskId.lastIndexOf('#'));
    if (opts.alwaysFails?.includes(shard)) return Promise.resolve({ ok: false, output: `${shard} broke on ${where}` });
    return new Promise((resolve, reject) => {
      used[where] = (used[where] ?? 0) + 1;
      const done = (): void => { used[where] = (used[where] ?? 1) - 1; };
      pending.push({ taskId, where, resolve: (r) => { done(); resolve(r); }, reject: (e) => { done(); reject(e); } });
    });
  };
  const ports = {
    localCeiling: 11,
    runLocal: (e: { taskId: string }) => deferred(e.taskId, 'local'),
    runRemote: (e: { taskId: string }, host: string) => deferred(e.taskId, host),
    hosts: (): OverflowHost[] => Object.entries(MR_HOSTS).map(([name, h]) =>
      ({ name, target: h.target, online: !offline.has(name), freeSlots: Math.max(0, h.cap - (used[name] ?? 0)) })),
    now: () => Date.UTC(2026, 11, 3, 17, 0, 0),
  };
  const take = (pred: (p: Pending) => boolean): Pending[] => {
    const out = pending.filter(pred);
    for (const p of out) pending.splice(pending.indexOf(p), 1);
    if (opts.random) for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(opts.random() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
    return out;
  };
  return {
    ports, pending, offline,
    finish: async (pred: (p: Pending) => boolean = () => true): Promise<number> => {
      const d = take(pred);
      for (const p of d) { p.resolve({ ok: true, output: `answer ${p.taskId.slice(0, p.taskId.lastIndexOf('#'))}` }); await Promise.resolve(); }
      await tick();
      return d.length;
    },
    fail: async (pred: (p: Pending) => boolean, why: (p: Pending) => unknown): Promise<void> => { for (const p of take(pred)) p.reject(why(p)); await tick(); },
    where: (): Record<string, number> => { const o: Record<string, number> = {}; for (const p of pending) o[p.where] = (o[p.where] ?? 0) + 1; return o; },
  };
}

export const shards30 = (): Shard[] => {
  const s = splitShards({ items: Array.from({ length: 30 }, (_, i) => `root-${i + 1}`) }, loadMapReducePolicy());
  if ('error' in s) throw new Error(s.error);
  return s.shards;
};

type Outcome = SimWorldScenarioOutcome;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x);
const same = (name: string, got: unknown, want: unknown): Outcome | null =>
  canon(got) === canon(want) ? null : { ok: false, reason: `${name} mismatch`, diff: `got ${canon(got)} · want ${canon(want)}` };
const first = (...c: (Outcome | null)[]): Outcome => c.find((x) => x !== null) ?? { ok: true };
const RUN = { kind: 'agent' as const, prompt: 'typecheck {shard}' };

async function drain(w: ReturnType<typeof mapWorld>, p: Promise<MapResult>): Promise<MapResult> {
  while (w.pending.length > 0) await w.finish();
  return p;
}

async function shards30Scene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = mapWorld({ random: ctx.random });
  const progress: MapReduceProgress[] = [];
  const p = runMapReduceMap({ shards: shards30(), run: RUN, ports: w.ports, onProgress: (x) => progress.push(x) });
  await tick();
  const placed = w.where();
  const m = await drain(w, p);
  const d = decideMapReduce(m, loadMapReducePolicy());
  const reduced = reduceRows(m.rows, 'concat', shards30()).output as string[];
  ctx.recorder.event('mr-30', { placed, ok: m.ok, decision: d.outcome });
  return first(same('placement', placed, { local: 11, 'worker-b': 10, 'worker-a': 9 }),
    same('fan-in', [m.ok, m.failed, m.retried, m.leasesLeft, m.peakConcurrent], [30, 0, 0, 0, 30]),
    same('reduce in shard order', [reduced.length, reduced[0], reduced[29]], [30, 'answer s1', 'answer s30']),
    same('decision', d.outcome, 'pass'),
    same('progress', [progress[0]?.total, progress[0]?.running, progress.at(-1)?.done, progress.length], [30, 30, 30, 31]));
}

async function hostDies(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = mapWorld({ random: ctx.random });
  const p = runMapReduceMap({ shards: shards30(), run: RUN, ports: w.ports });
  await tick();
  w.offline.add('worker-b');
  await w.fail((x) => x.where === 'worker-b', () => new HostOfflineError('worker-b'));
  const after = w.where();
  await w.finish((x) => x.where === 'local');
  const m = await drain(w, p);
  ctx.recorder.event('mr-host-dies', { after, byHost: m.byHost });
  return first(same('re-placed', after, { local: 11, 'worker-a': 9, 'pod-a': 5 }),
    same('end', [m.ok, m.failed, m.retried, m.leasesLeft, m.byHost], [30, 0, 0, 0, { local: 16, 'worker-a': 9, 'pod-a': 5 }]));
}

async function oneShardAlwaysFails(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = mapWorld({ random: ctx.random, alwaysFails: ['s7'] });
  const p = runMapReduceMap({ shards: shards30(), run: RUN, ports: w.ports });
  await tick();
  const m = await drain(w, p);
  const s7 = m.rows.find((r) => r.shard === 's7');
  const d = decideMapReduce(m, loadMapReducePolicy());
  ctx.recorder.event('mr-one-fails', { s7, decision: d });
  return first(same('s7 row', [s7?.ok, s7?.attempts], [false, 2]), same('fan-in', [m.ok, m.failed, m.retried, m.leasesLeft], [29, 1, 1, 0]),
    same('decision', [d.outcome, d.failedShards, d.reason], ['fallback', ['s7'], '29/30 shards ok — failed: s7']));
}

async function duplicateResult(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = mapWorld({ random: ctx.random });
  let control: { acceptResult(t: string, h: string, r: ChildResult): boolean } | null = null;
  const p = runMapReduceMap({ shards: shards30(), run: RUN, ports: w.ports, control: (c) => { control = c; } });
  await tick();
  // s12's result arrives out of band first (a transport that delivers twice) · its in-flight attempt finishes later
  const early = control!.acceptResult('s12#1', 'worker-b', { ok: true, output: 'answer s12 (early copy)' });
  const m = await drain(w, p);
  const late = control!.acceptResult('s12#1', 'worker-b', { ok: true, output: 'late copy' });
  const s12 = m.rows.find((r) => r.shard === 's12');
  ctx.recorder.event('mr-duplicate', { early, late, s12 });
  return first(same('first wins', [early, late, s12?.output], [true, false, 'answer s12 (early copy)']),
    same('end', [m.ok, m.failed, m.duplicatesDropped, m.leasesLeft], [30, 0, 1, 0]));
}

async function cancelMidRun(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = mapWorld({ random: ctx.random });
  const shards = splitShards({ items: Array.from({ length: 40 }, (_, i) => `root-${i + 1}`) }, loadMapReducePolicy());
  if ('error' in shards) return { ok: false, reason: 'split', diff: shards.error };
  const ac = new AbortController();
  const p = runMapReduceMap({ shards: shards.shards, run: RUN, ports: w.ports, signal: ac.signal });
  await tick();
  const queuedBefore = 40 - Object.values(w.where()).reduce((a, b) => a + b, 0);
  await w.finish((x) => ['s1#1', 's2#1', 's3#1'].includes(x.taskId));
  ac.abort('operator stop');
  const m = await p;
  const lateDone = await w.finish(); // the ports ignored the abort — their late answers are dropped
  const d = decideMapReduce(m, loadMapReducePolicy());
  ctx.recorder.event('mr-cancel', { queuedBefore, ok: m.ok, cancelled: m.cancelled });
  // UNIFIED-FLEET-POOL: no remote live cap — 11 local + every free host slot (10 · 9 · 5) = 35 run, 5 wait
  return first(same('before cancel', queuedBefore, 5),
    same('end', [m.cancelled, m.ok, m.failed, m.leasesLeft, m.rows.find((r) => !r.ok)?.output, lateDone], [true, 3, 37, 0, 'cancelled: operator stop', 35]),
    same('decision', d.outcome, 'cancelled'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'MAP-REDUCE-30-SHARDS', title: 'map-reduce@1: 30 shards over 11 local slots → 19 remote · reduce in shard order · pass', run: shards30Scene },
  { id: 'MAP-REDUCE-HOST-DIES', title: 'map-reduce@1: a worker host dies mid-shard → its shards re-dispatch · every shard answered once', run: hostDies },
  { id: 'MAP-REDUCE-SHARD-FAILS', title: 'map-reduce@1: one shard always fails → retried once elsewhere · decision fallback naming it', run: oneShardAlwaysFails },
  { id: 'MAP-REDUCE-DUPLICATE', title: 'map-reduce@1: a duplicate result → first wins · later copies dropped and counted', run: duplicateResult },
  { id: 'MAP-REDUCE-CANCEL', title: 'map-reduce@1: cancel mid-run → every shard answered once · 0 leases · decision cancelled', run: cancelMidRun },
];
