// kit/elan-organ/tick — one organ tick (ELAN-ORGANS · 대표 12-04 00:2x «세포가 뭉쳐서 기관» · 00:4x «TA 7동사 · 스케일아웃 · 신호 체계 ·
// 캡틴 엘란»). Pure except the injected `decide` port (a closed choice — Jev via kit/elan-resident elanDecide in live use).
//
// S: a refused-PR surge, a release, one cell end to end each need several Elans at once — a resident that convenes, task Elans
//    that split the work, a doctor that reaps a dead member — and today each Elan runs alone.
// C: nobody holds «this group, for this goal, until done»: no shared board of who owns which unit, no captain who owns the
//    KPI, no channel the members speak on, no rule for a member that dies, a hand two groups want, or a budget that runs out.
// Q: one engine every organ.yaml runs, deterministic, that forms on its rule, splits, heals, arbitrates, decides through a
//    closed choice, dissolves, and keeps what it learned?
// A: `organTick(spec, prev, facts, board, now, deps)` → next state ⊕ moves ⊕ contract verdict ⊕ memory note on dissolution.
//    dormant → (units in window ≥ units_at_least ∧ convener up) form: convene · open the organ channel · elect a captain ·
//    active: units leave when the source stops listing them · a down slot is reaped (doctor) and its units re-split · a slot
//    walks the verbs (collect → research → make → verify → remember) one stage per reported result · unassigned units are
//    split by hot-file lanes (worker/fleet-batch hotFileLanes — units sharing a file ride one slot) onto new task Elans while
//    slots ≤ max ∧ runs < budget · hands come from one shared board (the lower priority number takes a free hand first ·
//    never two claims on one hand) · budget out with work left = the captain's closed choice (extend is `paid` → fenced) ·
//    idle: observe progress without stopping; dissolve: all done | budget | wall → release hands · close the channel · memory note.
//    Shadow level = every move carries `shadow: true` (decided and recorded, nothing launched).
//
// 세 얼굴: 관측 = moves (signals on the organ channel) ⊕ `line` ⊕ `eln elan organs` / 판단 근거 = organ.yaml (every number a
//          $policies ref) ⊕ facts / 수복과 인계 = the inherited Elan intelligence contract (kit/elan-resident evaluateContract):
//          every breached organ KPI ends in an action or a missing-organ row with the reason · a verb with no unit = a missing
//          organ row (gap cell ELAN-VERB-<VERB>).
import { evaluateContract, valueReading, unobservable, type ContractKpi, type ContractRecord, type ContractVerdict } from '../elan-resident/contract.js';
import type { ElanDecision, ElanDecisionInput } from '../elan-resident/decide.js';
import { loadOrganRetryPolicy, type OrganRetryPolicy } from './retry.js';
import { retryDecline } from './retry-not-silence.js';
import { waitsForBrain } from './blocked-route.js';
import { hotFileLanes } from '../../worker/fleet-batch.js';
import { doctorOf, handRoleOf, taskMemberFor, taskRoleOf, taskRolesOf, verbVia, type OrganSpec } from './spec.js';

export type MemberStatus = 'up' | 'down';

export interface OrganGenerationOwner {
  readonly pid: number;
  readonly host: string;
  readonly start?: string;
  readonly runId: string;
}

export interface OrganFacts {
  /** The live source already applied its surge/aged-fail/body-shift admission policy. */
  readonly sourceFormation?: string;
  readonly generationOwner?: OrganGenerationOwner;
  /** Snapshot accompanying the land-stage formation source, including unknown values. */
  readonly landStage?: import('./sources.js').LandStageObservation;
  readonly liveUnits?: readonly import('./live.js').LiveUnit[];
  /** Units the source lists as still open (a refused PR …). null = the source could not be read this tick. */
  readonly pending: ReadonlyArray<{ readonly id: string; readonly since: string; readonly files?: readonly string[]; readonly role?: string;
    /** TC-STALE-PRESCRIPTION-CLOSE: the cell's landed PR (evidence line · kit/elan-organ/cell-landed) — yellow only on its judge receipt */
    readonly landed?: number }> | null;
  /** Why `pending` is null (the source's own words). */
  readonly unreadable?: string;
  /** Member status by key: a resident by its role (`convener` · `doctor`), a task Elan by its slot id. Absent resident =
   *  unobserved (never counted up) · absent slot = up (shadow: planned). */
  readonly members: Readonly<Record<string, MemberStatus>>;
  /** Brain headroom 0..1 by the same keys (captain election inside the task role). */
  readonly headroom?: Readonly<Record<string, number>>;
  /** Completed outside the board lock, keyed by slot in the fenced generation. */
  readonly workResults?: Readonly<Record<string, import('./graph.js').OrganWorkResult>>;
  /** The result of each slot's current verb stage this tick. */
  readonly stages?: Readonly<Record<string, 'done' | 'failed'>>;
  readonly failureReasons?: Readonly<Record<string, string>>;
  /** Slots whose server turned them away before any work (worker/launch-door): their units go to another server now, or wait for a full one. */
  readonly turnedAway?: Readonly<Record<string, 'elsewhere' | 'later'>>;
  /** Free hand ids the worker census lists (null = census not read — slots do not wait for a hand). */
  readonly hands: readonly string[] | null;
  /** Body liveness by body id (`<kind>:<id>`) — a bound body reported down is replaced through the assignment door. */
  readonly bodies?: Readonly<Record<string, MemberStatus>>;
  /** Explicit host observations and placements, keyed by resident role or body id. Missing hosts are unobserved, not down. */
  readonly hosts?: Readonly<Record<string, MemberStatus>>;
  readonly placement?: Readonly<Record<string, string>>;
  /** A person ends the run: nothing more is started, the members that run are stopped, and the organ dissolves with this reason. */
  readonly stop?: string;
}

