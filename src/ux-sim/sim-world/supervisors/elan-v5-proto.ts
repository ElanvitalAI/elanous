// SIM-WORLD supervisors · ELAN (loop agent v5 · 은유 «살아 있는 세포») — the PROTOTYPE pieces the v5 design needs and the product does not have
// yet (대표 12-02 22:0x «시뮬레이션을 통해서 이것들이 다 가능한지 확인» · 22:2x «엘란은 넥서스 세계 안내를 받고 움직이며 환경 고유
// 형태로 만들지 않는다»). Everything here is sim-only and pure: no process, no ssh, no mail, no LLM. The scenes in elan-v5.ts
// run these next to the REAL kits (secret supply · worker registry · memory v3.4 · R&R map · ops ARG gate · stage slots ·
// scale-out sizing · graph runner) and the verdict table says, per claim, which side carried it (now = product code · proto =
// this file · missing = neither).
//
// The elan code below reads ONE thing about its environment: a normalized WorldModel. It never names a host, a seat, a Pod or a
// supervisor address itself — the world guide (a nexus answer · owner GUARDIAN) does. No guide → the minimal world.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync as fsExists, mkdirSync as fsMkdir, readFileSync as fsRead, writeFileSync as fsWrite } from 'node:fs';
import { join as pjoin } from 'node:path';

/** The capsule ladder (design «캡슐 사다리» · memory = the design page's 12-02 measures · cheapest first). */
export type Capsule = 'subagent' | 'hand-tab' | 'child-harness' | 'ta-pod';
export interface CapsuleRung {
  readonly capsule: Capsule;
  /** resident memory while working (MB) — the design page's measured row */
  readonly memMb: number;
  readonly multiTurn: boolean;
  readonly writesCode: boolean;
  readonly strongIsolation: boolean;
}
export const CAPSULE_LADDER: readonly CapsuleRung[] = [
  { capsule: 'subagent', memMb: 0, multiTurn: false, writesCode: false, strongIsolation: false },
  { capsule: 'hand-tab', memMb: 350, multiTurn: true, writesCode: false, strongIsolation: false },
  { capsule: 'child-harness', memMb: 1024, multiTurn: true, writesCode: true, strongIsolation: false },
  { capsule: 'ta-pod', memMb: 2048, multiTurn: true, writesCode: true, strongIsolation: true },
];

export interface WorkShape {
  readonly multiTurn: boolean;
  readonly writesCode: boolean;
  readonly risky: boolean;
}

/** Pick the cheapest rung that fits the work AND exists in this world. null = no rung fits (the elan asks, never upgrades blindly). */
export function pickCapsule(work: WorkShape, world: WorldModel): { capsule: Capsule; memMb: number } | null {
  for (const r of CAPSULE_LADDER) {
    if (!world.capsules.includes(r.capsule)) continue;
    if (work.multiTurn && !r.multiTurn) continue;
    if (work.writesCode && !r.writesCode) continue;
    if (work.risky && !r.strongIsolation) continue;
    return { capsule: r.capsule, memMb: r.memMb };
  }
  return null;
}

// ── world guide → normalized world model ──────────────────────────────────────────────────────────────────────────────────

/** The signal words a elan writes on the board (design «엘란 신호망»). */
export const SIGNAL_KINDS = ['need-resource', 'capacity', 'health', 'pr-ready', 'evidence', 'proposal'] as const;
export type SignalKind = typeof SIGNAL_KINDS[number];

/** What the nexus world guide answers (proposed schema world-guide/1). `roles` maps a signal to the address that owns it. */
export interface WorldGuideAnswer {
  readonly schema: 'world-guide/1';
  readonly kind: string;
  readonly roles: Readonly<Partial<Record<SignalKind, string | null>>>;
  /** who takes a signal no role owns (the federation: OP first-class · a PC: the user) */
  readonly escalation: string | null;
  readonly capsules: readonly Capsule[];
  readonly hosts: readonly string[];
  readonly secretTarget: string | null;
  readonly scaleOut: boolean;
}

