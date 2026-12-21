// SIM-WORLD worker · UNIFIED-FLEET-POOL (대표 12-04 05:44 «서브에이전트가 자식 하니스와 이종 간에 합쳐서 함대를 구성해도 되잖아요» · 05:45
// «워커 간에 결합에 문제가 있으면 안 될 것 같은데요» · «언제든지 서로 합칠 수 있는 구조로» · 05:46 LOOSE-FEDERATION-PREEMPTIBLE).
// One fake world — bodies as world facts (in-process on the parent host · child harnesses on three workers · a Pod pool · a hand
// tab) — driven through the real scheduler (src/worker/fleet-pool.ts). Every attempt is a deferred the scene settles (seed-shuffled
// order through ctx.random). Expectations are independent literals (규칙 11) — behaviour, not a numeric ceiling.
import {
  BodyLostError, createFleetPool, loadFleetPoolPolicy, type AccountGate, type AttemptContext, type BodyFact, type BodyKind,
  type FleetPool, type PoolEnvelope, type PoolEvent, type PoolNotification, type TaskResult,
} from '../../../worker/fleet-pool.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Outcome = SimWorldScenarioOutcome;
export const flushPool = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setTimeout(r, 0)); };

export interface PoolPending {
  readonly env: PoolEnvelope;
  readonly body: BodyFact;
  readonly ctx: AttemptContext;
  readonly resolve: (r: TaskResult) => void;
  readonly reject: (e: unknown) => void;
  step: number;
}

/** The parent host: 8000 MiB total · 1760 MiB free → (min(8000 − 4096, 1760)) ÷ 160 = 11 in-process RAM slots. */
export const LOCAL: BodyFact = { id: 'local/in-process', kind: 'in-process', host: 'local', universe: 'prod', online: true, ramTotalMb: 8000, ramFreeMb: 1760 };
/** Three workers by RAM: 9000 ÷ 900 = 10 · 7200 ÷ 900 = 8 · 4500 ÷ 900 = 5 child-harness slots. */
export const WORKERS: readonly BodyFact[] = [
  { id: 'wk-a/child-harness', kind: 'child-harness', host: 'wk-a', universe: 'prod', online: true, ramTotalMb: 32000, ramFreeMb: 9000 },
  { id: 'wk-b/child-harness', kind: 'child-harness', host: 'wk-b', universe: 'prod', online: true, ramTotalMb: 32000, ramFreeMb: 7200 },
  { id: 'wk-c/child-harness', kind: 'child-harness', host: 'wk-c', universe: 'prod', online: true, ramTotalMb: 16000, ramFreeMb: 4500 },
];