export interface HandBoard {
  /** hand id → who holds it. */
  claims: Record<string, { organ: string; slot: string; priority: number; at: string }>;
  /** organ → its open request (hands it still wants). */
  requests: Record<string, { priority: number; wants: number; at: string }>;
}
export const emptyBoard = (): HandBoard => ({ claims: {}, requests: {} });

export interface OrganSlot {
  readonly id: string;
  units: string[];
  readonly lane: string;
  /** The task member role (department lane) of this slot — absent in a state written before roles = the first task member. */
  readonly role?: string;
  /** index into spec.verbs of the stage it runs now. */
  verb: number;
  status: 'running' | 'down' | 'done' | 'failed';
  hand: string | null;
  readonly launchedAt: string;
  /** The body the assignment door bound to this slot's lease (`<kind>:<id>` · null = none bound — shadow without a door). The
   *  lease (= the slot id) outlives a body: a dead body is replaced on the same lease. */
  body?: string | null;
  bodies?: string[];
  /** The work graph run of this slot (graph.ts runOrganWork) — set once it ran. */
  run?: { runId: string; outcome: string; edits: number; supervisor: string } | null;
}
export interface OrganUnit { done: boolean; slot: string | null; files: string[]; everSplit: boolean; role?: string; retry?: { failures: number; reason: string; nextAt: string; blocked: boolean; notification?: string; /** the last server turned it away before any work */ turnedAway?: true } }
export interface OrganCaptain { readonly role: string; readonly key: string }
export interface OrganChannel { readonly name: string; readonly topics: readonly string[]; readonly subscribers: readonly string[]; signals: number }

export interface OrganState {
  schema: 1;
  organ: string;
  phase: 'dormant' | 'active';
  generation: number;
  formedAt: string | null;
  lastProgressAt: string | null;
  lastTickAt: string | null;
  generationOwner?: OrganGenerationOwner;
  lastEmptyGeneration?: number;
  stoppingReason?: string;
  stoppingSince?: string;
  runsUsed: number;
  slotSeq: number;
  slots: OrganSlot[];
  units: Record<string, OrganUnit>;
  liveUnits?: readonly import('./live.js').LiveUnit[];
  captain: OrganCaptain | null;
  channel: OrganChannel | null;
  stats: { resplits: number; handWaits: number; reelections: number; captains: string[]; membersDown: string[]; verbsRun: Record<string, number> };
  lastLine: string;
}
export const dormantState = (organ: string): OrganState => ({
  schema: 1, organ, phase: 'dormant', generation: 0, formedAt: null, lastProgressAt: null, lastTickAt: null, runsUsed: 0, slotSeq: 0, slots: [], units: {}, liveUnits: [],
  captain: null, channel: null, stats: { resplits: 0, handWaits: 0, reelections: 0, captains: [], membersDown: [], verbsRun: {} }, lastLine: 'dormant',
});

export type OrganMoveKind = 'convene' | 'open-channel' | 'elect' | 'split' | 'resplit' | 'reap' | 'bind' | 'rebind' | 'stage' | 'claim-hand' | 'hand-wait'
  | 'unit.retry-deferred' | 'unit.blocked' | 'progress-check' | 'stop' | 'kill'
  | 'release-hand' | 'decide' | 'dissolve' | 'close-channel' | 'run' | 'arg-edit' | 'supervisor-fallback'
  /** aggregate@1 — the captain's package moves (aggregate.ts) */
  | import('./aggregate-package.js').AggregateMoveKind;
export interface OrganMove {
  readonly kind: OrganMoveKind;
  /** the member that acts (a role ⊕ key). */
  readonly by: string;
  readonly slot?: string;
  readonly units?: readonly string[];
  readonly hand?: string;
  readonly body?: string;
  readonly verb?: string;
  readonly why: string;
  readonly shadow: boolean;
}

export interface OrganMemoryNote {
  readonly at: string;
  readonly organ: string;
  readonly generation: number;
  readonly formedAt: string;
  readonly reason: string;
  readonly unitsDone: readonly string[];
  readonly unitsLeft: readonly string[];
  readonly taskElans: number;
  readonly resplits: number;
  readonly handWaits: number;
  readonly reelections: number;
  readonly captains: readonly string[];
  readonly membersDown: readonly string[];
  readonly verbsRun: Readonly<Record<string, number>>;
  readonly signals: number;
  readonly lesson: string;
}

export interface OrganTickDeps {
  /** Refuse to adopt an in-flight generation when claiming work under the board lock. */
  readonly triggerWork?: boolean;
  readonly retryPolicy?: OrganRetryPolicy;
  /** The one assignment door (WORKER-UNIFY-ONE-DOOR): the organ asks for a body by NEED (isolation · verbs · the lease), never by
   *  body kind — the door picks subagent · child harness · Pod · hand tab · resident. Answers a body id or null (none fits). */
  /** A body · null (no body · the run is spent) · `{wait}` (the world host is busy now — no run spent, the units wait). */
  assign?(need: OrganNeed): string | null | { readonly wait: string } | Promise<string | null | { readonly wait: string }>;
  /** The captain's closed choice (kit/elan-resident elanDecide in live use · scripted in sims). Absent = the rule. */
  decide?(input: ElanDecisionInput): Promise<ElanDecision>;
  /** The live driver's reason the package is not delivered (card refused · no answer · stop) — an all-done dissolve says it instead
   *  of «goal met». Absent = nothing withheld. */
  readonly undelivered?: string;
}