export interface WorldModel {
  readonly kind: string;
  readonly owners: Readonly<Record<SignalKind, string | null>>;
  readonly escalation: string | null;
  readonly capsules: readonly Capsule[];
  readonly hosts: readonly string[];
  readonly secretTarget: string | null;
  readonly scaleOut: boolean;
  /** true when the guide did not answer and the elan fell back to the minimal world */
  readonly minimal: boolean;
}

/** The minimal world: no guide → the elan works alone (cheapest capsule only · no scale-out · its own signals stay local). */
export function minimalWorld(): WorldModel {
  const owners = Object.fromEntries(SIGNAL_KINDS.map(k => [k, null])) as Record<SignalKind, string | null>;
  return { kind: 'minimal', owners, escalation: null, capsules: ['subagent'], hosts: [], secretTarget: null, scaleOut: false, minimal: true };
}

/** Normalize one guide answer (the only door the elan reads its world through). Anything malformed → the minimal world. */
export function worldFromGuide(answer: WorldGuideAnswer | null): WorldModel {
  if (!answer || answer.schema !== 'world-guide/1' || !Array.isArray(answer.capsules)) return minimalWorld();
  const owners = Object.fromEntries(SIGNAL_KINDS.map(k => [k, typeof answer.roles[k] === 'string' && answer.roles[k] ? answer.roles[k]! : null])) as Record<SignalKind, string | null>;
  const capsules = CAPSULE_LADDER.map(r => r.capsule).filter(c => answer.capsules.includes(c));
  return { kind: answer.kind, owners, escalation: answer.escalation, capsules: capsules.length ? capsules : ['subagent'], hosts: [...answer.hosts],
    secretTarget: answer.secretTarget, scaleOut: answer.scaleOut, minimal: false };
}

/** Who answers this signal in this world: the owner · else the escalation as a first-class case · else the elan itself (minimal). */
export function receptorOwner(world: WorldModel, signal: SignalKind): { to: string; firstClass: boolean } | { to: 'SELF'; firstClass: false } {
  const owner = world.owners[signal];
  if (owner) return { to: owner, firstClass: false };
  if (world.escalation) return { to: world.escalation, firstClass: true };
  return { to: 'SELF', firstClass: false };
}

/** One signal row on the shared board (a line, not a mail — the mail only wakes). */
export interface BoardRow { readonly key: string; readonly elan: string; readonly signal: SignalKind; readonly to: string; readonly firstClass: boolean }
export function signalRow(world: WorldModel, elan: string, signal: SignalKind, subject: string): BoardRow {
  const r = receptorOwner(world, signal);
  return { key: `${elan}:${signal}:${subject}`, elan, signal, to: r.to, firstClass: r.firstClass };
}

// ── lifecycle · cleanse · apoptosis ───────────────────────────────────────────────────────────────────────────────────────

export interface CleanseReceipt {
  readonly elan: string;
  readonly leftovers: number;
  readonly secretsLive: number;
  readonly registryRows: number;
  readonly secretValueInLogs: boolean;
}
export const cleanseOk = (r: CleanseReceipt): boolean => r.leftovers === 0 && r.secretsLive === 0 && r.registryRows === 0 && !r.secretValueInLogs;

/** Apoptosis rule (design «엘란 자멸»): over budget or the same failure N times in a row → cleanse and sleep. */
export function apoptosis(s: { readonly spentUsd: number; readonly budgetUsd: number; readonly failStreak: number; readonly maxFailStreak: number }): 'live' | 'over-budget' | 'repeated-failure' {
  if (s.spentUsd >= s.budgetUsd) return 'over-budget';
  if (s.failStreak >= s.maxFailStreak) return 'repeated-failure';
  return 'live';
}

// ── division (instances) · self-generation ────────────────────────────────────────────────────────────────────────────────

/** Instances to wake: the scale-out sizing (desiredCapsuleCount · real kit) bounded by the COS desired count — and NO growth when
 *  the stage board says the pressure is failure, not saturation (the «착시 증설» guard). */
export function divide(input: { readonly sizing: number; readonly cosDesired: number; readonly active: number; readonly stageGrows: boolean }): number {
  const want = Math.min(input.sizing, input.cosDesired);
  if (!input.stageGrows) return Math.min(input.active, want);
  return Math.max(0, want);
}