export function poolWorld(opts: { bodies?: readonly BodyFact[]; random?: () => number; gates?: Record<string, AccountGate>; captain?: string } = {}) {
  const policy = loadFleetPoolPolicy();
  const facts: BodyFact[] = [...(opts.bodies ?? [LOCAL, ...WORKERS])];
  const gates: Record<string, AccountGate> = { ...(opts.gates ?? {}) };
  const pending: PoolPending[] = [];
  const events: PoolEvent[] = [];
  const store = new Map<string, string>();
  const notes: (PoolNotification & { turnOpen: boolean })[] = [];
  const podUsed: Record<string, number> = {};
  let clock = Date.UTC(2026, 11, 3, 20, 50, 0);
  let turnOpen = true;
  const ports = {
    bodies: (): BodyFact[] => facts.map((b) => (b.freeSlots !== undefined ? { ...b, freeSlots: Math.max(0, (podCap[b.id] ?? 0) - (podUsed[b.id] ?? 0)) } : b)),
    account: (payer: string): AccountGate => gates[payer] ?? { concurrency: policy.accountConcurrency[payer] ?? null, factor: 1 },
    run: (env: PoolEnvelope, body: BodyFact, ctx: AttemptContext): Promise<TaskResult> => new Promise<TaskResult>((resolve, reject) => {
      if (body.freeSlots !== undefined) podUsed[body.id] = (podUsed[body.id] ?? 0) + 1;
      const release = (): void => { if (body.freeSlots !== undefined) podUsed[body.id] = (podUsed[body.id] ?? 1) - 1; };
      pending.push({ env, body, ctx, step: env.resume?.index ?? 0, resolve: (r) => { release(); resolve(r); }, reject: (e) => { release(); reject(e); } });
    }),
    store: (key: string, content: string): string => { store.set(key, content); return `store://${key}`; },
    now: (): number => clock,
    event: (event: PoolEvent) => { events.push(event); },
  };
  const podCap: Record<string, number> = {};
  for (const b of facts) if (b.freeSlots !== undefined) podCap[b.id] = b.freeSlots;
  const mkPool = (captain: string): FleetPool => createFleetPool({ captain, policy, ports, deliver: (n) => { notes.push({ ...n, turnOpen }); } });
  const pool = mkPool(opts.captain ?? 'session-1');
  const take = (pred: (p: PoolPending) => boolean): PoolPending[] => {
    const out = pending.filter(pred);
    for (const p of out) pending.splice(pending.indexOf(p), 1);
    if (opts.random) for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(opts.random() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
    return out;
  };
  return {
    pool, notes, pending, store, facts, gates, policy, ports, mkPool, events,
    advance: (sec: number): void => { clock += sec * 1000; },
    closeTurn: (): void => { turnOpen = false; },
    join: (b: BodyFact): void => { facts.push(b); if (b.freeSlots !== undefined) podCap[b.id] = b.freeSlots; },
    setFact: (id: string, patch: Partial<BodyFact>): void => { const i = facts.findIndex((b) => b.id === id); if (i >= 0) facts[i] = { ...facts[i]!, ...patch }; },
    remove: (id: string): void => { const i = facts.findIndex((b) => b.id === id); if (i >= 0) facts.splice(i, 1); },
    finish: async (pred: (p: PoolPending) => boolean = () => true, output = (p: PoolPending) => `answer ${p.env.taskId}`): Promise<number> => {
      const done = take(pred);
      for (const p of done) { p.resolve({ ok: true, output: output(p) }); await Promise.resolve(); }
      await flushPool();
      return done.length;
    },
    fail: async (pred: (p: PoolPending) => boolean, why: (p: PoolPending) => unknown): Promise<void> => {
      for (const p of take(pred)) p.reject(why(p));
      await flushPool();
    },
    /** Drop attempts without an answer (a killed process: no result, no heartbeat). */
    vanish: (pred: (p: PoolPending) => boolean): number => take(pred).length,
    where: (): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const p of pending) out[p.body.id] = (out[p.body.id] ?? 0) + 1;
      return out;
    },
    /** Drain: finish everything, ticking, until the pool is idle (bounded). */
    drain: async (w?: { tick: boolean }): Promise<void> => {
      for (let i = 0; i < 200 && (pending.length > 0 || pool.snapshot().queued > 0); i++) {
        await (async () => { const done = take(() => true); for (const p of done) p.resolve({ ok: true, output: `answer ${p.env.taskId}` }); await flushPool(); })();
        if (w?.tick !== false) { clock += 1000; pool.tick(); await flushPool(); }
      }
    },
  };
}

export const env = (i: number, extra: Partial<PoolEnvelope> = {}): PoolEnvelope =>
  ({ taskId: `t${String(i).padStart(2, '0')}`, description: `task ${i}`, prompt: `item ${i}`, payer: 'openrouter', universe: 'prod', ...extra });

const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x);
const same = (name: string, got: unknown, want: unknown): Outcome | null =>
  canon(got) === canon(want) ? null : { ok: false, reason: `${name} mismatch`, diff: `got ${canon(got)} · want ${canon(want)}` };
const first = (...checks: (Outcome | null)[]): Outcome => checks.find((c) => c !== null) ?? { ok: true };
/** Exactly one notification per task id · zero leases — the cross-body contract every scene ends on. */
const contractEnd = (w: ReturnType<typeof poolWorld>, tasks: number): Outcome | null => {
  const s = w.pool.snapshot();
  const per = new Map<string, number>();
  for (const n of w.notes) per.set(n.taskId, (per.get(n.taskId) ?? 0) + 1);
  return same('one notification per task · no leases', [per.size, [...per.values()].every((c) => c === 1), s.leases.length, s.live, s.queued], [tasks, true, 0, 0, 0]);
};

