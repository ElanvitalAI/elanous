// kit/elan-organ/live — a `level: live` organ really starts its task Elans (ELAN-ORGAN-LIVE-STARTELAN · 0.4.5 P0 · 대표 12-04 «부서
//엘란은 하나의 러너 안의 역할이 아니라 진짜 엘란 — 자기 임대 · 몸 · 기억 · 두뇌»).
//
// S: the organ engine (#42288) decides formation · captain · split · reap · dissolve, and the 12-03 경동기획 demo showed it — but the
//    department Elans were roles inside one runner: no startElan life (own lease · body · memory · brain), no door, no death.
// C: a live organ had nothing that turns a `split` into a running Elan, watches it end or die, gives its lease back and starts the
//    next one — so «one Elan dies → the organ heals» and «each department thinks with its own brain» could not happen.
// Q: one driver, shared by every live organ (no per-organ TS), that runs the tick, opens each slot's Elan through THE assignment
//    door (#42280) with its own workdir body (#42305) and its own brain (uses.yaml grades), in parallel, and feeds what happened back
//    into the next tick?
// A: `driveLiveOrgan(input, deps)`: tick (runOrganTick) → the tick's `assign` port = the door: brain (brain.ts) → `deps.door.open`
//    (live: assignWork · the fleet backend = startElan) → the Elan handle is kept by lease; the door call returns at once, so N
//    splits = N Elans running together. Between ticks the driver waits for the first Elan to end (or the tick period): done → its
//    units leave the source · failed → the slot's stage failed (units back to the board) · died (the handle threw) → the slot is
//    down → the doctor reaps → the driver releases that lease on the door ledger (`deps.door.release`) → the tick re-splits onto a
//    NEW Elan. Every step is an organ-event@1 line (events.ts) on `deps.emit`; the Elans' artifact envelopes are collected by role
//    for the captain (aggregate@1).
//
// 세 얼굴: 관측 = organ-event@1 lines (events-g<n>.jsonl) ⊕ the organ channel ⊕ the door's lease rows / 판단 근거 = organ.yaml ⊕ the
//          Elan ends ⊕ uses.yaml grades / 수복과 인계 = a dead Elan's lease is released and its units re-split (reap · resplit) · a brain
//          that fits nothing = no body (the tick records the missing organ) · a door refusal = the same.
import type { OrganMemoryNote, OrganMove, OrganNeed, OrganTickDeps, OrganTickResult } from './tick.js';
import type { OrganSpec } from './spec.js';
import { taskMemberFor } from './spec.js';
import type { ElanBrain } from './brain.js';
import { elanEvents, organEvents, type ElanFact, type OrganEventLine } from './events.js';
import { aggregateEvents, type AggregateResult, type AggregateSpec } from './aggregate-package.js';
import type { ArtifactEnvelope } from './artifact.js';

/** One work unit the live organ forms on (the source of a live organ is the caller's list — an RFP's department units …). */
export interface LiveUnit { readonly id: string; readonly role?: string; readonly goal: string; readonly files?: readonly string[] }

/** An artifact a department Elan produced (elanous/elan-artifact@1 envelope). */
export type LiveArtifact = ArtifactEnvelope;
export interface LiveElanEnd { readonly verdict: 'done' | 'failed'; readonly reason: string; readonly artifacts: readonly LiveArtifact[] }
export interface LiveElanRequest {
  readonly organ: string; readonly lease: string; readonly role: string; readonly template: string;
  readonly brain: ElanBrain; readonly units: readonly LiveUnit[]; readonly goal: string;
}
/** A started Elan: its instance id and the promise of its end (a rejection = the Elan died). */
export interface LiveElanHandle { readonly elan: string; readonly done: Promise<LiveElanEnd>; stop?(reason: string): void }