export type SpawnKind = 'instance' | 'variant' | 'template';
export type SpawnVerdict = 'auto' | 'apply' | 'propose' | 'refuse-depth' | 'refuse-room';
/** Self-generation (design «셀프 감독»): instances are automatic inside the room and the depth · variants go through the ARG gate
 *  (caller passes its verdict) · a new template is always a proposal that stops at the promotion gate. */
export function spawnDecision(i: { readonly kind: SpawnKind; readonly depth: number; readonly maxDepth: number; readonly room: number; readonly argVerdict?: 'apply' | 'propose' | 'refuse' }): SpawnVerdict {
  if (i.depth >= i.maxDepth) return 'refuse-depth';
  if (i.kind === 'instance') return i.room > 0 ? 'auto' : 'refuse-room';
  if (i.kind === 'variant') return i.argVerdict === 'apply' ? 'apply' : i.argVerdict === 'propose' ? 'propose' : 'refuse-room';
  return 'propose';
}

/** Cost KPI: GB·hours of one job (capsule memory × wall time) · a dormant elan costs 0. */
export const gbHours = (memMb: number, minutes: number): number => Math.round((memMb / 1024) * (minutes / 60) * 1000) / 1000;

// ── colony (대표 23:5x «엘란 하나가 개미 한 마리라면 알아서 돌아가는 군집은?») ──────────────────────────────────────────────────────
/** Seeded PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const COLONY_KINDS = ['land', 'review', 'release'] as const;
export type ColonyKind = typeof COLONY_KINDS[number];
export interface ColonyJob { readonly id: string; readonly kind: ColonyKind; readonly urgency: number; readonly bornAt: number; readonly pieces: number }
export interface ColonyParams {
  readonly seed: number; readonly ticks: number; readonly elans: number; readonly cosCap: number; readonly budgetMin: number;
  readonly deathAt: number | null; readonly deathShare: number; readonly mode: 'colony' | 'push';
  /** push only: the dispatcher's tick (minutes) */
  readonly pushEvery: number;
  /** a claim older than this with a dead owner is swept (colony: run doctor · push: dispatcher stale sweep) */
  readonly staleMin: number;
  /** minutes until a dead slot is refilled (colony: a dormant instance · push: the hand pool's sustain window) */
  readonly respawnMin: number;
  /** the experience-acceleration assumption (대표 20:5x): true = a colony elan's repeated kind gets shorter and safer · false = the same
   *  8-minute work and the same failure rate as push (the swarm keeps only its pick-up rule) · default true */
  readonly accel?: boolean;
}
export interface ColonyPorts {
  /** claim a job piece (the worker-registry owner lock) · false = someone holds it */
  claim(key: string, owner: string): boolean;
  release(key: string): void;
}
export interface ColonyStats {
  done: number; doneAfterDeath: number; busyMin: number; aliveMin: number; responseSum: number; responses: number;
  claimConflicts: number; deadHolding: number; respawned: number; recruited: number; bigDone: number; swept: number; trailOk: number; trailBad: number; budgetLeft: number;
  specialization: number;
}
/** Job scent = urgency × (1 + age) — the board row's strength; the kind trail decays by `evaporate` each minute. */
export const scentOf = (j: ColonyJob, now: number): number => j.urgency * (1 + (now - j.bornAt) / 10);