// 1 · 60 tasks · 11 local RAM slots + 3 workers → no count cap, spread by RAM
async function sixty(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random });
  for (let i = 1; i <= 60; i++) w.pool.launch(env(i, { payer: ['openai-codex', 'claude', 'openrouter'][i % 3]! }));
  const placed = w.where();
  const s0 = w.pool.snapshot();
  await w.drain();
  const s = w.pool.snapshot();
  ctx.recorder.event('fleet-pool-60', { placed, peak: s.peakLive });
  return first(
    same('first wave by RAM', [placed, s0.live, s0.queued], [{ 'local/in-process': 11, 'wk-a/child-harness': 10, 'wk-b/child-harness': 8, 'wk-c/child-harness': 5 }, 34, 26]),
    same('end', [s.delivered, s.failed, s.peakLive], [60, 0, 34]),
    contractEnd(w, 60),
  );
}

// 2 · account pacing: codex at cap waits · claude continues · codex resumes when its pace recovers
async function pacing(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random, gates: { 'openai-codex': { concurrency: 24, factor: 0 }, claude: { concurrency: 16, factor: 0.5 } } });
  for (let i = 1; i <= 10; i++) w.pool.launch(env(i, { payer: 'openai-codex' }));
  for (let i = 11; i <= 30; i++) w.pool.launch(env(i, { payer: 'claude' }));
  const s0 = w.pool.snapshot();
  const running = [...new Set(w.pending.map((p) => p.env.payer))];
  w.gates['openai-codex'] = { concurrency: 24, factor: 1 };
  await w.drain();
  return first(
    same('codex paced, claude at 16 × 0.5', [s0.live, s0.queued, running], [8, 22, ['claude']]),
    same('end', [w.pool.snapshot().delivered], [30]),
    contractEnd(w, 30),
  );
}

// 3 · parent context stays under budget: 60 × 5000-char outputs → aggregate ref lines only
async function context(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random });
  for (let i = 1; i <= 60; i++) w.pool.launch(env(i));
  for (let i = 0; i < 100 && (w.pending.length > 0 || w.pool.snapshot().queued > 0); i++) {
    await w.finish(() => true, (p) => `${p.env.taskId} findings: ${'x'.repeat(5000)}`);
    w.pool.tick();
    await flushPool();
  }
  const s = w.pool.snapshot();
  const tokens = s.parentTokens['session-1'] ?? 0;
  const raw = w.notes.some((n) => n.summary.length > 160 || n.summary.includes('x'.repeat(200)));
  return first(
    same('under budget · no raw transcript · every output stored', [tokens <= 24000, raw, w.notes.every((n) => n.ref === `store://${n.taskId}/result`), w.store.get('t07/result')?.length], [true, false, true, 5014]),
    contractEnd(w, 60),
  );
}

// 4 · body by shape: light → in-process · artifact → child harness · heavy → Pod · interactive → hand tab
async function shapes(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random, bodies: [LOCAL, ...WORKERS, { id: 'pods/pod', kind: 'pod', host: 'pods', universe: 'prod', online: true, freeSlots: 4 }, { id: 'desk/hand-tab', kind: 'hand-tab', host: 'desk', universe: 'prod', online: true, ramTotalMb: 16000, ramFreeMb: 8000 }] });
  w.pool.launch(env(1));
  w.pool.launch(env(2, { argv: ['bun', 'x', 'tsc', '-p', 'a'] }));
  w.pool.launch(env(3, { budgetMinutes: 90 }));
  w.pool.launch(env(4, { interactive: true }));
  const bodies = Object.fromEntries(w.pending.map((p) => [p.env.taskId, p.body.kind]));
  await w.drain();
  return first(same('bodies', bodies, { t01: 'in-process', t02: 'child-harness', t03: 'pod', t04: 'hand-tab' }), contractEnd(w, 4));
}

// 5 · host dies → re-dispatch (the dead host is not retried) · every task once
async function hostDies(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random });
  for (let i = 1; i <= 30; i++) w.pool.launch(env(i));
  w.setFact('wk-b/child-harness', { online: false });
  await w.fail((p) => p.body.host === 'wk-b', () => new BodyLostError('wk-b'));
  const s1 = w.pool.snapshot();
  const onGcp4 = w.pending.filter((p) => p.body.host === 'wk-b').length;
  await w.drain();
  const s = w.pool.snapshot();
  return first(
    same('re-dispatched off wk-b', [s1.redispatched, onGcp4, s.redispatched], [7, 0, 7]),
    same('end', [s.delivered, s.failed, Object.values(s.ranOn).some((r) => r.host === 'wk-b')], [30, 0, false]),
    contractEnd(w, 30),
  );
}