export interface LiveOrganDeps {
  /** The one assignment door: lease the need on the door's ledger and open the body by running `start` (live = assignWork ·
   *  backend fleet). Answers the body id or a refusal. */
  readonly door: {
    open(need: OrganNeed, brain: ElanBrain, start: () => Promise<LiveElanHandle | { readonly refused: string }>): Promise<{ readonly body: string; readonly handle: LiveElanHandle } | { readonly refused: string }>;
    /** Give the lease back (a reaped / dissolved slot) — the door's ledger row is closed. */
    release(organ: string, lease: string): void;
  };
  /** startElan (src/loop-agent/v5/elan-life.ts) for this template with this brain and this lease's own workdir body. */
  start(req: LiveElanRequest): Promise<LiveElanHandle | { readonly refused: string }>;
  /** The brain of a need (brain.ts elanBrain over the member's / template's declaration). */
  brainOf(need: OrganNeed): ElanBrain | { readonly refused: string };
  /** One organ tick with its writes (store.ts runOrganTick · sims may pass organTick over an in-memory state). */
  tick(facts: import('./tick.js').OrganFacts, now: Date, deps: OrganTickDeps): Promise<OrganTickResult>;
  /** Resident members by role (convener · doctor) — the driver IS the convener of a live organ it was asked to run. */
  readonly residents?: () => Readonly<Record<string, 'up' | 'down'>>;
  readonly decide?: OrganTickDeps['decide'];
  /** aggregate@1 — the captain merges and checks the parts (live = aggregate.ts runAggregate · graph runner · Jev decide). */
  aggregate?(input: { readonly spec: AggregateSpec; readonly parts: Record<string, ArtifactEnvelope[]>; readonly prior?: AggregateResult; readonly runId: string }): Promise<AggregateResult>;
  emit(line: OrganEventLine): void;
  now(): Date;
  /** Wait at most ms (the tick period) — resolves early when an Elan ends. */
  sleep(ms: number): Promise<void>;
  log?(event: string, data: Record<string, unknown>): void;
}

export interface LiveOrganInput {
  readonly spec: OrganSpec;
  readonly units: readonly LiveUnit[];
  /** Ticks at most (a live organ also ends on its own wall / idle budget). */
  readonly maxTicks: number;
  /** Tick period while Elans run. */
  readonly tickEveryMs: number;
}

export interface LiveOrganResult {
  readonly dissolved: boolean;
  readonly note: OrganMemoryNote | null;
  readonly ticks: number;
  /** role → the artifacts its Elans produced (latest last) — the captain's aggregation input. */
  readonly outputs: Readonly<Record<string, readonly LiveArtifact[]>>;
  /** lease → the Elans that held it, in order (a dead Elan's lease is released · the re-split gets a new lease). */
  readonly elans: ReadonlyArray<{ readonly lease: string; readonly role: string; readonly elan: string; readonly brain: ElanBrain; readonly end: 'done' | 'failed' | 'died' | 'running' }>;
  readonly released: readonly string[];
  readonly events: readonly OrganEventLine[];
  readonly moves: readonly OrganMove[];
  /** Every aggregate@1 round of the captain (the last = the package verdict) — [] = the organ declares no aggregate. */
  readonly aggregates: readonly AggregateResult[];
}

interface Running { lease: string; role: string; elan: string; brain: ElanBrain; units: string[]; handle: LiveElanHandle; settled: null | { end: LiveElanEnd } | { died: string } }