export function runColony(p: ColonyParams, ports: ColonyPorts): ColonyStats {
  const r = rng(p.seed);
  const n = Math.min(p.elans, p.cosCap); // nest limit = the COS count
  const theta = Array.from({ length: n }, () => Object.fromEntries(COLONY_KINDS.map(k => [k, 3])) as Record<ColonyKind, number>);
  const picks = Array.from({ length: n }, () => Object.fromEntries(COLONY_KINDS.map(k => [k, 0])) as Record<ColonyKind, number>);
  const alive = Array.from({ length: n }, () => true);
  const busy: Array<{ key: string; job: ColonyJob; until: number; ok: boolean } | null> = Array.from({ length: n }, () => null);
  const trail = Object.fromEntries(COLONY_KINDS.map(k => [k, 0])) as Record<ColonyKind, number>;
  const failRate: Record<ColonyKind, number> = { land: 0.1, review: 0.05, release: 0.3 };
  let board: Array<{ job: ColonyJob; piece: number; claimedBy: number | null; claimedAt: number }> = [];
  const pushQueue: number[] = []; // push: assignments decided at the dispatcher tick
  const s: ColonyStats = { done: 0, doneAfterDeath: 0, busyMin: 0, aliveMin: 0, responseSum: 0, responses: 0, claimConflicts: 0, deadHolding: 0, respawned: 0, recruited: 0, bigDone: 0, swept: 0, trailOk: 0, trailBad: 0, budgetLeft: p.budgetMin, specialization: 0 };
  let jobNo = 0; const bigPieces = new Map<string, number>();
  for (let t = 0; t < p.ticks; t++) {
    // arrivals (seeded): ~0.85 jobs/min (a loaded nest) · 1 in 12 is big (4 pieces)
    if (r() < 0.85) {
      const kind = COLONY_KINDS[Math.floor(r() * 3)]!; const big = r() < 1 / 12;
      const job: ColonyJob = { id: `j${jobNo++}`, kind, urgency: 1 + Math.floor(r() * 3), bornAt: t, pieces: big ? 4 : 1 };
      board.push({ job, piece: 0, claimedBy: null, claimedAt: -1 });
      if (big) bigPieces.set(job.id, 4);
    }
    if (p.deathAt !== null && t === p.deathAt) {
      const k = Math.round(p.deathShare * n); const order = [...Array(n).keys()].sort(() => r() - 0.5).slice(0, k);
      for (const i of order) { alive[i] = false; if (busy[i]) s.deadHolding += 1; }
    }
    // refill: a dead slot wakes a fresh instance from the dormant pool (memory = the template's · thresholds reset) after `respawnMin`
    if (p.deathAt !== null && t === p.deathAt + p.respawnMin) for (let i = 0; i < n; i++) if (!alive[i]) { alive[i] = true; busy[i] = null; s.respawned += 1; for (const k of COLONY_KINDS) theta[i]![k] = 3; }
    for (const k of COLONY_KINDS) trail[k] *= 0.98; // evaporation
    // finish work
    for (let i = 0; i < n; i++) {
      const b = busy[i];
      if (!b || !alive[i] || t < b.until) continue;
      ports.release(b.key); busy[i] = null;
      board = board.filter(x => !(x.job.id === b.job.id && x.piece === Number(b.key.split('#')[1])));
      if (b.ok) {
        s.done += 1; if (p.deathAt !== null && t >= p.deathAt) s.doneAfterDeath += 1;
        trail[b.job.kind] += 1; s.trailOk += 1;
        if (b.job.pieces > 1) { const left = (bigPieces.get(b.job.id) ?? 1) - 1; bigPieces.set(b.job.id, left); if (left === 0) s.bigDone += 1; }
      } else { s.trailBad += 1; board.push({ job: b.job, piece: Number(b.key.split('#')[1]), claimedBy: null, claimedAt: -1 }); }
    }
    // sweep dead owners' claims (colony: run doctor every minute · push: only at the dispatcher tick)
    if (p.mode === 'colony' || t % p.pushEvery === 0) {
      for (const x of board) if (x.claimedBy !== null && !alive[x.claimedBy] && t - x.claimedAt >= p.staleMin) { ports.release(`${x.job.id}#${x.piece}`); x.claimedBy = null; s.swept += 1; }
    }
    // pick up
    const idle = [...Array(n).keys()].filter(i => alive[i] && !busy[i]);
    const start = (i: number, x: (typeof board)[number]) => {
      const key = `${x.job.id}#${x.piece}`;
      if (!ports.claim(key, `elan-${i}`)) { s.claimConflicts += 1; return false; }
      if (s.budgetLeft <= 0) { ports.release(key); return false; } // food: the guardian budget
      x.claimedBy = i; x.claimedAt = t;
      if (x.piece === 0) { s.responseSum += t - x.job.bornAt; s.responses += 1; }
      const skill = picks[i]![x.job.kind];
      const flat = p.mode === 'push' || p.accel === false;
      const dur = flat ? 8 : Math.max(4, 8 - Math.min(4, skill)); // experience shortens the work (colony learns · push does not keep one kind)
      busy[i] = { key, job: x.job, until: t + dur, ok: r() > failRate[x.job.kind] * (flat ? 1 : Math.max(0.4, 1 - skill * 0.1)) };
      s.budgetLeft -= dur; picks[i]![x.job.kind] += 1;
      if (p.mode === 'colony') { theta[i]![x.job.kind] = Math.max(0.5, theta[i]![x.job.kind] * 0.8); for (const k of COLONY_KINDS) if (k !== x.job.kind) theta[i]![k] = Math.min(10, theta[i]![k] + 0.15); }
      return true;
    };
    if (p.mode === 'colony') {
      for (const i of idle) {
        // response threshold: scent + kind trail over the elan's own threshold
        const open = board.filter(x => x.claimedBy === null).map(x => ({ x, smell: (scentOf(x.job, t) + trail[x.job.kind] * 0.05) / theta[i]![x.job.kind] })).filter(o => o.smell > 1).sort((a, b) => b.smell - a.smell);
        const top = open[0]; if (!top) continue;
        // recruitment: a big job found → its other pieces go on the board as recruit rows
        if (top.x.job.pieces > 1 && top.x.piece === 0 && !board.some(y => y.job.id === top.x.job.id && y.piece > 0)) {
          for (let k = 1; k < top.x.job.pieces; k++) board.push({ job: { ...top.x.job, urgency: top.x.job.urgency + 2 }, piece: k, claimedBy: null, claimedAt: -1 });
          s.recruited += top.x.job.pieces - 1;
        }
        start(i, top.x);
      }
    } else if (t % p.pushEvery === 0) {
      // push: one dispatcher, FIFO, round-robin over the idle elans · a big job is handed whole to one elan (pieces in a row)
      pushQueue.length = 0;
      const waiting = board.filter(x => x.claimedBy === null).sort((a, b) => a.job.bornAt - b.job.bornAt);
      for (const i of idle) { const x = waiting.shift(); if (!x) break; if (x.job.pieces > 1 && x.piece === 0 && !board.some(y => y.job.id === x.job.id && y.piece > 0)) for (let k = 1; k < x.job.pieces; k++) board.push({ job: x.job, piece: k, claimedBy: null, claimedAt: -1 }); start(i, x); }
    }
    for (let i = 0; i < n; i++) if (alive[i]) { s.aliveMin += 1; if (busy[i]) s.busyMin += 1; }
  }
  // specialization index: mean over elans of (the share of its top kind) · 1/3 = none · 1 = fully specialized
  const shares = picks.map(pk => { const tot = COLONY_KINDS.reduce((a, k) => a + pk[k], 0); return tot ? Math.max(...COLONY_KINDS.map(k => pk[k])) / tot : 0; }).filter(x => x > 0);
  s.specialization = Math.round((shares.reduce((a, b) => a + b, 0) / Math.max(1, shares.length)) * 100) / 100;
  return s;
}