// 6 · duplicate result dedupe
async function duplicate(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random });
  w.pool.launch(env(1));
  const won = w.pool.acceptResult('t01', 'wk-a', { ok: true, output: 'first copy' });
  await w.finish();
  const late = w.pool.acceptResult('t01', 'wk-b', { ok: true, output: 'late copy' });
  const s = w.pool.snapshot();
  return first(same('first wins', [won, late, w.notes.map((n) => n.summary)], [true, false, ['first copy']]), same('counted', [s.duplicatesDropped], [2]), contractEnd(w, 1));
}

// 7 · a body joins mid-run (a world row appears) and takes work on the next tick
async function joinMidRun(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random, bodies: [LOCAL, WORKERS[0]!] });
  for (let i = 1; i <= 30; i++) w.pool.launch(env(i));
  const before = w.pool.snapshot();
  w.join({ id: 'wk-c/child-harness', kind: 'child-harness', host: 'wk-c', universe: 'prod', online: true, ramTotalMb: 16000, ramFreeMb: 4500 });
  w.pool.tick();
  const onAws2 = w.pending.filter((p) => p.body.host === 'wk-c').length;
  await w.drain();
  const s = w.pool.snapshot();
  return first(
    same('join takes work', [before.live, before.queued, onAws2], [21, 9, 5]),
    same('wk-c delivered', [Object.values(s.ranOn).filter((r) => r.host === 'wk-c').length >= 5, s.delivered], [true, 30]),
    contractEnd(w, 30),
  );
}

// 8 · a body leaves mid-run (its row disappears) → its attempts re-dispatch on the next tick
async function leaveMidRun(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random });
  for (let i = 1; i <= 20; i++) w.pool.launch(env(i));
  w.remove('wk-a/child-harness');
  w.vanish((p) => p.body.host === 'wk-a');
  w.pool.tick();
  await flushPool();
  const s1 = w.pool.snapshot();
  await w.drain();
  return first(same('left → re-dispatched', [s1.redispatched, s1.leases.some((l) => l.host === 'wk-a')], [6, false]), same('end', [w.pool.snapshot().delivered], [20]), contractEnd(w, 20));
}

// 9 · two pools merge → one scheduler, no duplicate task · the merged pool splits → each keeps its tasks
async function mergeSplit(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random });
  const notesB: PoolNotification[] = [];
  const b = createFleetPool({ captain: 'session-2', policy: w.policy, ports: w.ports, deliver: (n) => { notesB.push(n); } });
  for (let i = 1; i <= 10; i++) w.pool.launch(env(i));
  for (let i = 8; i <= 20; i++) b.launch(env(i));            // t08..t10 asked by both sessions
  const liveBefore = w.pending.length;
  w.pool.merge(b);
  const merged = w.pool.snapshot();
  const backB = w.pool.split('session-2', (n) => { notesB.push(n); });
  const split = [w.pool.snapshot().origins, backB.snapshot().origins];
  await w.drain();
  for (let i = 0; i < 20 && (w.pending.length > 0 || backB.snapshot().queued > 0); i++) { await w.finish(); backB.tick(); await flushPool(); }
  const perA = w.notes.map((n) => n.taskId).sort();
  const perB = notesB.map((n) => n.taskId).sort();
  return first(
    same('merge: one scheduler, 20 tasks, 3 duplicate attempts stopped', [liveBefore, merged.launched, merged.origins], [23, 20, ['session-1', 'session-2']]),
    same('split keeps origins', split, [['session-1', 'session-2'], ['session-2']]),
    same('each session got its tasks once', [perA.length, new Set(perA).size, perB.length, new Set(perB).size, perB[0], perB[12]], [10, 10, 13, 13, 't08', 't20']),
    same('no leases', [w.pool.snapshot().leases.length, backB.snapshot().leases.length], [0, 0]),
  );
}

