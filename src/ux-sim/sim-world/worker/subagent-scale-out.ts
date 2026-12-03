// SIM-WORLD worker · SUBAGENT-SCALE-OUT (대표 12-04 01:09 «위에 모두 시뮬레이션으로 강화해서 진행»). One session fans out over a fake
// world — in-process slots, two worker hosts (child harness) and a Pod pool — through the real scheduler
// (src/worker/subagent-scale-out.ts). Every child is a deferred the scene settles in a seed-shuffled order (ctx.random), so each
// seed is a different completion interleaving with the same literal end state. Seven scenes: fan-out 30 over 11 local slots ·
// a host goes offline · a child crashes · the parent turn ended · nested fan-out · remote budget cap · a duplicate result.
import {
  createSubagentScaleOut, HostOfflineError, loadSubagentScaleOutPolicy, parseSubagentScaleOutPolicy, type ChildResult,
  type OverflowHost, type OverflowTarget, type SubagentEnvelope, type SubagentNotification, type SubagentScaleOutPolicy,
} from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const flushSim = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setTimeout(r, 0)); };
export const simEnvelope = (i: number, extra: Partial<SubagentEnvelope> = {}): SubagentEnvelope =>
  ({ taskId: `t${String(i).padStart(2, '0')}`, description: `research ${i}`, prompt: `item ${i}`, subagentType: 'general-purpose', depth: 0, ...extra });

export interface SimPending { readonly taskId: string; readonly where: string; readonly resolve: (r: ChildResult) => void; readonly reject: (e: unknown) => void }

export const SIM_HOSTS: Readonly<Record<string, { target: OverflowTarget; cap: number }>> = {
  'worker-b': { target: 'child-harness', cap: 10 }, 'worker-a': { target: 'child-harness', cap: 9 }, 'pod-a': { target: 'pod', cap: 5 },
};

/** A fake world: hosts with a capacity · a live count per host · a virtual clock · every child a deferred. `shuffle` (a seeded
 *  random) settles a batch in a different order per seed. */
export function scaleOutWorld(opts: { hosts?: Readonly<Record<string, { target: OverflowTarget; cap: number }>>; ceiling?: number; policy?: SubagentScaleOutPolicy; random?: () => number } = {}) {
  const hostCaps = opts.hosts ?? SIM_HOSTS;
  const offline = new Set<string>();
  const used: Record<string, number> = {};
  const pending: SimPending[] = [];
  const notes: (SubagentNotification & { turnOpen: boolean })[] = [];
  let clock = Date.UTC(2026, 11, 3, 16, 10, 0);
  let turnOpen = true;
  const deferred = (taskId: string, where: string): Promise<ChildResult> => new Promise((resolve, reject) => {
    used[where] = (used[where] ?? 0) + 1;
    const done = (): void => { used[where] = (used[where] ?? 1) - 1; };
    pending.push({ taskId, where, resolve: (r) => { done(); resolve(r); }, reject: (e) => { done(); reject(e); } });
  });
  const so = createSubagentScaleOut({
    policy: opts.policy ?? loadSubagentScaleOutPolicy(),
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
  const take = (pred: (p: SimPending) => boolean): SimPending[] => {
    const out = pending.filter(pred);
    for (const p of out) pending.splice(pending.indexOf(p), 1);
    if (opts.random) for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(opts.random() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
    return out;
  };
  return {
    so, notes, pending, offline,
    advance: (min: number): void => { clock += min * 60_000; },
    closeTurn: (): void => { turnOpen = false; },
    finish: async (pred: (p: SimPending) => boolean = () => true): Promise<number> => {
      const done = take(pred);
      for (const p of done) { p.resolve({ ok: true, output: `answer ${p.taskId}` }); await Promise.resolve(); }
      await flushSim();
      return done.length;
    },
    crash: async (pred: (p: SimPending) => boolean, why: (p: SimPending) => unknown): Promise<void> => {
      for (const p of take(pred)) p.reject(why(p));
      await flushSim();
    },
    where: (): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const p of pending) out[p.where] = (out[p.where] ?? 0) + 1;
      return out;
    },
  };
}

type Outcome = SimWorldScenarioOutcome;
/** Key-order-free JSON (a byHost map fills in completion order, which the seed shuffles). */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x);
const same = (name: string, got: unknown, want: unknown): Outcome | null =>
  canon(got) === canon(want) ? null : { ok: false, reason: `${name} mismatch`, diff: `got ${canon(got)} · want ${canon(want)}` };