// ── ARG self-apply with receipts (대표 20:5x S7.c decision) ────────────────────────────────────────────────────────────────
// L2 = a node whose kind is inside the verb vocabulary → the elan applies it itself · every change leaves a receipt (what · why ·
// evidence signal · before/after graph hash) · one call restores the previous version · the supervisor tick rolls back when the
// effect is bad. L3 (a kind outside the vocabulary) stays a proposal envelope. The ledger rows keep the shipped
// arg-changes.jsonl shape (at · graphId · runId · phase · change · note) so the shipped reader reads them.

export interface GraphDoc { readonly nodes: readonly { readonly id: string; readonly kind: string }[]; readonly edges: readonly { readonly from: string; readonly to: string }[] }
const stable = (g: GraphDoc): string => JSON.stringify({ nodes: [...g.nodes].sort((a, b) => a.id.localeCompare(b.id)), edges: [...g.edges].sort((a, b) => `${a.from}>${a.to}`.localeCompare(`${b.from}>${b.to}`)) });
export const graphHash = (g: GraphDoc): string => createHash('sha256').update(stable(g)).digest('hex').slice(0, 12);
/** The level a node add needs: its kind inside the verb vocabulary = L2 · outside = L3. */
export const nodeAddLevel = (kind: string, vocabulary: readonly string[]): 2 | 3 => (vocabulary.includes(kind) ? 2 : 3);