// 10 · spot «going away»: running attempts checkpoint and hand back → resume from the checkpoint elsewhere
async function goingAway(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random, bodies: [WORKERS[0]!, WORKERS[1]!] });
  for (let i = 1; i <= 3; i++) w.pool.launch(env(i, { artifact: true }));
  for (const p of w.pending) { p.ctx.checkpoint('implement', { done: 1 }); p.ctx.checkpoint('test', { done: 2 }); }
  const onAws1 = w.pending.filter((p) => p.body.host === 'wk-a');
  w.setFact('wk-a/child-harness', { goingAway: true });
  w.pool.tick();
  const aborted = onAws1.every((p) => p.ctx.signal.aborted);
  // the body answers its abort by handing back (rejecting) — the pool re-dispatches from the checkpoint
  await w.fail((p) => p.body.host === 'wk-a', () => new Error('preempted — checkpoint saved'));
  const resumed = w.pending.filter((p) => p.env.resume).map((p) => [p.body.host, p.env.resume!.step, p.env.resume!.index]);
  await w.drain();
  const s = w.pool.snapshot();
  return first(
    same('wk-a got no new work · its attempts aborted', [onAws1.length, aborted], [3, true]),
    same('resumed on wk-b from «test» (index 2)', resumed, [['wk-b', 'test', 2], ['wk-b', 'test', 2], ['wk-b', 'test', 2]]),
    same('preempted counted', [s.preempted, s.resumedFromCheckpoint, w.notes.every((n) => n.resumedFrom === 'test')], [3, 3, true]),
    contractEnd(w, 3),
  );
}

// 11 · heartbeat lease expiry: a silent attempt (killed process) is reclaimed after ttl and re-dispatched
async function leaseExpiry(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random, bodies: [WORKERS[0]!, WORKERS[1]!] });
  for (let i = 1; i <= 3; i++) w.pool.launch(env(i, { artifact: true }));
  const gone = w.vanish((p) => p.env.taskId === 't02');
  for (const p of w.pending) p.ctx.heartbeat();
  w.advance(60); for (const p of w.pending) p.ctx.heartbeat(); w.pool.tick();
  const at60 = w.pool.snapshot().reclaimed;
  w.advance(40); w.pool.tick();
  await flushPool();
  const s1 = w.pool.snapshot();
  await w.drain();
  return first(same('reclaimed after ttl 90 s, not before', [gone, at60, s1.reclaimed, s1.redispatched], [1, 0, 1, 1]), contractEnd(w, 3));
}

// 12 · chaos: 40 tasks × 4 graph nodes, 30 % of bodies killed mid-node → all complete · loss bounded to one node step
async function chaos(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const hosts = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9', 'h10'];
  const bodies: BodyFact[] = [LOCAL, ...hosts.map((h) => ({ id: `${h}/child-harness`, kind: 'child-harness' as BodyKind, host: h, universe: 'prod', online: true, ramTotalMb: 16000, ramFreeMb: 3600 }))];
  const w = poolWorld({ random: ctx.random, bodies });
  for (let i = 1; i <= 40; i++) w.pool.launch(env(i, { artifact: true }));
  const rnd = ctx.random ?? Math.random;
  const victims = new Set<string>();
  while (victims.size < 3) victims.add(hosts[Math.floor(rnd() * hosts.length)]!);   // 3 of 10 hosts = 30 %
  let begun = 0; let losses = 0;
  const lossesByTask = new Map<string, number>();
  for (let round = 0; round < 40 && (w.pending.length > 0 || w.pool.snapshot().queued > 0); round++) {
    begun += w.pending.length;                       // every live attempt begins its next node
    if (round === 1 || round === 2) {                         // the kill lands mid-node (before the node's checkpoint)
      const kill = [...victims].filter((_, i) => i % 2 === round - 1 || (round === 2 && i === 2));
      for (const h of kill) {
        w.setFact(`${h}/child-harness`, { online: false });
        for (const p of w.pending.filter((x) => x.body.host === h)) { losses++; lossesByTask.set(p.env.taskId, (lossesByTask.get(p.env.taskId) ?? 0) + 1); }
        w.vanish((p) => p.body.host === h);
      }
    }
    for (const p of [...w.pending]) {                         // survivors finish the node: checkpoint at the node boundary
      p.step++;
      p.ctx.checkpoint(`node-${p.step}`, { step: p.step });
      if (p.step >= 4) { w.pending.splice(w.pending.indexOf(p), 1); p.resolve({ ok: true, output: `done ${p.env.taskId}` }); }
    }
    await flushPool();
    w.advance(5);
    w.pool.tick();
    await flushPool();
  }
  const s = w.pool.snapshot();
  const reRun = begun - 40 * 4;
  return first(
    same('all complete', [s.delivered, s.failed], [40, 0]),
    same('work lost = one node step per loss', [reRun, losses, reRun <= losses], [losses, losses, true]),
    same('no dead host delivered', Object.values(s.ranOn).filter((r) => victims.has(r.host)).length, 0),
    contractEnd(w, 40),
  );
}