/** What the organ asks the assignment door for — a need, never a body kind. */
export interface OrganNeed {
  readonly organ: string;
  readonly lease: string;
  readonly isolation: string;
  readonly verbs: readonly string[];
  readonly exclude: readonly string[];
  /** The task member (department lane) · its Elan template · its declared brain (grade or route id · null = the template's). */
  readonly role?: string;
  readonly template?: string;
  readonly brain?: string | null;
  readonly units?: readonly string[];
}

export interface OrganTickResult {
  readonly state: OrganState;
  readonly board: HandBoard;
  readonly moves: readonly OrganMove[];
  readonly contract: ContractVerdict | null;
  /** missing-organ rows beyond the KPI contract (a verb with no unit). */
  readonly missing: ReadonlyArray<{ readonly kpi: string; readonly organ: string; readonly why: string }>;
  readonly decisions: readonly ElanDecision[];
  readonly note: OrganMemoryNote | null;
  readonly line: string;
}

const MIN_MS = 60_000; // not-policy: unit conversion
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A stale slot heartbeat cannot overrule a confirmed body/host loss. */
const slotUp = (s: OrganSlot, facts: OrganFacts): boolean =>
  s.status === 'running' && facts.members[s.id] !== 'down' &&
  !(s.body && facts.bodies?.[s.body] === 'down') &&
  !(s.body && facts.hosts?.[facts.placement?.[s.body] ?? ''] === 'down');

/** The captain: first role in `captain.order` with an up member · the task role = its running slot with the most headroom. */
export function electCaptain(spec: OrganSpec, slots: readonly OrganSlot[], facts: OrganFacts): OrganCaptain | null {
  const first = taskRoleOf(spec).role;
  for (const role of spec.captain.order) {
    if (taskRolesOf(spec).some(m => m.role === role)) {
      const up = slots.filter(s => slotUp(s, facts) && (s.role ?? first) === role)
        .sort((a, b) => (facts.headroom?.[b.id] ?? 0) - (facts.headroom?.[a.id] ?? 0) || a.id.localeCompare(b.id));
      if (up[0]) return { role, key: up[0].id };
      continue;
    }
    if (facts.members[role] === 'up') return { role, key: role };
  }
  return null;
}
const captainUp = (c: OrganCaptain | null, slots: readonly OrganSlot[], facts: OrganFacts): boolean =>
  !!c && (slots.some(s => s.id === c.key) ? slotUp(slots.find(s => s.id === c.key)!, facts) : facts.members[c.key] === 'up');
const who = (c: OrganCaptain | null): string => (c ? `${c.role}:${c.key}` : 'organ');