/** Drive one live organ from its unit list to dissolution (or maxTicks). */
export async function driveLiveOrgan(input: LiveOrganInput, deps: LiveOrganDeps): Promise<LiveOrganResult> {
  const { spec } = input;
  const units: LiveUnit[] = [...input.units];
  const unitById = new Map(units.map(u => [u.id, u]));
  const aggregates: AggregateResult[] = []; let packaged = !spec.package || !deps.aggregate;
  const since = deps.now().toISOString();
  const done = new Set<string>();
  const running = new Map<string, Running>();
  const history: { lease: string; role: string; elan: string; brain: ElanBrain; end: 'done' | 'failed' | 'died' | 'running' }[] = [];
  const outputs: Record<string, LiveArtifact[]> = {};
  const released: string[] = [];
  const events: OrganEventLine[] = []; const allMoves: OrganMove[] = [];
  let seq = 0; let gen = 0;
  let wake: (() => void) | null = null;
  const emit = (lines: readonly OrganEventLine[]): void => { for (const l of lines) { events.push(l); deps.emit(l); } seq = lines.at(-1)?.seq ?? seq; };
  const factsQueue: ElanFact[] = [];

  const assign = async (need: OrganNeed): Promise<string | null> => {
    const brain = deps.brainOf(need);
    if ('refused' in brain) {
      deps.log?.('elan.organ.brain-refused', { organ: spec.id, lease: need.lease, why: brain.refused });
      factsQueue.push({ kind: 'refused', slot: need.lease, role: need.role ?? taskMemberFor(spec, null).role, by: 'brain', why: brain.refused });
      return null;
    }
    const units = (need.units ?? []).map(id => unitById.get(id) ?? { id, goal: id });
    const role = need.role ?? taskMemberFor(spec, null).role;
    const template = need.template ?? taskMemberFor(spec, role).template!;
    const goal = units.length === 1 ? units[0]!.goal : `${spec.goal} — ${units.map(u => u.goal).join(' · ')}`;
    const opened = await deps.door.open(need, brain, () => deps.start({ organ: spec.id, lease: need.lease, role, template, brain, units, goal }));
    if ('refused' in opened) {
      deps.log?.('elan.organ.door-refused', { organ: spec.id, lease: need.lease, why: opened.refused });
      // the reason is an organ event too (12-04 real run: the promo door refused six times and only the debug log knew why)
      factsQueue.push({ kind: 'refused', slot: need.lease, role, by: 'door', why: opened.refused });
      return null;
    }
    const r: Running = { lease: need.lease, role, elan: opened.handle.elan, brain, units: units.map(u => u.id), handle: opened.handle, settled: null };
    running.set(need.lease, r);
    history.push({ lease: need.lease, role, elan: r.elan, brain, end: 'running' });
    factsQueue.push({ kind: 'started', slot: need.lease, elan: r.elan, role, units: r.units, brain: { route: brain.route, family: brain.family, channel: brain.channel, model: brain.model } });
    opened.handle.done.then(end => { r.settled = { end }; }, (e: unknown) => { r.settled = { died: e instanceof Error ? e.message : String(e) }; }).finally(() => wake?.());
    return opened.body;
  };

  let ticks = 0; let note: OrganMemoryNote | null = null;
  while (ticks < input.maxTicks) {
    ticks += 1;
    const now = deps.now();
    // ── what the Elans did since the last tick ──
    const members: Record<string, 'up' | 'down'> = { convener: 'up', ...(spec.members.some(m => m.role === 'doctor') ? { doctor: 'up' } : {}), ...(deps.residents?.() ?? {}) };
    const stages: Record<string, 'done' | 'failed'> = {};
    for (const r of [...running.values()]) {
      if (!r.settled) continue;
      running.delete(r.lease);
      // the Elan ended (done · failed · died): its lease row goes back to the door at once — a re-split takes a NEW lease
      if (!released.includes(r.lease)) { deps.door.release(spec.id, r.lease); released.push(r.lease); }
      const h = history.find(x => x.lease === r.lease && x.elan === r.elan)!;
      if ('died' in r.settled) {
        members[r.lease] = 'down'; h.end = 'died';
        factsQueue.push({ kind: 'ended', slot: r.lease, elan: r.elan, role: r.role, units: r.units, verdict: 'died', reason: r.settled.died });
        continue;
      }
      const end = r.settled.end;
      h.end = end.verdict;
      for (const raw of end.artifacts) {
        // the organ names who produced it (the Elan does not know its organ role) — the captain's parts are keyed by role
        const a: LiveArtifact = { ...raw, producedBy: { ...raw.producedBy, elan: r.elan, role: r.role } };
        (outputs[r.role] ??= []).push(a);
        factsQueue.push({ kind: 'artifact', slot: r.lease, role: r.role, node: r.units[0] ?? r.lease, artifact: a });
      }
      factsQueue.push({ kind: 'ended', slot: r.lease, elan: r.elan, role: r.role, units: r.units, verdict: end.verdict, reason: end.reason });
      if (end.verdict === 'done') for (const u of r.units) done.add(u);
      else stages[r.lease] = 'failed';
    }
    // ── aggregate@1: every unit done and no Elan running → the captain merges · checks · decides (a reassign = one rework unit) ──
    if (!packaged && !running.size && units.every(u => done.has(u.id))) {
      const prior = aggregates.at(-1);
      // the latest artifact of an id wins (a rework replaces the part it fixed)
      const parts = Object.fromEntries(Object.entries(outputs).map(([role, list]) => [role, [...list].reverse()]));
      const a = await deps.aggregate!({ spec: spec.package!, parts, ...(prior ? { prior } : {}), runId: `${spec.id}-g${gen}-aggregate-${aggregates.length + 1}` });
      aggregates.push(a);
      emit(aggregateEvents(a, { organ: spec.id, gen, at: now.toISOString(), seq0: seq }) as unknown as OrganEventLine[]);
      allMoves.push(...a.moves.map(m => ({ kind: m.kind as OrganMove['kind'], by: 'captain', why: m.why, ...(m.units ? { units: m.units } : {}), shadow: false })));
      if (a.outcome === 'reassign' && a.reassign) {
        const role = a.reassign.role;
        const base = units.find(u => u.role === role);
        const fix: LiveUnit = { id: `${role}-fix-${aggregates.length}`, role, goal: `${base?.goal ?? role} — rework: ${a.reassign.note}` };
        units.push(fix); unitById.set(fix.id, fix);
      } else {
        packaged = true;
        if (a.outcome === 'ask-owner' || a.outcome === 'missing') emit([{ v: 1, seq: seq + 1, at: now.toISOString(), organ: spec.id, gen, type: 'human.needed',
          node: spec.package!.package.id, ask: a.outcome === 'missing' ? `missing part(s): ${(a.missing ?? []).join(', ')}` : `${a.conflict?.check ?? 'package'}: ${a.conflict?.why ?? 'owner judgment'}` }]);
      }
    }
    const pending = units.filter(u => !done.has(u.id)).map(u => ({ id: u.id, since, ...(u.files ? { files: [...u.files] } : {}), ...(u.role ? { role: u.role } : {}) }));
    const res = await deps.tick({ pending, members, stages, hands: null }, now, { assign, ...(deps.decide ? { decide: deps.decide } : {}) });
    allMoves.push(...res.moves);
    const g = res.note?.generation ?? res.state.generation;
    if (g !== gen) { gen = g; seq = 0; }
    const at = now.toISOString();
    // a reaped slot's lease goes back to the door (the re-split took a new lease)
    for (const m of res.moves) if ((m.kind === 'reap' || m.kind === 'dissolve') && m.slot && !released.includes(m.slot)) { deps.door.release(spec.id, m.slot); released.push(m.slot); }
    // elan facts are written after the moves that caused them (split → started) — the started facts of this tick follow its moves
    const slotRole = (slot: string): string | null => history.find(h => h.lease === slot)?.role ?? res.state.slots.find(s => s.id === slot)?.role ?? null;
    const slotElan = (slot: string): string | null => [...history].reverse().find(h => h.lease === slot)?.elan ?? null;
    const ended = factsQueue.filter(f => f.kind !== 'started'); const started = factsQueue.filter(f => f.kind === 'started');
    factsQueue.length = 0;
    emit(elanEvents(ended, { spec, gen, at, seq0: seq }));
    emit(organEvents(res.moves, { spec, gen, at, seq0: seq, slotRole, slotElan, units }));
    emit(elanEvents(started, { spec, gen, at, seq0: seq }));
    if (res.note) {
      note = res.note;
      for (const [lease] of running) if (!released.includes(lease)) { deps.door.release(spec.id, lease); released.push(lease); }
      emit(elanEvents([{ kind: 'memory', note: res.note, artifacts: Object.values(outputs).reduce((n, a) => n + a.length, 0), humanTouches: 0 }], { spec, gen, at, seq0: seq }));
      break;
    }
    if (res.state.phase === 'dormant' && !running.size && !res.moves.length) break;
    if (running.size && ![...running.values()].some(r => r.settled)) await new Promise<void>(resolveWait => { wake = resolveWait; void deps.sleep(input.tickEveryMs).then(resolveWait); });
    wake = null;
  }
  return { dissolved: note !== null, note, ticks, outputs, elans: history, released, events, moves: allMoves, aggregates };
}