// 14 · size → body: a big cell that needs a persistent workspace → hand tab · heavy compute → Pod · too big → decompose first ·
//      a mixed plan: one big piece on a hand tab while its small satellites run on child harnesses / in-process
const SIZE_BODIES: readonly BodyFact[] = [
  { id: 'local/in-process', kind: 'in-process', host: 'local', universe: 'prod', online: true, ramTotalMb: 8000, ramFreeMb: 1760 },
  { id: 'wk-a/child-harness', kind: 'child-harness', host: 'wk-a', universe: 'prod', online: true, ramTotalMb: 32000, ramFreeMb: 9000 },
  { id: 'pods/pod', kind: 'pod', host: 'pods', universe: 'prod', online: true, freeSlots: 4 },
  { id: 'desk/hand-tab', kind: 'hand-tab', host: 'desk', universe: 'prod', online: true, ramTotalMb: 16000, ramFreeMb: 8000 },
];
async function sizeBodies(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random, bodies: SIZE_BODIES });
  const big = w.pool.launch(env(1, { size: { sizeClass: 'big', sizeReasons: ['radius_files 52 ≥ 40'], needsWorkspace: true, expectedMinutes: 240 } }));
  const heavy = w.pool.launch(env(2, { size: { sizeClass: 'small', expectedRamMb: 16000 } }));
  const tooBig = w.pool.launch(env(3, { size: { sizeClass: 'big', sizeReasons: ['radius_files 52 ≥ 40', 'done_when_clauses 5 ≥ 3'] } }));
  const human = w.pool.launch(env(4, { size: { humanInLoop: true } }));
  const indivisible = w.pool.launch(env(5, { size: { sizeClass: 'big', sizeReasons: ['radius_files 52 ≥ 40'], indivisible: true } }));
  const bodies = Object.fromEntries(w.pending.map((p) => [p.env.taskId, p.body.kind]));
  await w.drain();
  return first(
    same('bodies by size', bodies, { t01: 'hand-tab', t02: 'pod', t04: 'hand-tab', t05: 'hand-tab' }),
    same('too big → decompose first, not run', [tooBig, big.accepted, heavy.accepted, human.accepted, indivisible.accepted], [{ accepted: false, taskId: 't03', reason: 'decompose first — big (radius_files 52 ≥ 40 · done_when_clauses 5 ≥ 3)' }, true, true, true, true]),
    contractEnd(w, 4),
  );
}
async function mixedPlan(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = poolWorld({ random: ctx.random, bodies: SIZE_BODIES });
  w.pool.launch(env(1, { size: { sizeClass: 'big', needsWorkspace: true, expectedMinutes: 300 } }));      // the big refactor
  for (let i = 2; i <= 6; i++) w.pool.launch(env(i, { artifact: true, size: { sizeClass: 'small', expectedMinutes: 10 } }));   // its satellites
  for (let i = 7; i <= 9; i++) w.pool.launch(env(i, { size: { sizeClass: 'small', expectedMinutes: 2 } }));                   // quick questions
  const kinds: Record<string, string[]> = {};
  for (const p of w.pending) (kinds[p.body.kind] ??= []).push(p.env.taskId);
  for (const k of Object.keys(kinds)) kinds[k]!.sort();
  await w.drain();
  return first(
    same('one plan, three bodies', kinds, { 'hand-tab': ['t01'], 'child-harness': ['t02', 't03', 't04', 't05', 't06'], 'in-process': ['t07', 't08', 't09'] }),
    contractEnd(w, 9),
  );
}

