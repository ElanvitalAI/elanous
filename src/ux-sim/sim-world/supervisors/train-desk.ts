// SIM-WORLD supervisors · TRAIN-DESK (TRAIN-MANAGER v4 · LOOP-AGENT-V4-FANOUT 2c · 내부 문서 `GATE-INTAKE` §10 · CEO 12-02
// «착지 틱 30~46분 → 메인 틱은 결정·배분만 · 착지 처리량 저하 없게»). The product's land tick (src/land-graph/land-graph.ts tickLand)
// with the product's desk port (src/land-graph/land-desk.ts over the real kit/gate-desk file ledger · job-kinds.yaml land-run) over a
// minute-tick world. Only the outside is fake: the clock, the open PRs, the receipts, and the land runners (a fleet of pids that
// merge · fail · die · hang · lose their host — what `eln job run` → `eln land graph land-one` would do).
//   TRAIN-DESK-E1  tick crash while lands run → the next tick submits none of them again (land in flight) · launches = lands
//   TRAIN-DESK-E2  runner dies (before / after the merge) · hangs → lost → merged = landed · else land-error → re-decided → landed once
//   TRAIN-DESK-E3  double harvest: two collectors · two ticks after one finish → one landed row · one notice
//   TRAIN-DESK-E4  head moves mid-land → the old head's result refuses the old head only · the new head lands on its own receipt
//   TRAIN-DESK-E5  flood 200 ready · slots 4 → never more than 4 runners · every PR lands once · no land twice
//   TRAIN-DESK-E6  remote host lost → failed (infra) → land-error → re-decided → another run lands · the late old try is dropped
//   TRAIN-DESK-E7  partial failure → merged 2 · tsc refused 1 (card) · base moved mid-merge → retry once → landed
//   TRAIN-DESK-E8  one slow land (40 min) over 10 fast ticks → launched once · the PR waits «land in flight» · landed once
//   TRAIN-DESK-E9  an hour of lands → no live runner of a finished job · no lock / tmp file · gc after keep_done_min → 0 jobs
//   TRAIN-DESK-E10 main tick alive: the tick never runs a land itself · wall ≤ tick_budget_sec · budget spent → lands deferred, none reserved
//   TRAIN-DESK-S1  desk submit fails 2 tries → the 3rd try (backoff 1 · 2 ticks) lands · no land inside the tick · reservation kept
//   TRAIN-DESK-S2  desk down 10 ticks (submit refused) ⊕ the desk's dispatch stops 30 min → one incident ⊕ RECOVERY request at the 3rd
//                  failed try (never twice) · no land inside the tick · desk back → re-submit drains the held lands · incident resolved
//   TRAIN-DESK-S3  mixed: runners die / lose the host ⊕ submits refused at random → every PR lands once · no in-tick land ·
//                  lands ≥ the old in-tick body on the same stream (the #41929 T1 comparison under faults)
//   TRAIN-DESK-T1  throughput: the same PR stream through the old body (lands inside the tick · the tick lasts as long as its longest
//                  land) and v4 (desk) over 3 virtual hours → v4 lands ≥ old lands · v4 max tick 0 min (old: its longest land)
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no gh · no mail.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, type DeskStore, type Job, type JobKinds } from '../../../kit/gate-desk/index.js';
import { readLedger, tickLand, type LandDeps, type LandDesk, type PrInfo, type Receipt, type TickResult } from '../../../land-graph/land-graph.js';
import { landDesk } from '../../../land-graph/land-desk.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const kinds: JobKinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
const trainPolicies = (parseYaml(readFileSync(join(repo, 'graphs/loop-agents/train-manager/agent.yaml'), 'utf8')) as { policies: Record<string, number> }).policies;
const tickBudgetSec = trainPolicies.tick_budget_sec!;
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit)
const T0 = Date.UTC(2026, 11, 2, 1, 0);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const same = (reason: string, got: unknown, want: unknown): SimWorldScenarioOutcome | null => (JSON.stringify(got) === JSON.stringify(want) ? null : fail(reason, { got, want }));
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;

/** What one land run does: merge after `mins` (rc 0) · refuse with an rc and its STOP text · die / hang / lose its host. */
export type LandBehaviour = { mins: number; end: 'merge' | 'refuse' | 'die' | 'die-after-merge' | 'hang' | 'host-lost'; rc?: number; text?: string };
interface Runner { pid: number; key: string; attempt: number; pr: number; head: string; until: number; b: LandBehaviour; dead: boolean; settled: boolean }