export interface ArgReceipt {
  readonly at: string; readonly graphId: string; readonly runId: string; readonly phase: 'applied' | 'rolled-back';
  readonly change: { readonly kind: string; readonly node: string; readonly by: string; readonly reason: string };
  readonly note: string; readonly what: string; readonly why: string; readonly signal: string; readonly before: string; readonly after: string;
}
export const receiptComplete = (r: ArgReceipt): boolean => [r.what, r.why, r.signal, r.before, r.after].every(x => typeof x === 'string' && x.length > 0) && r.before !== r.after;

/** A graph's version book: versions/<hash>.json · the ledger · a head pointer. */
export class ArgBook {
  private readonly stack: string[] = [];
  constructor(private readonly dir: string, private readonly graphId: string, base: GraphDoc, private readonly by: string, private readonly clock: () => string) {
    fsMkdir(pjoin(dir, 'versions'), { recursive: true });
    this.stack.push(this.store(base));
  }
  get ledgerPath(): string { return pjoin(this.dir, 'arg-changes.jsonl'); }
  private store(g: GraphDoc): string { const h = graphHash(g); fsWrite(pjoin(this.dir, 'versions', `${h}.json`), stable(g)); return h; }
  head(): string { return this.stack[this.stack.length - 1]!; }
  current(): GraphDoc { return JSON.parse(fsRead(pjoin(this.dir, 'versions', `${this.head()}.json`), 'utf8')) as GraphDoc; }
  private write(r: ArgReceipt): ArgReceipt { appendFileSync(this.ledgerPath, `${JSON.stringify(r)}\n`); return r; }
  apply(what: string, why: string, signal: string, node: string, after: GraphDoc, runId: string): ArgReceipt {
    const before = this.head(); const h = this.store(after); this.stack.push(h);
    return this.write({ at: this.clock(), graphId: this.graphId, runId, phase: 'applied', change: { kind: 'add-node', node, by: this.by, reason: why }, note: what, what, why, signal, before, after: h });
  }
  /** The one-command rollback: the previous version becomes the head again (null = nothing to undo). */
  rollback(why: string, signal: string, runId: string): ArgReceipt | null {
    if (this.stack.length < 2) return null;
    const before = this.stack.pop()!; const after = this.head();
    return this.write({ at: this.clock(), graphId: this.graphId, runId, phase: 'rolled-back', change: { kind: 'rollback', node: before, by: this.by, reason: why }, note: `restore ${after}`, what: `restore ${after}`, why, signal, before, after });
  }
  receipts(): ArgReceipt[] { return fsExists(this.ledgerPath) ? fsRead(this.ledgerPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as ArgReceipt) : []; }
}
/** The supervisor tick: success rate over the effect window before vs after · a drop beyond `minDrop` rolls the change back. */
export function effectTick(book: ArgBook, before: { ok: number; total: number }, after: { ok: number; total: number }, minDrop: number, runId: string): ArgReceipt | null {
  const rb = before.ok / Math.max(1, before.total); const ra = after.ok / Math.max(1, after.total);
  return rb - ra > minDrop ? book.rollback(`effect bad: success ${Math.round(rb * 100)}% → ${Math.round(ra * 100)}%`, `effect-window ${after.total} runs`, runId) : null;
}