// 13 · the cross-body contract matrix: body × failure → the SAME literal outcome for every body
const MATRIX_BODIES: readonly BodyFact[] = [
  { id: 'wk-cli/claude', kind: 'hetero-cli', cli: 'claude', payer: 'claude', host: 'wk-cli', universe: 'prod', online: true, ramFreeMb: 1800, cpus: 2 },
  { id: 'local/in-process', kind: 'in-process', host: 'local', universe: 'prod', online: true, ramTotalMb: 8000, ramFreeMb: 1760 },
  { id: 'wk-a/child-harness', kind: 'child-harness', host: 'wk-a', universe: 'prod', online: true, ramTotalMb: 32000, ramFreeMb: 9000 },
  { id: 'pods/pod', kind: 'pod', host: 'pods', universe: 'prod', online: true, freeSlots: 4 },
  { id: 'desk/hand-tab', kind: 'hand-tab', host: 'desk', universe: 'prod', online: true, ramTotalMb: 16000, ramFreeMb: 8000 },
];
export const MATRIX_FAILURES = ['crash', 'host-offline', 'timeout', 'duplicate-result', 'parent-turn-ended', 'cancel-mid-run', 'account-throttled', 'test-universe-on-prod'] as const;
type Failure = typeof MATRIX_FAILURES[number];
/** Literal expectations — one row per failure, the same for every body: [ok, summary, notifications, leases left]. */
export const MATRIX_EXPECT: Readonly<Record<Failure, readonly [boolean, string, number, number]>> = {
  crash: [false, 'task crashed on {body}: segfault', 1, 0],
  'host-offline': [true, 'answer t01', 1, 0],
  timeout: [false, 'timeout after {timeout} min on {host}', 1, 0],
  'duplicate-result': [true, 'first copy', 1, 0],
  'parent-turn-ended': [true, 'answer t01', 1, 0],
  'cancel-mid-run': [false, 'cancelled: user stop', 1, 0],
  'account-throttled': [true, 'answer t01', 1, 0],
  'test-universe-on-prod': [false, 'unserved for 20 min — no {order} body serves universe test', 1, 0],
};

// `gate` is a pregate placement body (POOL-GATE-BODY) — no task shape routes to it, so the task-body matrix leaves it out.
export type MatrixBodyKind = Exclude<BodyKind, 'gate'>;
export async function matrixCase(kind: MatrixBodyKind, failure: Failure, random?: () => number): Promise<{ got: unknown[]; want: unknown[]; ranOnKind: string | null }> {
  const main = MATRIX_BODIES.find((b) => b.kind === kind)!;
  const twin: BodyFact = { ...main, id: `${main.id}-twin`, host: `${main.host}-twin` };
  const w = poolWorld({ random, bodies: [main, twin] });
  const shape = { 'in-process': 'light', 'child-harness': 'artifact', pod: 'heavy', 'hand-tab': 'interactive', 'hetero-cli': 'light' } as const;
  const payer = main.payer ?? 'openrouter';
  const e = env(1, { shape: shape[kind], payer, ...(failure === 'test-universe-on-prod' ? { universe: 'test' } : {}) });
  if (failure === 'account-throttled') w.gates[payer] = { concurrency: 1, factor: 0 };
  w.pool.launch(e);
  const throttledLive = w.pending.length;
  switch (failure) {
    case 'crash': await w.fail(() => true, () => new Error('segfault')); break;
    case 'host-offline':
      w.setFact(main.id, { online: false });
      await w.fail((p) => p.body.id === main.id, () => new BodyLostError(main.host));
      await w.finish(); break;
    case 'timeout': {
      // Keep the lease live until the task deadline. A late heartbeat triggers redispatch.
      let remaining = w.policy.timeoutMin[shape[kind]] * 60 + 1;
      while (remaining > 0) {
        const step = Math.min(remaining, w.policy.leaseTtlS / 2);
        w.advance(step);
        remaining -= step;
        for (const p of w.pending) p.ctx.heartbeat();
      }
      w.pool.tick();
      w.vanish(() => true);
      break;
    }
    case 'duplicate-result':
      w.pool.acceptResult('t01', main.host, { ok: true, output: 'first copy' });
      await w.finish(); w.pool.acceptResult('t01', main.host, { ok: true, output: 'second copy' }); break;
    case 'parent-turn-ended': w.closeTurn(); await w.finish(); break;
    case 'cancel-mid-run': w.pool.cancel('user stop'); await w.fail(() => true, () => new Error('aborted')); break;
    case 'account-throttled': w.gates[payer] = { concurrency: 1, factor: 1 }; w.pool.tick(); await w.finish(); break;
    case 'test-universe-on-prod': w.advance(w.policy.unservedWaitMin * 60 + 1); w.pool.tick(); break;
  }
  await flushPool();
  const s = w.pool.snapshot();
  const [ok, summary, notes, leases] = MATRIX_EXPECT[failure];
  const order = w.policy.shapes[shape[kind]].join('/');
  const wantSummary = summary.replace('{body}', main.id).replace('{host}', main.host).replace('{timeout}', String(w.policy.timeoutMin[shape[kind]])).replace('{order}', order);
  const n = w.notes[0];
  const extra = failure === 'account-throttled' ? [throttledLive] : failure === 'parent-turn-ended' ? [n?.turnOpen] : failure === 'host-offline' ? [n?.ranOn] : [];
  const wantExtra = failure === 'account-throttled' ? [0] : failure === 'parent-turn-ended' ? [false] : failure === 'host-offline' ? [twin.host] : [];
  return {
    got: [n?.ok, n?.summary, w.notes.length, s.leases.length, Object.keys(n ?? {}).filter((k) => k !== 'turnOpen').sort().join(','), ...extra],
    want: [ok, wantSummary, notes, leases, 'at,attempts,body,ok,origin,ranOn,ref,resumedFrom,summary,taskId', ...wantExtra],
    ranOnKind: n?.body ?? null,
  };
}