/** The world: a real land ledger ⊕ a real desk ledger in a scratch dir, a fake clock, open PRs with receipts, a fleet of runners. */
export class TrainWorld {
  readonly dir = mkdtempSync(join(tmpdir(), 'train-desk-sim-'));
  readonly stateRoot = join(this.dir, 'state');
  now = T0;
  store: DeskStore;
  prs = new Map<number, PrInfo>();
  receipts = new Map<number, Receipt>();
  merged = new Set<number>();
  fleet = new Map<number, Runner>();
  nextPid = 7000;
  launches: Array<{ key: string; pr: number; attempt: number }> = [];
  peak = 0;
  posts: string[] = [];
  tickLandCalls = 0;
  mergesOf = new Map<number, number>();
  /** TRAIN-DESK-NO-FALLBACK faults: a submit refused (returns the reason · null = taken) · the desk's dispatch pass stopped. */
  submitFault: ((call: number) => string | null) | null = null;
  submitCalls = 0;
  dispatchDown = false;
  lastDispatch: number | null = null;
  /** A land run inside the tick costs its land minutes of tick time (the tick blocks · #41929's «submit failed → land in this tick»). */
  landMins: ((pr: number) => number) | null = null;
  inTickMin = 0;
  incidents: Array<{ cause: string; count: number; prs: readonly number[] }> = [];
  resolved: string[] = [];
  constructor(public behave: (job: Job, n: number) => LandBehaviour, readonly slots = 4) {
    mkdirSync(this.stateRoot, { recursive: true });
    writeFileSync(join(this.dir, 'federation.yaml'), 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    this.store = fileDeskStore(join(this.stateRoot, 'gate-desk'), () => this.now);
  }
  addPr(n: number, o: Partial<PrInfo> = {}): PrInfo {
    const p: PrInfo = { number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'UX', files: [`src/t${n}.ts`], headRef: `b${n}`, createdAt: '2026-12-02T00:00:00Z', ...o };
    this.prs.set(n, p); this.receipts.set(n, this.receipt(n, p.head));
    return p;
  }
  receipt(n: number, head: string): Receipt { return { dir: `/r/${n}-${head.slice(0, 12)}-vm1`, head, host: 'vm1', focused: [`src/t${n}.test.ts`], rawDir: '', focusedExit: 0 }; }
  private merge(n: number): void { this.merged.add(n); this.mergesOf.set(n, (this.mergesOf.get(n) ?? 0) + 1); }
  /** The tick's deps — `desk` on (v4) or off (the old body: the land runs inside the tick). */
  deps(o: { desk: boolean; budgetSec?: number; clock?: () => number; onLand?: (pr: PrInfo) => { rc: number; text: string } } = { desk: true }): LandDeps {
    return {
      now: () => new Date(this.now), stateRoot: this.stateRoot, mode: 'live', slots: this.slots, org: { path: join(this.dir, 'federation.yaml') },
      listPrs: async () => [...this.prs.values()].filter(p => !this.merged.has(p.number)).map(p => ({ ...p })),
      prNow: async n => { const p = this.prs.get(n); return p ? { ...p, state: this.merged.has(n) ? 'MERGED' : p.state } : null; },
      receipt: (n, h) => (this.receipts.get(n)?.head === h ? this.receipts.get(n)! : null), olderReceiptHead: () => null,
      focused: () => ({ pass: 5, fail: 0 }), security: () => [],
      land: async p => { this.tickLandCalls++; if (o.onLand) return o.onLand(p); if (this.landMins) this.inTickMin = Math.max(this.inTickMin, this.landMins(p.number)); this.merge(p.number); return { rc: 0, text: 'merged' }; },
      post: (to, b) => { this.posts.push(`${to} ${b}`); }, record: () => {},
      ...(o.desk ? { desk: this.desk(), deskOutage: {
        backoffBaseTicks: trainPolicies.desk_retry_backoff_base_ticks!, backoffMaxTicks: trainPolicies.desk_retry_backoff_max_ticks!, incidentAfter: trainPolicies.desk_fail_incident_after!,
        raise: (x) => { this.incidents.push({ cause: x.cause, count: x.count, prs: x.prs }); return 'raised'; },
        resolve: (cause) => { this.resolved.push(cause); return 'resolved'; },
      } } : {}),
      tickBudgetSec: o.budgetSec ?? tickBudgetSec, ...(o.clock ? { clock: o.clock } : {}),
    };
  }
  /** The product's desk port (real ledger · health over the world's dispatch clock) with the world's submit fault in front. */
  desk(): LandDesk {
    const real = landDesk(this.store, kinds, () => this.now, undefined, { staleMin: trainPolicies.desk_stale_min!, lastDispatchMs: () => this.lastDispatch });
    return { ...real, submit: (x) => { this.submitCalls++; const why = this.submitFault?.(this.submitCalls) ?? null; if (why) throw new Error(why); return real.submit(x); } };
  }
  async tick(o?: Parameters<TrainWorld['deps']>[0]): Promise<TickResult & { wallMs: number }> {
    const t0 = Date.now();
    const r = await tickLand(this.deps(o));
    return { ...r, wallMs: Date.now() - t0 };
  }
  /** The gate desk's dispatch pass (graphs/triggers/gate-desk.yaml) — land-run is room: requester → launched at once. */
  dispatch() {
    if (this.dispatchDown) return null; // the desk's trigger stopped firing
    this.lastDispatch = this.now;
    const r = dispatchOnce(this.store, kinds, {
      nowMs: this.now, runnerHost: 'hq0',
      alive: (pid) => { const x = this.fleet.get(pid); return !!x && !x.dead; },
      kill: (pid) => { const x = this.fleet.get(pid); if (x) x.dead = true; },
      room: () => [],
      launch: (job) => {
        const pid = this.nextPid++;
        const b = this.behave(job, this.launches.filter((l) => l.pr === Number(job.params.pr)).length); // n = this PR's earlier runs
        this.fleet.set(pid, { pid, key: job.key, attempt: job.attempt, pr: Number(job.params.pr), head: job.params.head!, until: this.now + b.mins * MIN, b, dead: false, settled: false });
        this.launches.push({ key: job.key, pr: Number(job.params.pr), attempt: job.attempt });
        return pid;
      },
    });
    this.peak = Math.max(this.peak, this.liveRunners());
    return r;
  }
  liveRunners(): number { return [...this.fleet.values()].filter((x) => !x.dead && !x.settled).length; }
  /** Runners whose time came: merge (the land command's rc 0) · refuse · die · hang · lose the host — through the product's finish. */
  settle(): number {
    let ended = 0;
    for (const x of this.fleet.values()) {
      if (x.dead || x.settled || this.now < x.until) continue;
      if (x.b.end === 'hang') continue;
      // --match-head-commit: a land whose head moved meanwhile never merges (the land command refuses it)
      const headNow = this.prs.get(x.pr)?.head;
      if (x.b.end === 'die') { x.dead = true; continue; }
      if (x.b.end === 'die-after-merge') { this.merge(x.pr); x.dead = true; continue; }
      x.settled = true; x.dead = true; ended++;
      if (x.b.end === 'host-lost') { finish(this.store, x.key, x.attempt, { rc: null, why: 'infra ssh-lost @vm2', failed: true }, this.now); continue; }
      const moved = headNow !== x.head;
      const rc = moved ? 7 : x.b.end === 'merge' ? 0 : (x.b.rc ?? 99);
      const text = moved ? 'STOP merge refused: head moved (--match-head-commit)' : x.b.end === 'merge' ? 'MERGED' : (x.b.text ?? `STOP rc=${rc}`);
      if (rc === 0) this.merge(x.pr);
      const path = join(this.stateRoot, 'gate-desk', 'receipts', x.key, 'receipt.json');
      mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, JSON.stringify({ rc, text }));
      finish(this.store, x.key, x.attempt, { rc, outTail: text.slice(-200), receiptPath: path }, this.now);
    }
    return ended;
  }
  step(n = 1): void { for (let i = 0; i < n; i++) { this.now += MIN; this.settle(); this.dispatch(); } }
  ledger() { return readLedger(this.stateRoot); }
  landedRows(pr?: number) { return this.ledger().filter(r => r.event === 'landed' && (pr === undefined || r.pr === pr)); }
  jobs(): Job[] { return this.store.list(); }
  cleanup(): void { rmSync(this.dir, { recursive: true, force: true }); }
}