// ── weight classes (대표 20:5x «체급 변신») ─────────────────────────────────────────────────────────────────────────────────
// feather = nucleus only (rides the parent's membrane) · normal = nucleus + organs · heavy = nucleus + organs + membrane (own secret
// lease · own receptors). The NUCLEUS carries what must survive a class change: identity · memory key · pack hash · secret scope
// name · signal subscriptions. Organs are worker rows that exist only while awake.
export type WeightClass = 'feather' | 'normal' | 'heavy';
export interface Nucleus { readonly id: string; readonly memoryKey: string; readonly packHash: string; readonly secretScope: string; readonly signals: readonly SignalKind[] }
export interface ElanBody { readonly cls: WeightClass; readonly nucleus: Nucleus; readonly organs: readonly string[]; readonly membrane: { readonly lease: boolean; readonly receptors: readonly SignalKind[] } | null }
export const ORGANS_OF: Readonly<Record<WeightClass, readonly string[]>> = { feather: [], normal: ['capsule', 'handlers'], heavy: ['capsule', 'handlers', 'scale-out'] };
export function growBody(nucleus: Nucleus, cls: WeightClass): ElanBody {
  return { cls, nucleus, organs: ORGANS_OF[cls], membrane: cls === 'heavy' ? { lease: true, receptors: nucleus.signals } : null };
}
/** The class a job needs: one shot = feather · multi-turn or code (a terminal ⊕ an isolated cell) = normal · risky/scale = heavy. */
export function classFor(work: WorkShape & { readonly scale?: boolean }): WeightClass {
  return work.risky || work.scale ? 'heavy' : work.multiTurn || work.writesCode ? 'normal' : 'feather';
}

// ── pack graph + skills (대표 20:5x «팩 안 자기 그래프 + 스킬 호출») ─────────────────────────────────────────────────────────
/** The skills a pack graph calls (node recipe `handler:skill-<name>` · the elan's skill driver registers one handler per installed skill) that this environment lacks → an install proposal (run nothing). */
export interface SkillInstallProposal { readonly apiVersion: 'elanous.dev/skill-install-proposal/v1'; readonly elan: string; readonly missing: readonly string[]; readonly why: string; readonly to: string }
export function skillPreflight(elan: string, graphText: string, installed: readonly string[], world: WorldModel, prefix: 'skill' | 'tool' = 'skill'): SkillInstallProposal | null {
  const wanted = [...new Set([...graphText.matchAll(new RegExp(`recipe:\\s*'?handler:${prefix}-([a-z0-9-]+)`, 'gu'))].map(m => m[1]!))];
  const missing = wanted.filter(w => !installed.includes(w));
  if (!missing.length) return null;
  const to = receptorOwner(world, 'need-resource').to;
  return { apiVersion: 'elanous.dev/skill-install-proposal/v1', elan, missing, why: `pack graph calls ${missing.join(', ')} — not installed here`, to };
}

// ── pilots (대표 «파일럿 셋도 시뮬레이션») ──────────────────────────────────────────────────────────────────────────────────
/** Guardian signature over a receipt list (sim: sha256 of the rows ⊕ the signer · the real one = the decisions signer key). */
export function signReceipts(rows: readonly unknown[], signer: string): { signer: string; digest: string } {
  return { signer, digest: createHash('sha256').update(`${signer}\n${rows.map(r => JSON.stringify(r)).join('\n')}`).digest('hex').slice(0, 16) };
}
export const verifySignature = (rows: readonly unknown[], sig: { signer: string; digest: string }): boolean => signReceipts(rows, sig.signer).digest === sig.digest;

/** A gap the move hit by hand today, as an injected event: when it is observable, whether a fallback exists inside the verb
 *  vocabulary, whether it is a secret/irreversible decision (a person's by design). */
export interface MoveGap { readonly id: string; readonly step: string; readonly what: string; readonly observable: 'pre' | 'post' | 'none'; readonly fallback: boolean; readonly decision: boolean }
export type GapOutcome = 'self-fixed-pre' | 'self-fixed-post' | 'caught-proposal' | 'crown' | 'missed';
/** The elan's rule (L2 self · L3 proposal · decisions to the crown) — the outcome follows from the event's shape only. */
export function gapOutcome(g: MoveGap): GapOutcome {
  if (g.decision) return 'crown';
  if (g.observable === 'none') return 'missed';
  if (!g.fallback) return 'caught-proposal';
  return g.observable === 'pre' ? 'self-fixed-pre' : 'self-fixed-post';
}