const first = (...checks: (Outcome | null)[]): Outcome => checks.find((c) => c !== null) ?? { ok: true };
const uniqueIds = (notes: readonly { taskId: string }[]): number => new Set(notes.map((n) => n.taskId)).size;

async function fanOut30(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = scaleOutWorld({ random: ctx.random });
  for (let i = 1; i <= 30; i++) w.so.launch(simEnvelope(i));
  const placed = w.where();
  w.advance(10);
  await w.finish();
  const s = w.so.snapshot();
  ctx.recorder.event('subagent-fanout-30', { placed, peak: s.peakConcurrent, delivered: s.delivered });
  return first(same('placement', placed, { local: 11, 'worker-b': 10, 'worker-a': 9 }), same('notifications', [w.notes.length, uniqueIds(w.notes)], [30, 30]),
    same('end state', [s.peakConcurrent, s.delivered, s.failed, s.leases.length, s.duplicatesDropped], [30, 30, 0, 0, 0]));
}

async function hostOffline(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = scaleOutWorld({ random: ctx.random });
  for (let i = 1; i <= 30; i++) w.so.launch(simEnvelope(i));
  w.offline.add('worker-b');
  await w.crash((p) => p.where === 'worker-b', () => new HostOfflineError('worker-b'));
  const after = w.where();
  const mid = w.so.snapshot();
  // locals first: each freed local slot takes one queued child (a re-dispatched child never goes back to its offline host)
  await w.finish((p) => p.where === 'local');
  while (w.pending.length > 0) await w.finish();
  const s = w.so.snapshot();
  ctx.recorder.event('subagent-host-offline', { after, redispatched: mid.redispatched, byHost: s.byHost });
  return first(same('re-placement', [after, mid.queued, mid.redispatched], [{ local: 11, 'worker-a': 9, 'pod-a': 5 }, 5, 10]),
    same('notifications', [w.notes.length, uniqueIds(w.notes)], [30, 30]),
    same('end state', [s.delivered, s.failed, s.leases.length, s.byHost], [30, 0, 0, { local: 16, 'worker-a': 9, 'pod-a': 5 }]));
}

async function childCrash(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = scaleOutWorld({ random: ctx.random });
  for (let i = 1; i <= 15; i++) w.so.launch(simEnvelope(i));
  await w.crash((p) => p.taskId === 't12', () => new Error('segfault'));
  const failure = w.notes.map((n) => `${n.taskId}:${n.ok}:${n.output}`);
  const leasesAfter = w.so.snapshot().leases.map((l) => l.taskId).sort();
  await w.finish();
  const s = w.so.snapshot();
  ctx.recorder.event('subagent-child-crash', { failure, leasesAfter });
  return first(same('one failure', failure, ['t12:false:child crashed on worker-b: segfault']), same('lease released', leasesAfter, ['t13', 't14', 't15']),
    same('end state', [w.notes.length, s.delivered, s.failed, s.leases.length], [15, 14, 1, 0]));
}

async function turnEnded(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = scaleOutWorld({ random: ctx.random });
  for (let i = 1; i <= 20; i++) w.so.launch(simEnvelope(i));
  w.closeTurn();
  await w.finish();
  ctx.recorder.event('subagent-turn-ended', { delivered: w.notes.length });
  return same('delivered after the turn ended', [w.notes.length, w.notes.every((n) => !n.turnOpen)], [20, true]) ?? { ok: true };
}