const dur = (ctx: SimWorldScenarioContext, lo: number, hi: number) => lo + Math.floor(ctx.random() * (hi - lo + 1));
/** Tick ⊕ dispatch until every PR is merged or `maxMin` passes — the land-graph trigger fires every `every` minutes. */
async function runUntil(w: TrainWorld, maxMin: number, every = 2): Promise<{ ticks: number; maxWallMs: number; submitted: number[] }> {
  let ticks = 0; let maxWallMs = 0; const submitted: number[] = [];
  for (let m = 0; m < maxMin; m++) {
    if (m % every === 0) { const r = await w.tick(); ticks++; maxWallMs = Math.max(maxWallMs, r.wallMs); submitted.push(r.desk?.submitted ?? 0); w.dispatch(); }
    if (m % every === 0 && [...w.prs.keys()].every(n => w.merged.has(n)) && w.jobs().every(j => j.status !== 'queued' && j.status !== 'running')) {
      const landed = new Set(w.landedRows().map(r => r.pr));
      if ([...w.prs.keys()].every(n => landed.has(n))) break;
    }
    w.step(1);
  }
  return { ticks, maxWallMs, submitted };
}

// ── scenes ─────────────────────────────────────────────────────────────────────────────────────────────────────────
async function e1Crash(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld(() => ({ mins: dur(ctx, 12, 18), end: 'merge' }));
  try {
    w.addPr(61001); w.addPr(61002);
    const r1 = await w.tick(); w.dispatch();
    w.step(2);
    // the tick process «crashes» — a fresh deps object (no memory) over the same ledgers while both runners keep going
    const waits: string[] = [];
    for (let t = 0; t < 4; t++) { const r = await w.tick(); waits.push(...r.decisions.map(x => `${x.pr} ${x.action} ${x.why}`)); w.step(2); }
    await runUntil(w, 60);
    return same('E1 submits · in-flight waits · launches · landed once', {
      firstSubmitted: r1.desk?.submitted, inFlightWaits: waits.filter(x => x.endsWith('wait land in flight')).length >= 2, launches: w.launches.length,
      landed: [61001, 61002].map(n => w.landedRows(n).length), merges: [61001, 61002].map(n => w.mergesOf.get(n) ?? 0), tickLand: w.tickLandCalls,
    }, { firstSubmitted: 2, inFlightWaits: true, launches: 2, landed: [1, 1], merges: [1, 1], tickLand: 0 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e2DieHang(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // PR 1: dies before merging (then merges) · PR 2: dies after the merge · PR 3: hangs past timeout + grace (then merges)
  const first = new Map<number, LandBehaviour>([[62001, { mins: 3, end: 'die' }], [62002, { mins: 4, end: 'die-after-merge' }], [62003, { mins: 1, end: 'hang' }]]);
  const w = new TrainWorld((job, n) => (n === 0 ? first.get(Number(job.params.pr))! : { mins: dur(ctx, 5, 9), end: 'merge' }));
  try {
    for (const n of first.keys()) w.addPr(n);
    await runUntil(w, 180);
    const lost = w.ledger().filter(r => r.event === 'refused' && r.cls === 'land-error').map(r => r.pr);
    return same('E2 lost → landed once each', {
      landed: [62001, 62002, 62003].map(n => w.landedRows(n).length), merges: [62001, 62002, 62003].map(n => w.mergesOf.get(n) ?? 0),
      launches: [62001, 62002, 62003].map(n => w.launches.filter(l => l.pr === n).length), landErrors: [...new Set(lost)].sort(),
      hungKilled: [...w.fleet.values()].filter(x => x.b.end === 'hang').every(x => x.dead), zombies: w.liveRunners(),
    }, { landed: [1, 1, 1], merges: [1, 1, 1], launches: [2, 1, 2], landErrors: [62001, 62003], hungKilled: true, zombies: 0 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e3DoubleHarvest(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld(() => ({ mins: dur(ctx, 3, 6), end: 'merge' }));
  try {
    w.addPr(63001);
    await w.tick(); w.dispatch(); w.step(8);
    // a second collector (another instance of the port) takes nothing the first one has not
    const a = landDesk(w.store, kinds, () => w.now); const b = landDesk(w.store, kinds, () => w.now);
    const peekA = w.jobs().filter(j => j.status === 'done').length;
    const r1 = await w.tick(); const r2 = await w.tick();
    const late = [a.collect().length, b.collect().length];
    return same('E3 one landed row · one notice', {
      doneJobs: peekA, collected: [r1.desk?.collected, r2.desk?.collected], late, landedRows: w.landedRows(63001).length,
      noticed: w.ledger().filter(r => r.event === 'noticed' && r.pr === 63001).length, merges: w.mergesOf.get(63001),
    }, { doneJobs: 1, collected: [1, 0], late: [0, 0], landedRows: 1, noticed: 1, merges: 1 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e4HeadMoves(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld(() => ({ mins: dur(ctx, 8, 12), end: 'merge' }));
  try {
    const p = w.addPr(64001);
    const oldHead = p.head;
    await w.tick(); w.dispatch(); w.step(3);
    // the author pushes mid-land: a new head (no receipt yet) — the running land must not merge it
    const nh = hx(64001, 'b'); w.prs.set(64001, { ...p, head: nh });
    await runUntil(w, 20);
    const midMerged = w.merged.has(64001);
    w.receipts.set(64001, w.receipt(64001, nh)); // its pregate lands later
    await runUntil(w, 60);
    const refusedOld = w.ledger().filter(r => r.pr === 64001 && r.head === oldHead && r.event === 'refused').map(r => r.cls);
    return same('E4 old head refused · new head landed', {
      midMerged, refusedOld: [...new Set(refusedOld)], landedHeads: w.landedRows(64001).map(r => r.head.slice(6, 7)), launches: w.launches.length, merges: w.mergesOf.get(64001),
    }, { midMerged: false, refusedOld: ['merge-conflict'], landedHeads: ['b'], launches: 2, merges: 1 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e5Flood(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld(() => ({ mins: dur(ctx, 1, 3), end: 'merge' }), 4);
  try {
    for (let i = 0; i < 200; i++) w.addPr(65000 + i);
    const r1 = await w.tick(); w.dispatch();
    await runUntil(w, 24 * 60);
    const twice = [...w.mergesOf.values()].filter(v => v > 1).length;
    return same('E5 flood: slots bound the runners · all land once', {
      firstSubmitted: r1.desk?.submitted, peak: w.peak, landed: w.landedRows().length, merged: w.merged.size, twice, launches: w.launches.length,
    }, { firstSubmitted: 4, peak: 4, landed: 200, merged: 200, twice: 0, launches: 200 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e6HostLost(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld((_job, n) => (n === 0 ? { mins: dur(ctx, 3, 5), end: 'host-lost' } : { mins: dur(ctx, 3, 5), end: 'merge' }));
  try {
    w.addPr(66001);
    await w.tick(); w.dispatch();
    const firstKey = w.jobs()[0]!.key;
    await runUntil(w, 60);
    // the old try's late result arrives after the reservation was released — dropped (the job is terminal)
    const late = finish(w.store, firstKey, 1, { rc: 0, outTail: 'late' }, w.now);
    return same('E6 host lost → land-error → re-run → landed', {
      landErrors: w.ledger().filter(r => r.event === 'refused' && r.cls === 'land-error').length, launches: w.launches.length,
      landed: w.landedRows(66001).length, lateDropped: late?.status === 'failed', merges: w.mergesOf.get(66001),
    }, { landErrors: 1, launches: 2, landed: 1, lateDropped: true, merges: 1 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e7Partial(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const tsc = 'STOP tsc-preflight rc=1 (land-enqueue …)';
  const mc = 'STOP merge conflict: base changed mid-merge';
  const w = new TrainWorld((job, n) => {
    const pr = Number(job.params.pr);
    if (pr === 67003) return { mins: dur(ctx, 3, 6), end: 'refuse', rc: 10, text: tsc };
    if (pr === 67004 && n === 0) return { mins: dur(ctx, 3, 6), end: 'refuse', rc: 7, text: mc };
    return { mins: dur(ctx, 3, 6), end: 'merge' };
  });
  try {
    for (const n of [67001, 67002, 67003, 67004]) w.addPr(n);
    await runUntil(w, 40);
    const led = w.ledger();
    return same('E7 partial', {
      landed: [67001, 67002, 67004].map(n => w.landedRows(n).length), tscRefused: led.filter(r => r.pr === 67003 && r.event === 'refused').map(r => r.cls),
      tscCard: led.filter(r => r.pr === 67003 && r.event === 'card').map(r => r.cls), retryRows: led.filter(r => r.pr === 67004 && r.event === 'decision' && r.why === 'base changed mid-merge · retry once').length,
      retryJob: w.jobs().filter(j => j.params.pr === '67004').map(j => j.params.retry).sort(), launches: w.launches.length,
    }, { landed: [1, 1, 1], tscRefused: ['tsc'], tscCard: ['tsc'], retryRows: 1, retryJob: ['0', '1'], launches: 5 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e8Slow(): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld(() => ({ mins: 40, end: 'merge' }));
  try {
    w.addPr(68001);
    const why: string[] = [];
    for (let t = 0; t < 10; t++) { const r = await w.tick(); w.dispatch(); why.push(...r.decisions.filter(x => x.pr === 68001).map(x => `${x.action}:${x.why}`)); w.step(2); }
    const running = w.jobs().map(j => `${j.status}@${j.host}`);
    await runUntil(w, 40);
    return same('E8 slow land over 10 ticks', {
      first: why[0]?.split(':')[0], waits: why.slice(1).every(x => x === 'wait:land in flight'), running, launches: w.launches.length, landed: w.landedRows(68001).length,
    }, { first: 'land', waits: true, running: ['running@hq0'], launches: 1, landed: 1 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e9Leaks(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld((_job, n) => {
    const r = ctx.random();
    if (n === 0 && r < 0.1) return { mins: 2, end: 'hang' };
    if (n === 0 && r < 0.2) return { mins: 2, end: 'die' };
    return { mins: dur(ctx, 2, 8), end: 'merge' };
  });
  try {
    for (let i = 0; i < 30; i++) w.addPr(69000 + i);
    await runUntil(w, 60 * 3);
    const zombies = [...w.fleet.values()].filter(x => !x.dead && !x.settled).length;
    const locks = existsSync(join(w.stateRoot, 'gate-desk', 'locks')) ? readdirSync(join(w.stateRoot, 'gate-desk', 'locks')).length : 0;
    const tmp = readdirSync(join(w.stateRoot, 'gate-desk', 'jobs')).filter(f => f.endsWith('.tmp')).length;
    w.now += kinds.desk.keepDoneMin * MIN + MIN; w.dispatch();
    return same('E9 no leak after an hour of lands', { landed: w.landedRows().length, zombies, locks, tmp, jobsAfterGc: w.jobs().length },
      { landed: 30, zombies: 0, locks: 0, tmp: 0, jobsAfterGc: 0 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e10MainAlive(): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld(() => ({ mins: 20, end: 'merge' }), 8);
  try {
    for (let i = 0; i < 60; i++) w.addPr(60100 + i);
    // a spent budget (the budget clock jumps 2 s per read · budget 1 s): every landable PR waits «tick budget spent», nothing reserved
    let c = 0;
    const spent = await w.tick({ desk: true, budgetSec: 1, clock: () => (c += 2000) });
    const reservedSpent = w.ledger().filter(r => r.event === 'landing').length;
    const r1 = await w.tick(); w.dispatch();
    w.step(5);
    const r2 = await w.tick();
    return same('E10 the tick never lands itself · inside its budget', {
      deferred: spent.budget?.deferredLands, reservedSpent, submitted: [spent.desk?.submitted, r1.desk?.submitted, r2.desk?.submitted],
      inFlight: r2.desk?.inFlight, tickLand: w.tickLandCalls, withinBudget: Math.max(spent.wallMs, r1.wallMs, r2.wallMs) < tickBudgetSec * 1000, limitSec: r1.budget?.limitSec,
    }, { deferred: 60, reservedSpent: 0, submitted: [0, 8, 0], inFlight: 8, tickLand: 0, withinBudget: true, limitSec: 600 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

/** The old body (lands inside the tick · parallel ≤ slots): the tick lasts as long as its longest land; the next tick fires 2 min
 *  after it ends (trigger cooldown_min 2). Lands finishing after the window do not count. */
async function oldBody(mins: readonly number[], hours: number): Promise<{ lands: number; maxTickMin: number }> {
  const o = new TrainWorld(() => ({ mins: 1, end: 'merge' }));
  let maxTickMin = 0;
  try {
    for (let i = 0; i < mins.length; i++) o.addPr(70000 + i);
    const end = T0 + hours * 60 * MIN;
    while (o.now < end) {
      let longest = 0;
      const doneAt: number[] = [];
      await tickLand(o.deps({ desk: false, onLand: (p) => { const m = mins[p.number - 70000]!; longest = Math.max(longest, m); doneAt.push(p.number); return { rc: 0, text: 'merged' }; } }));
      if (o.now + longest * MIN > end) { for (const n of doneAt) { o.merged.delete(n); } break; }
      for (const n of doneAt) o.merged.add(n);
      maxTickMin = Math.max(maxTickMin, longest);
      o.now += Math.max(longest, 1) * MIN + 2 * MIN;
    }
    return { lands: o.merged.size, maxTickMin };
  } finally { o.cleanup(); }
}

/** v4: the tick fires on the desk's done bell (cooldown 2 min) or every 10 min · the desk dispatches every minute. */
async function v4Body(w: TrainWorld, n: number, hours: number): Promise<{ lands: number; maxTickMin: number; maxWallMs: number }> {
  let maxTickMin = 0; let maxWallMs = 0;
  for (let i = 0; i < n; i++) w.addPr(70000 + i);
  let lastTick = -Infinity; let bell = false;
  for (let m = 0; m < hours * 60; m++) {
    if ((bell && m - lastTick >= 2) || m - lastTick >= 10) {
      const r = await w.tick(); maxWallMs = Math.max(maxWallMs, r.wallMs); bell = false; w.dispatch();
      // a land the tick ran itself holds the tick for its minutes (the world goes on · no tick fires meanwhile)
      const blocked = w.inTickMin; w.inTickMin = 0; maxTickMin = Math.max(maxTickMin, blocked);
      for (let k = 0; k < blocked && m < hours * 60 - 1; k++) { m++; w.now += MIN; w.settle(); w.dispatch(); }
      lastTick = m; bell = false;
    }
    w.now += MIN; if (w.settle() > 0) bell = true; w.dispatch();
  }
  return { lands: w.merged.size, maxTickMin, maxWallMs };
}

/** Throughput: the same stream (60 ready PRs · land minutes 4–20 seeded · slots 4) through both bodies for 3 virtual hours. */
export async function throughput(ctx: SimWorldScenarioContext): Promise<{ old: number; v4: number; oldMaxTickMin: number; v4MaxTickMin: number }> {
  const N = 60; const HOURS = 3;
  const mins = Array.from({ length: N }, () => dur(ctx, 4, 20));
  const old = await oldBody(mins, HOURS);
  const v = new TrainWorld((job) => ({ mins: mins[Number(job.params.pr) - 70000]!, end: 'merge' }));
  try {
    const r = await v4Body(v, N, HOURS);
    return { old: old.lands, v4: r.lands, oldMaxTickMin: old.maxTickMin, v4MaxTickMin: r.maxTickMin };
  } finally { v.cleanup(); }
}

/** TRAIN-DESK-S3 stream: the T1 stream with faults — a land runner's first try dies (≈10 %) or loses its host (≈10 %) · a desk
 *  submit is refused (≈20 %) — against the old in-tick body on the clean stream. */
export async function mixedThroughput(ctx: SimWorldScenarioContext): Promise<{ old: number; v4: number; twice: number; tickLand: number; landedRows: number; falseLanded: number; refusedSubmits: number; incidents: number; maxWallMs: number; v4MaxTickMin: number }> {
  const N = 60; const HOURS = 3;
  const mins = Array.from({ length: N }, () => dur(ctx, 4, 20));
  const first = Array.from({ length: N }, () => ctx.random());
  const old = await oldBody(mins, HOURS);
  const v = new TrainWorld((job, n) => {
    const i = Number(job.params.pr) - 70000;
    if (n === 0 && first[i]! < 0.1) return { mins: Math.max(1, Math.floor(mins[i]! / 2)), end: 'die' };
    if (n === 0 && first[i]! < 0.2) return { mins: Math.max(1, Math.floor(mins[i]! / 2)), end: 'host-lost' };
    return { mins: mins[i]!, end: 'merge' };
  });
  let refused = 0;
  v.landMins = (pr) => mins[pr - 70000]!;
  v.submitFault = () => (ctx.random() < 0.2 ? (refused++, 'EIO gate-desk ledger write failed') : null);
  try {
    const r = await v4Body(v, N, HOURS);
    return { old: old.lands, v4: r.lands, twice: [...v.mergesOf.values()].filter(x => x > 1).length, tickLand: v.tickLandCalls, landedRows: v.landedRows().length, falseLanded: v.landedRows().filter(x => !v.merged.has(x.pr)).length,
      refusedSubmits: refused, incidents: v.incidents.length, maxWallMs: r.maxWallMs, v4MaxTickMin: r.maxTickMin };
  } finally { v.cleanup(); }
}

// ── TRAIN-DESK-NO-FALLBACK (CEO 12-02 08:4x) ───────────────────────────────────────────────────────────────────────────
type Outage = NonNullable<NonNullable<TickResult['desk']>['outage']>;
/** n land ticks 2 min apart (the desk dispatches every minute) · each tick's outage block and wall time. */
async function ticks(w: TrainWorld, n: number, before?: (t: number) => void): Promise<Array<{ o: Outage; submitted: number; wallMs: number; why: string[] }>> {
  const out: Array<{ o: Outage; submitted: number; wallMs: number; why: string[] }> = [];
  for (let t = 1; t <= n; t++) {
    before?.(t);
    const r = await w.tick();
    out.push({ o: r.desk!.outage!, submitted: r.desk!.submitted, wallMs: r.wallMs, why: r.decisions.map(x => x.why) });
    w.dispatch(); w.step(2);
  }
  return out;
}

async function s1RetryThenLand(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new TrainWorld(() => ({ mins: dur(ctx, 3, 8), end: 'merge' }));
  try {
    w.addPr(81001); w.addPr(81002);
    let tickNo = 0;
    w.submitFault = () => (tickNo <= 2 ? 'EIO gate-desk ledger write failed' : null); // the desk refuses on ticks 1 · 2
    const per = await ticks(w, 4, (t) => { tickNo = t; });
    await runUntil(w, 60);
    const led = w.ledger();
    return same('S1 two refused tries → the third lands · no in-tick land', {
      streak: per.map(x => x.o.streak), nextTryIn: per.map(x => x.o.nextTryInTicks), held: per.map(x => x.o.pending.length), submitted: per.map(x => x.submitted),
      refusedRows: led.filter(r => r.event === 'decision' && /^desk (re-)?submit (failed|refused)/u.test(r.why ?? '')).length,
      submitCalls: w.submitCalls, reservations: led.filter(r => r.event === 'landing').length, tickLand: w.tickLandCalls, incidents: w.incidents.length,
      landed: [81001, 81002].map(n => w.landedRows(n).length), merges: [81001, 81002].map(n => w.mergesOf.get(n) ?? 0), inBudget: per.every(x => x.wallMs < tickBudgetSec * 1000),
    }, {
      streak: [1, 2, 2, 0], nextTryIn: [1, 2, 1, 0], held: [2, 2, 2, 0], submitted: [0, 0, 0, 2],
      refusedRows: 4,
      submitCalls: 6, reservations: 2, tickLand: 0, incidents: 0,
      landed: [1, 1], merges: [1, 1], inBudget: true,
    }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function s2DeskDown(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // (a) the desk refuses every submit for 10 ticks, then takes them again
  const a = new TrainWorld(() => ({ mins: dur(ctx, 3, 8), end: 'merge' }));
  // (b) the desk takes the submits but its dispatch pass stops firing for 30 min (the trigger) — the queued lands go stale
  const b = new TrainWorld(() => ({ mins: dur(ctx, 3, 8), end: 'merge' }));
  try {
    for (const n of [82001, 82002, 82003]) a.addPr(n);
    let tickNo = 0; let callsWhileDown = 0;
    a.submitFault = () => (tickNo <= 10 ? 'ENOSPC gate-desk ledger write failed' : null);
    const pa = await ticks(a, 14, (t) => { tickNo = t; if (t === 11) callsWhileDown = a.submitCalls; });
    await runUntil(a, 60);
    for (const n of [82101, 82102, 82103]) b.addPr(n);
    b.dispatchDown = true;
    const pb = await ticks(b, 18, (t) => { if (t === 16) b.dispatchDown = false; });
    await runUntil(b, 60);
    const raisedAt = (p: typeof pa) => p.flatMap((x, i) => (x.o.raised ? [i + 1] : []));
    const resolvedAt = (p: typeof pa) => p.flatMap((x, i) => (x.o.resolved ? [i + 1] : []));
    return same('S2 desk down → one incident at the 3rd failed try · no in-tick land · drained after', {
      aStreak: pa.map(x => x.o.streak), aRaisedAt: raisedAt(pa), aResolvedAt: resolvedAt(pa), aIncidents: a.incidents.map(x => `${x.cause} ${x.count} held ${x.prs.length}`), aResolved: a.resolved,
      aSubmitCallsDown: callsWhileDown, aTickLand: a.tickLandCalls,
      aLanded: [82001, 82002, 82003].map(n => a.landedRows(n).length), aMerges: [82001, 82002, 82003].map(n => a.mergesOf.get(n) ?? 0), aIncidentOpenAfter: pa[13]!.o.incident,
      bStreak: pb.map(x => x.o.streak), bRaisedAt: raisedAt(pb), bResolvedAt: resolvedAt(pb), bIncidents: b.incidents.length, bResolved: b.resolved.length,
      bDown: pb[5]!.o.down?.startsWith('gate desk dispatch stopped (last pass never) · 3 land-run queued ≥ 10 min') ?? false, bTickLand: b.tickLandCalls,
      bLanded: [82101, 82102, 82103].map(n => b.landedRows(n).length), bMerges: [82101, 82102, 82103].map(n => b.mergesOf.get(n) ?? 0),
      inBudget: [...pa, ...pb].every(x => x.wallMs < tickBudgetSec * 1000),
    }, {
      aStreak: [1, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 0, 0, 0], aRaisedAt: [4], aResolvedAt: [12], aIncidents: ['land-run:gate-desk-down 3 held 3'], aResolved: ['land-run:gate-desk-down'],
      aSubmitCallsDown: 12, aTickLand: 0,
      aLanded: [1, 1, 1], aMerges: [1, 1, 1], aIncidentOpenAfter: null,
      bStreak: [0, 0, 0, 0, 0, 1, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 0, 0], bRaisedAt: [9], bResolvedAt: [17], bIncidents: 1, bResolved: 1,
      bDown: true, bTickLand: 0,
      bLanded: [1, 1, 1], bMerges: [1, 1, 1],
      inBudget: true,
    }) ?? { ok: true };
  } finally { a.cleanup(); b.cleanup(); }
}

async function s3Mixed(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const r = await mixedThroughput(ctx);
  // the faulted stream against the old in-tick body on the CLEAN stream (a stricter floor than #41929 under the same faults — the
  // per-seed #41929 numbers are the bun test's table, measured on main 709956222dc0)
  return same('S3 mixed faults → lands once · no in-tick land · ≥ the old in-tick body on the clean stream', {
    notWorseThanOld: r.v4 >= r.old, twice: r.twice, tickLand: r.tickLand, falseLanded: r.falseLanded, refusedSome: r.refusedSubmits > 0, v4MaxTickMin: r.v4MaxTickMin, inBudget: r.maxWallMs < tickBudgetSec * 1000,
  }, { notWorseThanOld: true, twice: 0, tickLand: 0, falseLanded: 0, refusedSome: true, v4MaxTickMin: 0, inBudget: true }) ?? { ok: true };
}

async function t1Throughput(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const r = await throughput(ctx);
  return same('T1 v4 lands ≥ old lands · v4 tick never waits', { notWorse: r.v4 >= r.old, v4MaxTickMin: r.v4MaxTickMin, oldTickOver10: r.oldMaxTickMin > 10 },
    { notWorse: true, v4MaxTickMin: 0, oldTickOver10: true }) ?? { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TRAIN-DESK-E1', title: 'train desk: the land tick crashes while lands run → none submitted again · launches = lands', run: e1Crash },
  { id: 'TRAIN-DESK-E2', title: 'train desk: a land runner dies (before / after the merge) or hangs → lost → landed once', run: e2DieHang },
  { id: 'TRAIN-DESK-E3', title: 'train desk: double harvest → one landed row · one notice', run: e3DoubleHarvest },
  { id: 'TRAIN-DESK-E4', title: 'train desk: the head moves mid-land → the old head refused · the new head lands on its own receipt', run: e4HeadMoves },
  { id: 'TRAIN-DESK-E5', title: 'train desk: flood 200 · slots 4 → never above 4 runners · all land once', run: e5Flood },
  { id: 'TRAIN-DESK-E6', title: 'train desk: the remote host drops → land-error → re-run → landed · the late old try dropped', run: e6HostLost },
  { id: 'TRAIN-DESK-E7', title: 'train desk: partial failure → merged · tsc refused with a card · base moved → retry once → landed', run: e7Partial },
  { id: 'TRAIN-DESK-E8', title: 'train desk: one slow land over 10 fast ticks → launched once · land in flight · landed once', run: async () => e8Slow() },
  { id: 'TRAIN-DESK-E9', title: 'train desk: an hour of lands → no zombie runner · no lock / tmp file · gc empties', run: e9Leaks },
  { id: 'TRAIN-DESK-E10', title: 'train desk: the tick never lands itself · inside tick_budget_sec · a spent budget reserves nothing', run: async () => e10MainAlive() },
  { id: 'TRAIN-DESK-S1', title: 'train desk: the desk refuses 2 submits → the 3rd try (backoff 1 · 2 ticks) lands · no land inside the tick', run: s1RetryThenLand },
  { id: 'TRAIN-DESK-S2', title: 'train desk: the desk down 10 ticks / its dispatch stopped 30 min → one incident ⊕ RECOVERY request · no in-tick land · drained after', run: s2DeskDown },
  { id: 'TRAIN-DESK-S3', title: 'train desk: runner deaths ⊕ refused submits mixed → every PR lands once · no in-tick land · ≥ the old body', run: s3Mixed },
  { id: 'TRAIN-DESK-T1', title: 'train desk: throughput — v4 lands ≥ the old in-tick body on the same stream · v4 tick 0 min', run: t1Throughput },
];