export async function organTick(spec: OrganSpec, prev: OrganState | null, facts: OrganFacts, boardIn: HandBoard, now: Date, deps: OrganTickDeps = {}): Promise<OrganTickResult> {
  if ('work' in deps) throw new Error('Organ work must run outside the tick');
  // Confirmed host failures override stale heartbeats; unknown hosts remain unobserved.
  const members = { ...facts.members }; const bodies = { ...facts.bodies };
  for (const [key, host] of Object.entries(facts.placement ?? {})) {
    if (facts.hosts?.[host] !== 'down') continue;
    if (spec.members.some(m => m.kind === 'resident' && m.role === key)) members[key] = 'down';
    else bodies[key] = 'down';
  }
  facts = { ...facts, members, bodies };
  const st = clone(prev ?? dormantState(spec.id));
  const board = clone(boardIn);
  const nowIso = now.toISOString(); const nowMs = now.getTime();
  const shadow = spec.level !== 'live';
  const moves: OrganMove[] = []; const missing: { kpi: string; organ: string; why: string }[] = []; const decisions: ElanDecision[] = [];
  const declined: Record<string, string> = {};
  const mv = (m: Omit<OrganMove, 'shadow'>): void => { moves.push({ ...m, shadow }); if (st.channel) st.channel.signals += 1; };
  const doctor = doctorOf(spec); const handRole = handRoleOf(spec);
  const backlogKpi = spec.contract.kpis[0]?.name ?? 'organ_backlog';
  st.lastTickAt = nowIso;
  const idleMin = Math.min(spec.budget.wallMin, Math.max(0, spec.dissolve.idleMin));
  const finish = (contract: ContractVerdict | null, note: OrganMemoryNote | null, line: string): OrganTickResult => {
    // The YAML idle threshold asks for evidence, never permission to stop a worker.
    if (spec.level !== 'off' && st.phase === 'active' && !st.stoppingReason && st.lastProgressAt &&
        nowMs - Date.parse(st.lastProgressAt) >= idleMin * MIN_MS) {
      const left = Object.entries(st.units).filter(([, u]) => !u.done).map(([id]) => id);
      const why = `Progress check: idle >= ${idleMin}m; last progress ${st.lastProgressAt}; ` +
        `${left.length} unit(s) pending; ${st.slots.filter(s => s.status === 'running').length} task Elan(s) running; ` +
        `source ${facts.pending === null ? 'unreadable' : 'observed'}; supervisor ${spec.supervisor.ref}`;
      mv({ kind: 'progress-check', by: who(st.captain), units: left, why });
      line += ` · ${why}`;
    }
    st.lastLine = line;
    return { state: st, board, moves, contract, missing, decisions, note, line };
  };

  const electIfDown = (): void => {
    if (!captainUp(st.captain, st.slots, facts)) {
      const was = st.captain;
      st.captain = electCaptain(spec, st.slots, facts);
      if (st.captain) {
        if (was) st.stats.reelections += 1;
        st.stats.captains.push(who(st.captain));
        mv({ kind: 'elect', by: who(st.captain), why: was ? `captain ${who(was)} down → ${who(st.captain)} (order ${spec.captain.order.join(' → ')})` : `first up in ${spec.captain.order.join(' → ')}` });
      }
    }
  };

  if (spec.level === 'off') return finish(null, null, 'off');
  if (facts.pending === null) {
    // Source outages freeze work, not leadership recovery from independent host facts.
    if (st.phase === 'active') electIfDown();
    const why = `source ${spec.form.source} unreadable this tick${facts.unreadable ? `: ${facts.unreadable}` : ''}`;
    const contract = evaluateContract(spec.contract, { kpis: spec.contract.kpis.map(k => ({ ...k, reading: unobservable(why) })), acts: [], available: new Set(), declined: {}, brainMissing: [], excluded: {} });
    return finish(st.phase === 'active' ? contract : null, null, `${st.phase} · ${why} — ${moves.length ? 'captain recovered; work paused' : 'no move'}`);
  }
  const windowFrom = nowMs - spec.form.windowMin * MIN_MS;
  // Seat cells are an open backlog already bounded by the source's board window.
  // Their assignment timestamp measures waiting time, not a recent arrival: dropping
  // old cells here prevents the organ from ever observing their completion.
  const inWindow = spec.form.source.startsWith('seat-cells:')
    ? facts.pending
    : facts.pending.filter(u => Date.parse(u.since) >= windowFrom);

  const formationScope = spec.form.source.startsWith('seat-cells:') ? 'seat-cells snapshot' : `${spec.form.windowMin}m`;
  // ── formation ──
  if (st.phase === 'dormant') {
    if (facts.stop) return finish(null, null, `dormant · ${facts.stop}`);
    if (!inWindow.length || (!facts.sourceFormation && inWindow.length < spec.form.unitsAtLeast)) return finish(null, null, `dormant · ${inWindow.length} unit(s) in ${formationScope} < ${spec.form.unitsAtLeast}`);
    const conv = facts.members.convener;
    if (conv !== 'up') {
      const why = `formation rule fired (${inWindow.length} units) but the convener is ${conv ?? 'unobserved'}`;
      missing.push({ kpi: backlogKpi, organ: 'convene', why });
      return finish(null, null, `dormant · ${why}`);
    }
    const gen = st.generation + 1;
    Object.assign(st, dormantState(spec.id), { phase: 'active', generation: gen, formedAt: nowIso, lastProgressAt: nowIso, lastTickAt: nowIso });
    delete st.stoppingReason;
    delete st.stoppingSince;
    st.channel = { name: `organ.${spec.id}.g${gen}`, topics: [...spec.signals.topics], subscribers: [...spec.signals.subscribers], signals: 0 };
    mv({ kind: 'convene', by: 'convener', units: inWindow.map(u => u.id), why: facts.sourceFormation ?? `${inWindow.length} units in ${formationScope} ≥ ${spec.form.unitsAtLeast}` });
    mv({ kind: 'open-channel', by: 'convener', why: `${st.channel.name} · topics ${st.channel.topics.length} · subscribers ${st.channel.subscribers.join(',')}` });
    for (const u of inWindow) st.units[u.id] = { done: false, slot: null, files: [...(u.files ?? [])], everSplit: false, ...(u.role ? { role: u.role } : {}) };
    for (const v of spec.verbs) if (!v.call) missing.push({ kpi: backlogKpi, organ: `verb:${v.verb}`, why: `${verbVia(v)} — the task Elans cannot run this step` });
  } else {
    for (const u of inWindow) if (!st.units[u.id]) st.units[u.id] = { done: false, slot: null, files: [...(u.files ?? [])], everSplit: false, ...(u.role ? { role: u.role } : {}) };
  }

  if (facts.liveUnits) st.liveUnits = clone(facts.liveUnits);
  if (facts.stop) st.stoppingReason ??= facts.stop;

  // ── units the source no longer lists are done ──
  const open = new Set(facts.pending.map(u => u.id));
  // A part that an earlier version stopped for want of a brain waits like any other.
  for (const u of Object.values(st.units)) if (u.retry?.blocked && !u.retry.notification && waitsForBrain(u.retry.reason)) u.retry.blocked = false;
  for (const [id, u] of Object.entries(st.units)) if (!u.done && !open.has(id)) { u.done = true; delete u.retry; st.lastProgressAt = nowIso; }

  // ── members: slots down → reaped · units back · residents down noted ──
  let downNow = 0;
  for (const role of ['convener', ...(doctor ? [doctor.role] : [])]) if (facts.members[role] === 'down') { downNow += 1; if (!st.stats.membersDown.includes(role)) st.stats.membersDown.push(role); }
  const releaseHand = (s: OrganSlot, why: string): void => {
    if (!s.hand) return;
    if (board.claims[s.hand]?.organ === spec.id) delete board.claims[s.hand];
    mv({ kind: 'release-hand', by: who(st.captain), slot: s.id, hand: s.hand, why });
    s.hand = null;
  };
  const recordFailure = (s: OrganSlot, reason: string): void => {
    for (const id of s.units) if (!st.units[id]!.done) {
      const unit = st.units[id]!; unit.slot = null;
      const previous = unit.retry;
      const policy = deps.retryPolicy ?? loadOrganRetryPolicy();
      const away = facts.turnedAway?.[s.id];
      if (away) { // the server said no, not the unit: no failure is counted and nobody is asked (12-26..28: 37 decision cards for servers without an account)
        unit.retry = { failures: previous?.failures ?? 0, reason, nextAt: new Date(Math.min(8.64e15, nowMs + (away === 'later' ? policy.backoffSeconds * 1000 : 0))).toISOString(), blocked: false, turnedAway: true };
        mv({ kind: 'unit.retry-deferred', by: who(st.captain), units: [id], slot: s.id, why: reason });
        continue;
      }
      if (waitsForBrain(reason)) { // no failure of the part: it is asked again later, within the runs and the time of this organ
        unit.retry = { failures: previous?.failures ?? 0, reason, nextAt: new Date(Math.min(8.64e15, nowMs + (policy.brainWaitSeconds ?? policy.backoffSeconds) * 1000)).toISOString(), blocked: false };
        mv({ kind: 'unit.retry-deferred', by: who(st.captain), units: [id], slot: s.id, why: reason });
        continue;
      }
      const failures = (previous?.failures ?? 0) + 1;
      const blocked = previous?.reason === reason || failures >= policy.maxPerUnit;
      const nextMs = Math.min(8.64e15, nowMs + policy.backoffSeconds * 1000 * 2 ** (failures - 1));
      unit.retry = { failures, reason, nextAt: new Date(nextMs).toISOString(), blocked };
      mv({ kind: blocked ? 'unit.blocked' : 'unit.retry-deferred', by: who(st.captain), units: [id], slot: s.id, why: reason });
    }
  };
  const downBodies = Object.keys(bodies).filter(id => bodies[id] === 'down');
  const need = (s: OrganSlot): OrganNeed => {
    const m = taskMemberFor(spec, s.role);
    return { organ: spec.id, lease: s.id, isolation: m.isolation ?? 'none', verbs: spec.verbs.map(v => v.verb), exclude: [...new Set([...(s.bodies ?? []), ...downBodies])],
      role: m.role, template: m.template!, brain: m.brain ?? null, units: [...s.units] };
  };
  const assign = async (s: OrganSlot): Promise<string | null> => {
    const request = need(s);
    const body = (await deps.assign?.(request)) ?? null;
    return typeof body === 'string' && !request.exclude.includes(body) ? body : null;
  };
  for (const s of st.slots.filter(x => x.status === 'running' && x.body && facts.bodies?.[x.body] === 'down')) {
    const dead = s.body!;
    const next = await assign(s); // excluded bodies and busy hosts cannot be rebound
    if (next) { downNow += 1; st.stats.membersDown.push(dead); s.body = next; s.bodies = [...(s.bodies ?? []), next]; mv({ kind: 'rebind', by: who(st.captain), slot: s.id, body: next, units: s.units, why: `${dead} down → ${next} on the same lease ${s.id} (verb ${spec.verbs[s.verb]?.verb ?? 'done'} kept · no new run)` }); }
    else { s.body = null; declined.rebind = `${dead} down and the assignment door has no body for ${taskMemberFor(spec, s.role).isolation} — the Elan on ${s.id} is down`; }
  }
  for (const s of st.slots.filter(x => x.status === 'running')) {
    if (facts.members[s.id] === 'down' || (s.body === null && (s.bodies ?? []).length > 0)) {
      s.status = 'down'; downNow += 1; st.stats.membersDown.push(s.id);
      if (!deps.assign) declined.rebind ??= 'no assignment door wired (WORKER-UNIFY-ONE-DOOR) — a dead body cannot be replaced on its lease';
      const back = s.units.filter(id => !st.units[id]!.done);
      if (!st.stoppingReason && facts.failureReasons?.[s.id] !== undefined) recordFailure(s, facts.failureReasons[s.id]!);
      else for (const id of back) st.units[id]!.slot = null;
      releaseHand(s, `${s.id} down`);
      if (doctor && facts.members[doctor.role] === 'up') mv({ kind: 'reap', by: doctor.role, slot: s.id, units: back, why: `${s.id} down — ${back.length} unit(s) back to the board` });
      else declined.reap = `${s.id} down and the doctor is ${doctor ? facts.members[doctor.role] ?? 'unobserved' : 'not a member'} — the captain re-splits without a reap`;
    }
  }

  // ── captain: elect at formation · re-elect when down ──
  electIfDown();

  // A down convener is answered only by an actual move this tick: the captain re-election above (an `elect` move).
  // A live captain alone is no answer — without that move the down member stays silence (E1).
  const reelected = moves.find(m => m.kind === 'elect' && /\bdown\b/.test(m.why ?? ''));
  if (facts.members['convener'] === 'down' && reelected && !st.slots.some(s => s.status === 'down' && facts.members[s.id] === 'down')) {
    const why = `convener down · answered this tick by re-electing captain ${reelected.by}; task-slot reap/rebind do not recover a resident`;
    declined.reap ??= why;
    declined.rebind ??= why;
  }

  // ── the work graph (graph runner v2) — one run per slot ──
  if (facts.workResults) for (const s of st.slots.filter(x => x.status === 'running' && !x.run)) {
    const r = facts.workResults[s.id];
    if (!r) continue;
    s.run = { runId: r.runId, outcome: r.outcome, edits: r.edits.length, supervisor: r.supervisor.acting };
    if (r.supervisor.fallback) mv({ kind: 'supervisor-fallback', by: 'captain', slot: s.id, why: r.supervisor.fallback });
    for (const e of r.edits) mv({ kind: 'arg-edit', by: e.by, slot: s.id, verb: e.node, why: `${e.reason} (${e.disposition})` });
    for (const v of r.verbsDone) st.stats.verbsRun[v] = (st.stats.verbsRun[v] ?? 0) + 1;
    mv({ kind: 'run', by: s.id, slot: s.id, why: `graph run ${r.runId} → ${r.outcome} · verbs ${r.verbsDone.join('→') || '-'} · edits ${r.edits.length}` });
    st.lastProgressAt = nowIso;
    // the work graph ended on its done terminal = the verify step passed for these units (the source may lag a tick)
    if (r.outcome === 'done') { s.verb = spec.verbs.length; for (const id of s.units) st.units[id]!.done = true; continue; }
    s.status = 'failed';
    for (const id of s.units) if (!st.units[id]!.done) st.units[id]!.slot = null;
    releaseHand(s, `${s.id} ${r.outcome}`);
    if (!shadow && (r.outcome === 'needs-human' || r.outcome === 'blocked' || !r.path.length)) {
      st.stoppingReason = r.blockedWhy ?? `Graph ${r.runId} requires supervisor intervention (${r.outcome})`;
      missing.push({ kpi: backlogKpi, organ: r.supervisor.acting, why: st.stoppingReason });
    }
    if (r.outcome === 'blocked') missing.push({ kpi: backlogKpi, organ: 'arg-edit', why: r.blockedWhy ?? 'work graph blocked' });
  }

  // ── slots walk the verbs (shadow: stage reports from facts) ──
  for (const s of st.slots.filter(x => x.status === 'running')) {
    const unitsDone = s.units.every(id => st.units[id]!.done);
    const waitingHand = handRole && facts.hands !== null && !s.hand;
    // Graph results are terminal. A delayed stage report cannot advance the slot again.
    // An unbound dev-mission slot has no live worker to report progress.
    const r = s.run || (spec.id === 'dev-mission' && !s.body) ? undefined : facts.stages?.[s.id];
    if (r && !waitingHand) {
      const verb = spec.verbs[s.verb]!.verb;
      if (r === 'failed') {
        s.status = 'failed';
        if (st.stoppingReason) { for (const id of s.units) if (!st.units[id]!.done) st.units[id]!.slot = null; }
        else recordFailure(s, facts.failureReasons?.[s.id]?.trim() || 'member failed without a reason');
        mv({ kind: 'stage', by: s.id, slot: s.id, verb, why: `${verb} failed — units back to the board` });
        releaseHand(s, `${s.id} failed`);
        continue;
      }
      st.stats.verbsRun[verb] = (st.stats.verbsRun[verb] ?? 0) + 1;
      s.verb += 1; st.lastProgressAt = nowIso;
      mv({ kind: 'stage', by: s.id, slot: s.id, verb, why: `${verb} done via ${verbVia(spec.verbs[s.verb - 1]!)}${spec.verbs[s.verb] ? ` → ${spec.verbs[s.verb]!.verb}` : ''}` });
    }
    if (s.verb >= spec.verbs.length || unitsDone) {
      s.status = 'done'; st.lastProgressAt = nowIso;
      releaseHand(s, `${s.id} done`);
    }
  }

  // ── split: unassigned open units → hot-file lanes → new task Elans (fleet batch) ──
  const running = (): OrganSlot[] => st.slots.filter(x => x.status === 'running');
  const loose = Object.entries(st.units).filter(([, u]) => !u.done && (!u.retry || (!u.retry.blocked && Date.parse(u.retry.nextAt) <= nowMs)) && (u.slot === null || !running().some(s => s.id === u.slot))).map(([id]) => id);
  const backlog = Object.values(st.units).filter(u => !u.done && (u.slot === null || !running().some(s => s.id === u.slot))).length;
  const firstRole = taskRoleOf(spec).role;
  const roleOf = (id: string): string => taskMemberFor(spec, st.units[id]!.role).role;
  /** units that wait only because max task Elans of their role are running — a queue, not a missing organ. */
  let queued: string[] = [];
  // one task member per department lane: units split by their role first, hot-file lanes inside a role (one role = the old organ)
  const expired = st.stoppingReason || (st.formedAt && nowMs - Date.parse(st.formedAt) > spec.budget.wallMin * MIN_MS);
  splitting: for (const member of taskRolesOf(spec)) {
    if (expired) break splitting;
    const prerequisitesMet = (member.after ?? []).every(role => {
      const upstream = Object.entries(st.units).filter(([id]) => roleOf(id) === role);
      return upstream.length > 0 && upstream.every(([, u]) => u.done);
    });
    if (!prerequisitesMet) continue;
    const mine = loose.filter(id => roleOf(id) === member.role);
    if (!mine.length) continue;
    const lanes = hotFileLanes(mine.map(id => ({ id, goal: id, files: st.units[id]!.files })));
    const max = member.max ?? 0;
    for (const lane of lanes) {
      if (running().filter(x => (x.role ?? firstRole) === member.role).length >= max) { queued = [...queued, ...lanes.slice(lanes.indexOf(lane)).flatMap(l => l.goals)]; break; }
      if (st.runsUsed >= spec.budget.elanRunsMax) { declined.split = `budget exhausted: ${st.runsUsed}/${spec.budget.elanRunsMax} task Elan runs`; declined.resplit = declined.split; break splitting; }
      st.slotSeq += 1; st.runsUsed += 1;
      const slot: OrganSlot = { id: `slot-${st.slotSeq}`, units: [...lane.goals], lane: lane.lane, role: member.role, verb: 0, status: 'running', hand: null, launchedAt: nowIso };
      st.slots.push(slot);
      const again = lane.goals.some(id => st.units[id]!.everSplit);
      for (const id of lane.goals) { st.units[id]!.slot = slot.id; st.units[id]!.everSplit = true; }
      if (again) st.stats.resplits += 1;
      mv({ kind: again ? 'resplit' : 'split', by: who(st.captain), slot: slot.id, units: lane.goals,
        why: `fleet batch ${lane.serial ? `serial ${lane.lane}` : lane.lane} → ${member.template}${taskRolesOf(spec).length > 1 ? ` (${member.role})` : ''} (run ${st.runsUsed}/${spec.budget.elanRunsMax})` });
      if (deps.assign) {
        const got = await deps.assign(need(slot));
        const b = typeof got === 'string' ? got : null;
        slot.body = b; slot.bodies = b ? [b] : [];
        if (b) mv({ kind: 'bind', by: who(st.captain), slot: slot.id, body: b, why: `assignment door → ${b} for ${member.isolation}` });
        else {
          // the door opened no body (no brain fits · the door refused · the Elan refused to start): the slot never ran — its units
          // go back to the board (a later tick re-splits them on the budget) and the reason is a declined split, never a slot that
          // «runs» forever with nobody in it (12-04 real run: two such slots kept the organ from dissolving)
          slot.status = 'failed';
          for (const id of slot.units) st.units[id]!.slot = null;
          // a busy world host (capacity) spends no task-Elan run (12-04 run5 aws2: six «no organ capacity» refusals on a busy host spent
          // 6 of the 10 runs and the organ dissolved on budget with 4 units left) — the wall budget still bounds the wait; any other refusal spends one
          if (got && typeof got === 'object') { st.runsUsed -= 1; declined.split = `the world host is busy for ${member.role} (${member.template}) on ${slot.id}: ${got.wait} — waits · no run spent`; }
          else declined.split = `the assignment door opened no body for ${member.role} (${member.template}) on ${slot.id}`;
        }
      }
    }
  }

  // ── hands: one shared board · lower priority number first · never two claims ──
  if (handRole && facts.hands === null) declined['claim-hand'] = 'hand census not read this tick (slots run without a hand claim)';
  if (handRole && facts.hands !== null) {
    const fresh = (at: string): boolean => nowMs - Date.parse(at) <= spec.membersFreshMin * MIN_MS;
    for (const [h, c] of Object.entries(board.claims)) if (c.organ === spec.id && !st.slots.some(s => s.id === c.slot && s.status === 'running')) delete board.claims[h];
    const free = facts.hands.filter(h => !board.claims[h]);
    const ahead = Object.entries(board.requests).filter(([o, r]) => o !== spec.id && fresh(r.at) && (r.priority < spec.priority || (r.priority === spec.priority && o < spec.id)));
    const reserved = ahead.reduce((n, [, r]) => n + r.wants, 0);
    const mine = free.slice(reserved);
    const want = running().filter(s => !s.hand);
    for (const s of want) {
      const h = mine.shift();
      if (h) { s.hand = h; board.claims[h] = { organ: spec.id, slot: s.id, priority: spec.priority, at: nowIso }; mv({ kind: 'claim-hand', by: who(st.captain), slot: s.id, hand: h, why: `free hand (priority ${spec.priority})` }); continue; }
      st.stats.handWaits += 1;
      const why = free.length ? `free hand(s) ${free.join(',')} left for ${ahead.map(([o, r]) => `${o}(priority ${r.priority})`).join(',')}` : `no free hand (${Object.keys(board.claims).length} claimed)`;
      declined['claim-hand'] = why;
      mv({ kind: 'hand-wait', by: who(st.captain), slot: s.id, why });
    }
    const unmet = running().filter(s => !s.hand).length;
    if (unmet) board.requests[spec.id] = { priority: spec.priority, wants: unmet, at: nowIso }; else delete board.requests[spec.id];
  }

  // ── the contract (the captain owns it) ──
  const waiting = Object.entries(st.units).filter(([id, u]) => !u.done && !queued.includes(id) && (u.slot === null || !running().some(s => s.id === u.slot)));
  const retryWhy = retryDecline(waiting, nowMs);
  if (retryWhy) {
    declined.split ??= retryWhy;
    declined.resplit ??= retryWhy;
  }
  const kpis: ContractKpi[] = spec.contract.kpis.map(k => ({ ...k, reading: valueReading(k.name === backlogKpi ? backlog - queued.length : downNow) }));
  const contractActs = moves.filter(m => ['split', 'resplit', 'claim-hand', 'reap', 'rebind'].includes(m.kind)).map(m => ({ action: m.kind, target: m.slot ?? '-', via: 'acted' as const }));
  const available = new Set(['split', 'resplit', ...(handRole ? ['claim-hand'] : []), ...(doctor ? ['reap'] : []), 'rebind']);
  const contract = evaluateContract(spec.contract, { kpis, acts: contractActs, available, declined, brainMissing: [], excluded: {} });

  // ── dissolution ──
  const left = Object.entries(st.units).filter(([, u]) => !u.done).map(([id]) => id);
  let reason: string | null = null;
  if (st.stoppingReason) reason = st.stoppingReason;
  else if (!left.length && !running().length && spec.dissolve.whenAllDone) reason = deps.undelivered ? `package not delivered — ${deps.undelivered}` : 'goal met — every unit done';
  // Exhausted retries hand control to the owner once every remaining unit has a delivered card.
  // Keep the owner response window; idle alone never ends live work or undelivered outboxes.
  else if (left.length && !running().length && st.lastProgressAt && nowMs - Date.parse(st.lastProgressAt) >= idleMin * MIN_MS &&
      left.every(id => st.units[id]!.retry?.blocked && st.units[id]!.retry?.notification))
    reason = 'needs human — remaining units blocked; owner notified';
  // No server takes what is left: the organ ends with the reason, and the next formation asks the servers of that time.
  else if (left.length && st.lastProgressAt && nowMs - Date.parse(st.lastProgressAt) >= idleMin * MIN_MS && running().every(s => !s.body && !s.hand && !s.run) && left.every(id => st.units[id]!.retry?.turnedAway))
    reason = `no server takes the remaining units — ${st.units[left[0]!]!.retry!.reason}`;
  else if (!expired && left.length && !running().length && st.runsUsed >= spec.budget.elanRunsMax && spec.dissolve.onBudgetExhausted) {
    const choices = { 'dissolve-keep-memory': 'dissolve now, keep the memory, leave the units to the next formation', 'ask-owner': 'stay formed and ask the owner', 'extend-budget': 'launch more task Elans past the budget' };
    const input: ElanDecisionInput = { site: 'elan.organ.budget-out', choices, classes: { 'extend-budget': ['paid'] }, fenceAnswer: 'ask-owner',
      rule: () => ({ choice: 'dissolve-keep-memory', why: 'dissolve.on_budget_exhausted' }), state: { organ: spec.id, left, runs: st.runsUsed, max: spec.budget.elanRunsMax } };
    const d = deps.decide ? await deps.decide(input) : { site: input.site, choice: 'dissolve-keep-memory', path: 'rule-fallback' as const, confidence: null, why: 'no decide port · rule: dissolve.on_budget_exhausted', fenced: ['extend-budget'] };
    decisions.push(d);
    mv({ kind: 'decide', by: who(st.captain), why: `${d.site} → ${d.choice} (${d.path}) · ${d.why}` });
    if (d.choice === 'dissolve-keep-memory') reason = `budget exhausted (${st.runsUsed}/${spec.budget.elanRunsMax}) — ${left.length} unit(s) left`;
  } else if (st.formedAt && nowMs - Date.parse(st.formedAt) > spec.budget.wallMin * MIN_MS) reason = `wall budget ${spec.budget.wallMin}m`;
  // TC-ELAN-ACTS-ON-MAIL: a slot that never had a body, a hand or a work run has nothing whose end could be observed — retaining it
  // re-emitted a «kill» every tick forever (TC 12-11..12: slot-3/slot-4 × 166 ticks) and the organ never dissolved. Close it once.
  if (reason && spec.level === 'live') for (const s of running().filter(x => !x.body && !x.hand && !x.run && !x.bodies?.length)) {
    s.status = 'failed';
    for (const id of s.units) if (!st.units[id]!.done) st.units[id]!.slot = null;
    mv({ kind: 'kill', by: who(st.captain), slot: s.id, units: s.units, why: `${reason} · no body was ever bound — closed, units back to the board` });
  }
  // A live slot may still be writing even after wall expiry; retain its identity until its end is observed.
  if (reason && spec.level === 'live' && running().length) {
    st.stoppingReason = reason;
    st.stoppingSince ??= now.toISOString();
    const { graceSeconds } = (deps.retryPolicy ?? loadOrganRetryPolicy()).stop;
    const graceMs = graceSeconds * 1000; // not-policy: unit conversion
    const kind = nowMs - Date.parse(st.stoppingSince) > graceMs ? 'kill' : 'stop';
    for (const s of running()) mv({ kind, by: who(st.captain), slot: s.id, body: s.body ?? undefined, units: s.units, why: reason });
    reason = null;
  }
  // A blocked unit must retain its durable notification outbox until the owner card is delivered.
  if (reason && !facts.stop && Object.values(st.units).some(u => u.retry?.blocked && !u.retry.notification)) reason = null;
  if (!reason) {
    const line = `active g${st.generation} · captain ${who(st.captain)} · units ${Object.keys(st.units).length - left.length}/${Object.keys(st.units).length} done · task Elans ${running().length} running (${st.runsUsed}/${spec.budget.elanRunsMax} runs) · ${contract.line}`;
    return finish(contract, null, line);
  }
  for (const s of running()) { s.status = 'done'; releaseHand(s, 'organ dissolved'); }
  for (const [h, c] of Object.entries(board.claims)) if (c.organ === spec.id) delete board.claims[h];
  delete board.requests[spec.id];
  mv({ kind: 'dissolve', by: who(st.captain), why: reason });
  const channel = st.channel!;
  mv({ kind: 'close-channel', by: who(st.captain), why: `${channel.name} closed · subscriptions ${channel.subscribers.length} removed` });
  const done = Object.entries(st.units).filter(([, u]) => u.done).map(([id]) => id);
  const note: OrganMemoryNote = {
    at: nowIso, organ: spec.id, generation: st.generation, formedAt: st.formedAt!, reason, unitsDone: done, unitsLeft: left, taskElans: st.runsUsed,
    resplits: st.stats.resplits, handWaits: st.stats.handWaits, reelections: st.stats.reelections, captains: [...st.stats.captains],
    membersDown: [...st.stats.membersDown], verbsRun: { ...st.stats.verbsRun }, signals: channel.signals,
    lesson: `${done.length} done · ${left.length} left over ${st.runsUsed} task Elan run(s) · ${st.stats.resplits} resplit · ${st.stats.reelections} re-election · ${st.stats.handWaits} hand wait — ${reason}`,
  };
  const gen = st.generation;
  if (spec.id === 'dev-mission' && !done.length && left.length) {
    if (st.lastEmptyGeneration === gen - 1) {
      missing.push({ kpi: backlogKpi, organ: spec.supervisor.ref,
        why: `No completed units in generations ${gen - 1} and ${gen}. Inspect ${left.join(', ')} before retrying. ${reason}` });
    }
    st.lastEmptyGeneration = gen;
  }
  Object.assign(st, dormantState(spec.id), { generation: gen, lastTickAt: nowIso });
  delete st.stoppingReason;
  delete st.stoppingSince;
  return finish(contract, note, `dissolved g${gen} · ${reason}`);
}

/** Records the contract leaves for the missing-organ list (verdict rows ⊕ verb gaps), in one shape. */
export function missingRows(r: Pick<OrganTickResult, 'contract' | 'missing'>): { kpi: string; organ: string; why: string; source: string }[] {
  const fromContract = (r.contract?.records ?? []).filter((x): x is Extract<ContractRecord, { kind: 'missing-organ' }> => x.kind === 'missing-organ').map(x => ({ kpi: x.kpi, organ: x.organ, why: x.why, source: x.source }));
  return [...fromContract, ...r.missing.map(m => ({ ...m, source: 'organ' }))];
}