async function nested(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = scaleOutWorld({ random: ctx.random });
  const answer = w.so.launch(simEnvelope(1, { depth: 1 }));
  await flushSim();
  const s = w.so.snapshot();
  ctx.recorder.event('subagent-nested', { answer });
  return first(same('refusal', answer, { accepted: false, taskId: 't01', reason: 'nested fan-out refused — a subagent (depth 1) does not launch subagents (nesting.max_depth 1)' }),
    same('nothing ran', [w.notes.length, s.launched, s.refused, s.concurrent], [0, 0, 1, 0]));
}

async function budgetCap(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const capped = parseSubagentScaleOutPolicy({
    local: { subagent_rss_mb: 160, os_reserve_mb: 4096, cpu_per_subagent: 0.25, min_slots: 11, max_slots: 24 },
    overflow: { targets: ['child-harness', 'pod'], heavy: { budget_minutes_at_least: 30 }, max_redispatch: 2, max_remote_per_session: 5, max_remote_live: 20, per_host_slots: 6, remote_timeout_min: 30 },
    nesting: { max_depth: 1 }, kpi: { window_min: 60, ledger_max_lines: 5000, stale_min: 120 },
  });
  const w = scaleOutWorld({ policy: capped, random: ctx.random });
  for (let i = 1; i <= 30; i++) w.so.launch(simEnvelope(i));
  const placed = w.where();
  const queued = w.so.snapshot().queued;
  while (w.pending.length > 0) await w.finish();
  const s = w.so.snapshot();
  ctx.recorder.event('subagent-budget-cap', { placed, queued, remoteDispatched: s.remoteDispatched });
  return first(same('placement under the cap', [placed, queued], [{ local: 11, 'worker-b': 3, 'worker-a': 2 }, 14]),
    same('end state', [w.notes.length, s.delivered, s.remoteDispatched, s.byHost], [30, 30, 5, { local: 25, 'worker-b': 3, 'worker-a': 2 }]));
}

async function duplicate(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = scaleOutWorld({ ceiling: 0, random: ctx.random });
  w.so.launch(simEnvelope(1));
  const won = w.so.acceptResult('t01', 'worker-a', { ok: true, output: 'from the first host' });
  await w.finish();
  const late = w.so.acceptResult('t01', 'worker-b', { ok: true, output: 'late copy' });
  const s = w.so.snapshot();
  ctx.recorder.event('subagent-duplicate', { won, late, dropped: s.duplicatesDropped });
  return first(same('first wins', [won, late], [true, false]), same('delivered once', w.notes.map((n) => n.output), ['from the first host']),
    same('counted', [s.delivered, s.duplicatesDropped, s.leases.length], [1, 2, 0]));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SUBAGENT-FANOUT-30', title: '30 fan-out items over 11 local slots → 19 remote (worker-b 10 · worker-a 9) · one notification per task id', run: fanOut30 },
  { id: 'SUBAGENT-HOST-OFFLINE', title: 'a worker host goes offline → its children re-dispatch (pod · local queue) · every task delivered once', run: hostOffline },
  { id: 'SUBAGENT-CHILD-CRASH', title: 'a remote child crashes → one failure notification · its lease released', run: childCrash },
  { id: 'SUBAGENT-TURN-ENDED', title: 'the parent turn ended → results still delivered to the session sink', run: turnEnded },
  { id: 'SUBAGENT-NESTED', title: 'nested fan-out from inside a subagent is refused with one line', run: nested },
  { id: 'SUBAGENT-BUDGET-CAP', title: 'remote budget cap 5 → the rest wait locally · all delivered', run: budgetCap },
  { id: 'SUBAGENT-DUPLICATE', title: 'a duplicate result is dropped and counted · first result wins', run: duplicate },
];