async function matrix(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const failures: string[] = [];
  let cases = 0;
  for (const kind of ['in-process', 'child-harness', 'pod', 'hand-tab', 'hetero-cli'] as const) for (const failure of MATRIX_FAILURES) {
    cases++;
    const r = await matrixCase(kind, failure, ctx.random);
    if (canon(r.got) !== canon(r.want)) failures.push(`body=${kind} failure=${failure} got ${canon(r.got)} want ${canon(r.want)}`);
    ctx.recorder.event('fleet-pool.matrix', { kind, failure, ok: canon(r.got) === canon(r.want) });
  }
  return first(same('cases', cases, 40), failures.length === 0 ? null : { ok: false, reason: `${failures.length} contract cases differ`, diff: failures[0]! });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'FLEET-POOL-60-MIXED', title: '60 tasks · 11 local RAM slots + 3 workers → 34 at once (no count cap) · spread by RAM · one note each', run: sixty },
  { id: 'FLEET-POOL-ACCOUNT-PACING', title: 'codex at cap waits · claude runs at 16 × 0.5 · codex resumes when its pace recovers', run: pacing },
  { id: 'FLEET-POOL-PARENT-CONTEXT', title: '60 × 5000-char outputs → aggregate ref lines only · parent stays under 24000 tokens', run: context },
  { id: 'FLEET-POOL-BODY-BY-SHAPE', title: 'light → in-process · artifact → child harness · heavy → Pod · interactive → hand tab', run: shapes },
  { id: 'FLEET-POOL-HOST-DIES', title: 'a worker host dies → its attempts re-dispatch elsewhere · never back to it', run: hostDies },
  { id: 'FLEET-POOL-DUPLICATE', title: 'a duplicate result is dropped and counted · first wins', run: duplicate },
  { id: 'FLEET-POOL-JOIN-MID-RUN', title: 'wk-c joins mid-run as a world row → takes work on the next tick', run: joinMidRun },
  { id: 'FLEET-POOL-LEAVE-MID-RUN', title: 'a body leaves mid-run → its attempts re-dispatch on the next tick', run: leaveMidRun },
  { id: 'FLEET-POOL-MERGE-SPLIT', title: 'two pools merge → one scheduler, no duplicate task · split → each keeps its tasks', run: mergeSplit },
  { id: 'FLEET-POOL-GOING-AWAY', title: 'spot «going away» → no new work · checkpoint · resume elsewhere from the checkpoint', run: goingAway },
  { id: 'FLEET-POOL-LEASE-EXPIRY', title: 'a silent attempt is reclaimed after the 90 s heartbeat lease and re-dispatched', run: leaseExpiry },
  { id: 'FLEET-POOL-CHAOS-30', title: '40 tasks × 4 nodes · 30 % of hosts killed mid-node → all complete · loss ≤ one node step', run: chaos },
  { id: 'FLEET-POOL-SIZE-BODIES', title: 'big + workspace → hand tab · heavy RAM → Pod · human in the loop → hand tab · too big → «decompose first»', run: sizeBodies },
  { id: 'FLEET-POOL-SIZE-MIXED-PLAN', title: 'one big piece on a hand tab while its satellites run on child harnesses and quick ones in-process', run: mixedPlan },
  { id: 'FLEET-POOL-CONTRACT-MATRIX', title: '5 bodies × 8 failures → the same literal outcome per body (one envelope · lease · note · cancel · result shape)', run: matrix },
];
