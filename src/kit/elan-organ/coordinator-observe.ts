// kit/elan-organ/coordinator-observe — the live body of a coordinator super Elan (UX-SUPER-ELAN-LIVE · MK-SUPER-ELAN-LIVE ·
// TC-SUPER-ELAN-LIVE · CEO 12-09 16:4x «손탭 다 은퇴 · 셋 다 바로 실전» · No shadow mode).
// S: ux/mk/tc-super-agent ran `shadow-agreement.observe` — they predicted the seat's decisions and moved nothing; the seat tabs are
//    retired, so the shadow body left the domain with no coordinator at all.
// C: the OP organ already shows the live form — an organ declaration whose captain is the resident coordinator, sensing members,
//    and one shared tick engine (organTick · no per-organ TS).
// A: one shared node kind body: find the organ whose convener is this agent → read its own form.source (seat-cells:<SEAT>) →
//    one organ tick (state · channel · memory) → the front red (the cell waiting longest) → one prescription row (owner · door ·
//    due · verify) for the supply member → KPI file <state>/loop-agents/<agent>/organ-observe.json (agent.yaml kpis[].from).
// 세 얼굴: 관측 = organ-observe.json ⊕ <state>/elan/organs/<id>/prescriptions.jsonl ⊕ `eln elan organs --organ <id>` /
//          판단 근거 = organ.yaml contract.kpis (seat_cells_waiting · oldest_cell_wait_min) — every number is the organ's policy /
//          수복과 인계 = the same unit is prescribed once per head (since) · an unreadable source = outcome unknown with its reason
//          (never an empty «ok») · the hands get the work through the supply member's own door, never this body.
import { appendFileSync, existsSync as existsSyncFs, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRx, appendRxOnce, fileProbe, readRx, rxRow, sweepRxFile, type RxRow } from '../elan-ledger/index.js';
import { liveOrganFacts } from './sources.js';
import { defaultMsgStorePath as defaultMsgStorePathOf } from '../../msg/msg-path.js';
import { loadOrgans, type OrganSpec } from './spec.js';
import { runOrganTick } from './store.js';
import type { OrganFacts } from './tick.js';
import { intakeOrganMail, liveOrganMail, mailPersonBehind, mailPolicy, organLedgerPolicy, prescriptionsPath, type OrganMailPort } from './coordinator-mail.js';
export {
  intakeOrganMail, liveOrganMail, machineSenderOf, mailPersonBehind, mailPolicy,
  organLedgerPolicy, organMailOf, prescriptionsPath, routeOf,
  type MailPolicy, type MailRoute, type OrganMail, type OrganMailPort,
} from './coordinator-mail.js';

const MIN_MS = 60_000; // not-policy: unit conversion

/** One ELAN-V2 Rx row (kit/elan-ledger) ⊕ the organ's own fields its readers keep (organ · unit · since · owner). */
export type Prescription = RxRow & {
  readonly organ: string; readonly unit: string; readonly since: string;
  /** Who acts (the organ's supply member · else its convener) — the same address as `actor`. */
  readonly owner: string;
};
export interface CoordinatorObservation {
  readonly railRequested?: boolean;
  readonly conductor?: import('./pipeline-conductor.js').ConductorTick;
  readonly at: string; readonly agent: string; readonly organ: string | null; readonly seat: string | null;
  readonly outcome: 'ok' | 'breach' | 'unknown' | 'off';
  readonly why: string;
  readonly kpi: { readonly opsInstallLagMin?: number | null; readonly seatCellsWaiting: number | null; readonly oldestCellWaitMin: number | null; readonly breaches: number | null };
  readonly breaches: readonly string[];
  readonly captain: string | null;
  readonly membersDown: readonly string[];
  readonly frontRed: { readonly unit: string; readonly since: string; readonly waitMin: number } | null;
  readonly prescription: Prescription | null;
  /** ELAN-BRAIN-RESULT-WIRING: a prescription row was written this tick (a new head, or the brain's re-issue) — the node's «acted» */
  readonly prescribedNew?: boolean;
  /** TC-ELAN-ACT-ZERO: front-red rows the sweep handed to their next rung this tick («<id> → <actor>») — the ledger act */
  readonly climbed?: readonly string[];
  /** TC-ELAN-ACT-ZERO: wake lines sent this tick to owed rungs («<id> → <actor>») — apart from the climb (a failed send retries) */
  readonly woken?: readonly string[];
  /** TC-ELAN-ACT-ZERO r1c ②: pending wake duties retired this tick («<key> superseded|closed» · recorded in rx-wake.jsonl) */
  readonly wakeRetired?: readonly string[];
  /** the brain pick this tick consumed (`action:target`) · its re-issue row id, or why none */
  readonly brainPick?: { readonly pick: string; readonly row: string | null; readonly why: string };
  /** SUPER-ELAN-MAIL-INTAKE: mails to the organ's address read this tick → intake Rx ids. */
  readonly mail?: { readonly read: number; readonly rows: readonly string[]; readonly stale?: number; readonly seen?: number; readonly routed?: Readonly<Record<string, number>>; readonly lanes?: Readonly<Record<string, number>> };
  /** OWNER-LIVENESS-GATE: rows whose whole owner chain is silent this tick (red · one COS card) */
  readonly ownerless?: readonly string[];
  /** TC-ACT-DOORS: the organ's own L2 acts this tick (door · acted · capped · undo file) */
  readonly acts?: { readonly door: string; readonly acted: number; readonly failed: number; readonly capped: number; readonly yellowSeen: number; readonly stopped?: import('./act-doors.js').DoorStop; readonly undoFile: string | null; readonly remembered?: number; readonly breaker?: boolean };
  /** TC-ELAN-ACTS-ON-MAIL: task slots the organ split with no body bound → one COS card each (once per unit). */
  readonly unbound?: readonly string[];
  /** TC-STAGE-JAM-PRESCRIBE: the first short pipeline stage this tick ⊕ its cause ⊕ what was written (stage-jam.ts) */
  readonly stageJam?: import('./stage-jam-live.js').StageJamObservation;
  /** TC-STALE-PRESCRIPTION-CLOSE: yellow cells whose PR landed (judge receipt owed) — out of the hand KPI · counted here */
  readonly landedYellow?: ReadonlyArray<{ readonly unit: string; readonly pr: number }>;
  /** TC-STALE-PRESCRIPTION-CLOSE: front-red rows closed this tick because their subject left the hand door */
  readonly staleClosed?: readonly string[];
  /** TC-SUBCOORD-WATCH: the sub-coordinator findings this tick ⊕ rows / cells written */
  readonly subcoords?: import('./subcoord-watch.js').SubWatchObservation;
}

/** The organ this coordinator captains: its convener member is this resident agent. */
export function organOfCoordinator(organs: readonly OrganSpec[], agentId: string): OrganSpec | null {
  return organs.find(o => o.members.some(m => m.role === 'convener' && m.kind === 'resident' && m.agent === agentId)) ?? null;
}

/** `seat-cells:<SEAT>` → SEAT (null for any other source). */
export const seatOfSource = (source: string): string | null => (source.startsWith('seat-cells:') ? source.slice('seat-cells:'.length).trim() || null : null);

const target = (spec: OrganSpec, name: string): number | null => spec.contract.kpis.find(k => k.name === name)?.target ?? null;

/** Pure: facts → KPI · breaches · front red · prescription (no writes). */
export function judgeCoordinator(spec: OrganSpec, agentId: string, facts: OrganFacts, now: Date): Omit<CoordinatorObservation, 'captain'> {
  const at = now.toISOString();
  const seat = seatOfSource(spec.form.source);
  const membersDown = Object.entries(facts.members).filter(([, s]) => s === 'down').map(([r]) => r).sort();
  const base = { at, agent: agentId, organ: spec.id, seat, membersDown };
  if (spec.level === 'off') return { ...base, outcome: 'off', why: 'organ level off', kpi: { seatCellsWaiting: null, oldestCellWaitMin: null, breaches: null }, breaches: [], frontRed: null, prescription: null };
  if (facts.pending === null) return { ...base, outcome: 'unknown', why: `source ${spec.form.source} unreadable: ${facts.unreadable ?? 'no reason'}`, kpi: { seatCellsWaiting: null, oldestCellWaitMin: null, breaches: null }, breaches: [], frontRed: null, prescription: null };
  // TC-STALE-PRESCRIPTION-CLOSE (지시 12-18 13:2x · 3355 min on a landed cell): a landed cell waits on its judge receipt, not a hand — it
  // leaves the hand KPI and the front red (the judge/evidence lane owns it) and is counted apart (landedYellow)
  const hand = facts.pending.filter(u => u.landed === undefined);
  const landedYellow = facts.pending.filter(u => u.landed !== undefined).map(u => ({ unit: u.id, pr: u.landed! }));
  const waits = hand.map(u => ({ unit: u.id, since: u.since, waitMin: Math.max(0, Math.floor((now.getTime() - Date.parse(u.since)) / MIN_MS)) }))
    .filter(u => Number.isFinite(u.waitMin)).sort((a, b) => b.waitMin - a.waitMin || a.unit.localeCompare(b.unit));
  const kpi: { seatCellsWaiting: number; oldestCellWaitMin: number; breaches: number } = { seatCellsWaiting: waits.length, oldestCellWaitMin: waits[0]?.waitMin ?? 0, breaches: 0 };
  const breaches: string[] = [];
  const maxWaiting = target(spec, 'seat_cells_waiting'); const maxWait = target(spec, 'oldest_cell_wait_min');
  if (maxWaiting !== null && kpi.seatCellsWaiting > maxWaiting) breaches.push(`seat_cells_waiting ${kpi.seatCellsWaiting} > ${maxWaiting}`);
  if (maxWait !== null && kpi.oldestCellWaitMin > maxWait) breaches.push(`oldest_cell_wait_min ${kpi.oldestCellWaitMin} > ${maxWait}`);
  kpi.breaches = breaches.length;
  // the front red = the source's first unit (board → priority → wait · seat-cells order), not the longest wait across boards
  const first = hand[0];
  const frontRed = breaches.length && first ? waits.find(w => w.unit === first.id) ?? null : null;
  const supply = spec.members.find(m => m.role === 'supply' && m.kind === 'resident')?.agent ?? spec.members.find(m => m.role === 'convener')?.agent ?? agentId;
  const cell = frontRed ? frontRed.unit.split('@')[0]! : '';
  const board = frontRed ? frontRed.unit.split('@')[1] ?? '' : '';
  // verify = a predicate on this organ's own KPI read: the breached target holds again (the front red left or was claimed)
  const waitBreached = maxWait !== null && kpi.oldestCellWaitMin > maxWait;
  const prescription: Prescription | null = frontRed ? {
    ...rxRow({ id: `${spec.id}:${frontRed.unit}@${frontRed.since}`, elan: spec.id.toUpperCase(), kpi: waitBreached ? 'oldest_cell_wait_min' : 'seat_cells_waiting',
      symptom: `cell ${cell} on board ${board} waits ${frontRed.waitMin} min (front red) — leaves yellow or is claimed by a hand before due`,
      actor: supply.toUpperCase(), door: `eln work next --seat ${seat ?? spec.id.toUpperCase()}`,
      // TC-ELAN-ACT-ZERO (12-19 · 184 min acted 0): a count breach (323 > 200) kept a 1440-min due — the ladder stood still for a day ·
      // form.rx_due_min (organ YAML) bounds the owner's window · absent = the old due
      due: new Date(now.getTime() + (spec.form.rxDueMin ?? maxWait ?? spec.form.windowMin) * MIN_MS).toISOString(),
      verify: waitBreached ? `oldest_cell_wait_min <= ${maxWait}` : `seat_cells_waiting <= ${maxWaiting}`,
      // on a miss: the organ's own coordinator address (= the organ id · liaison-map actor · e.g. MK) → OP → DIRECTOR ·
      // TC-ELAN-ACT-ZERO: form.rx_ladder names the next levers instead (TC: DSP → GUARDIAN capacity → OP — never TC itself)
      succession: spec.form.rxLadder?.length ? [...spec.form.rxLadder] : [spec.id.toUpperCase()] }, now, organLedgerPolicy()),
    organ: spec.id, unit: frontRed.unit, since: frontRed.since, owner: supply.toUpperCase(),
  } : null;
  return { ...base, outcome: breaches.length ? 'breach' : 'ok', why: breaches.join(' · ') || `${kpi.seatCellsWaiting} waiting · oldest ${kpi.oldestCellWaitMin} min`, kpi, breaches, frontRed, prescription,
    ...(landedYellow.length ? { landedYellow } : {}) };
}

/** TC-STALE-PRESCRIPTION-CLOSE (지시 12-18 13:2x — TC's brain waited 3355 min on a front-red row whose cell had landed): an open front-red
 *  row closes «done» only on its subject cell's OWN state, read directly (#47893 r1t m5 — never «not in pending»): on a board inside the
 *  window AND (green / done · landed (claim ⊕ train/main fact) · re-owned to another seat). Off the window · unknown cell · still yellow
 *  on this seat = kept (its own verify / ladder). Pure: returns the closing rows (the caller appends them). Front-red family only
 *  (kpi oldest_cell_wait_min | seat_cells_waiting · a `<cell>@<board>` unit). */
export function staleFrontRedRows(rows: readonly (RxRow & { unit?: string })[], seat: string, stateOf: (unit: string) => import('./sources.js').SeatCellState | null | undefined,
  organ: string, by: string, now: Date): Array<RxRow & { unit?: string }> {
  const open = new Set(['open', 'assigned', 'handoff']);
  const latest = new Map<string, RxRow & { unit?: string }>();
  for (const r of rows) latest.set(r.id, r);
  const out: Array<RxRow & { unit?: string }> = [];
  for (const r of latest.values()) {
    if (!open.has(r.status) || !r.id.startsWith(`${organ}:`) || !['oldest_cell_wait_min', 'seat_cells_waiting'].includes(r.kpi)) continue;
    // the unit rides the row id (`<organ>:<cell>@<board>@<since>[#brain@…]` — readRx keeps the Rx fields only)
    const unit = typeof r.unit === 'string' ? r.unit : (/^[^:]+:([^@\s:]+@[^@\s#]+)@/u.exec(r.id)?.[1] ?? '');
    if (!/^[^@\s]+@[^@\s]+$/u.test(unit)) continue;
    const st = stateOf(unit);
    if (!st || !st.inWindow) continue;
    const owner = (st.owner ?? '').split('/')[0]!.trim().toUpperCase();
    const why = ['green', 'done'].includes(st.status) ? `subject ${unit} is ${st.status}`
      : st.landed !== undefined ? `subject ${unit} landed (#${st.landed}) — its door is the judge/evidence lane, not a hand`
      : owner && owner !== seat.toUpperCase() ? `subject ${unit} re-owned to ${owner}` : null;
    if (!why) continue;
    out.push({ ...r, status: 'done', at: now.toISOString(), why: `${by}: done · ${why} · the front red moves on` });
  }
  return out;
}

/** graphs/policies/coordinator-authority.yaml — the organ's `assign` decision cap (null = no cap declared). TC-AUTHORITY. */
export function assignCap(organ: string, path = join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml')): number | null {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const doc = parse(readFileSync(path, 'utf8')) as { organs?: Record<string, { decisions?: Record<string, { per_hour_max?: unknown; mode?: unknown }> }> };
    const v = doc.organs?.[organ]?.decisions?.assign?.per_hour_max;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
  } catch { return null; }
}

export const observationPath = (stateRoot: string, agentId: string): string => join(stateRoot, 'loop-agents', agentId, 'organ-observe.json');

const FRONT_RED_KPIS: ReadonlySet<string> = new Set(['seat_cells_waiting', 'oldest_cell_wait_min']);

/** TC-ELAN-ACT-ZERO (OP 12-19 · read-time interpretation · ledger writes 0): an owed front-red row written before the organ declared its
 *  ladder — its next rung is the organ itself, or it already sits on it (a pre-ladder [<organ>] chain · due = the 1440-min wait target) —
 *  is READ by the sweep as a ladder row at rung 0: chain = rx_ladder ⊕ the policy tail (never the organ · never its actor) · due =
 *  min(stored due, row at + rx_due_min). The stored line stays as written; the sweep's hand-off (→ GUARDIAN) is its only new line.
 *  Other rows pass through unchanged. Pure. */
export function legacyLadderView(spec: OrganSpec, tail: readonly string[]): (r: RxRow) => RxRow {
  const ladder = spec.form.rxLadder; const dueMin = spec.form.rxDueMin; const self = spec.id.toUpperCase();
  return r => {
    if (!ladder?.length || (r.status !== 'open' && r.status !== 'handoff') || !FRONT_RED_KPIS.has(r.kpi) || !r.id.startsWith(`${spec.id}:`)) return r;
    if (r.succession.some(a => a.toUpperCase() === ladder[0]!.toUpperCase())) return r;   // already on the ladder
    if (r.actor.toUpperCase() !== self && (r.succession[r.step] ?? '').toUpperCase() !== self) return r;
    const chain = [...ladder, ...tail].filter((a, i, xs) => a.toUpperCase() !== self && a !== r.actor && xs.indexOf(a) === i);
    const due = dueMin === undefined ? r.due : new Date(Math.min(Date.parse(r.due), Date.parse(r.at) + dueMin * MIN_MS)).toISOString();
    return { ...r, succession: chain, step: 0, due };
  };
}

/** One wake obligation per (row id, step) — <organ dir>/rx-wake.jsonl, latest line per key wins. */
export interface WakeDuty { readonly key: string; readonly id: string; readonly step: number; readonly to: string; readonly body: string;
  readonly status: 'pending' | 'sent' | 'superseded' | 'closed'; readonly at: string; readonly why?: string }
export const wakeDutyPath = (rxFile: string): string => join(dirname(rxFile), 'rx-wake.jsonl');
function readWakeDuties(path: string): Map<string, WakeDuty> {
  const m = new Map<string, WakeDuty>();
  try { for (const l of readFileSync(path, 'utf8').split('\n')) { if (!l.trim()) continue; try { const d = JSON.parse(l) as WakeDuty; if (d.key) m.set(d.key, d); } catch { /* torn line */ } } } catch { /* none yet */ }
  return m;
}

/** TC-ELAN-ACT-ZERO r1c ② (OP 결정): the wake duty is bound to (row, step). Each tick: every owed front-red hand-off on a rung other
 *  than the organ itself opens its duty (pending) · a pending duty whose row moved to another step is recorded «superseded», one whose
 *  row closed «closed» — never dropped silently · the rest is sent: only a true answer is «sent» — false or a throw stays pending and
 *  is sent again next tick (OP 12-19: the shared mail port's contract is unchanged · a repeat is bounded by the (row, step) key).
 *  Returns the lines sent now and the duties retired this tick. Rows written before the ladder are TC-RX-LEGACY-LADDER-MIGRATE's. */
export function wakeFrontRedRungs(spec: OrganSpec, latest: readonly RxRow[], dutyFile: string, mail: OrganMailPort | undefined, now: Date):
  { woken: string[]; retired: string[] } {
  const from = spec.id.toUpperCase(); const at = now.toISOString();
  const duties = readWakeDuties(dutyFile); const rows = new Map(latest.map(r => [r.id, r] as const));
  const write: WakeDuty[] = []; const woken: string[] = []; const retired: string[] = [];
  for (const r of latest) {
    // a legacy row's chain [<organ>] climbs to the organ itself — no line to itself (its own walk already sees the row)
    if (r.status !== 'handoff' || !FRONT_RED_KPIS.has(r.kpi) || r.actor.toUpperCase() === from) continue;
    const key = `rx-climb:${r.id}#${r.step}`;
    if (duties.has(key)) continue;
    const d: WakeDuty = { key, id: r.id, step: r.step, to: r.actor, status: 'pending', at,
      body: `[${from} 처방 사다리 → ${r.actor} · 요청] ${r.symptom} · ${r.why ?? 'due passed'} — 네 레버로 이 KPI 를 움직여 달라 ` +
        `(검증 ${r.verify} · 기한 ${r.due} · 다음 ${r.succession.slice(r.step).join(' → ') || '없음'})` };
    duties.set(key, d); write.push(d);
  }
  for (const d of [...duties.values()].filter(x => x.status === 'pending')) {
    const r = rows.get(d.id);
    // r1d m2: only a row still on its hand-off rung is owed a line — done (the cell left the hand door) · verified · escalated = closed
    if (!r || r.status !== 'handoff') { const x = { ...d, status: 'closed' as const, at, why: `row ${r?.status ?? 'gone'} before the line went out` }; write.push(x); retired.push(`${d.key} closed`); continue; }
    if (r.step !== d.step) { const x = { ...d, status: 'superseded' as const, at, why: `row moved to step ${r.step} (${r.actor}) before the line went out` }; write.push(x); retired.push(`${d.key} superseded`); continue; }
    let ok = false;
    try { ok = mail?.notify ? mail.notify(d.to, from, d.body, d.key) === true : false; } catch { ok = false; }
    if (!ok) continue;   // no port · false · a throw — stays pending (sent again next tick)
    write.push({ ...d, status: 'sent', at });
    woken.push(`${d.id} → ${d.to}`);
  }
  if (write.length) {
    mkdirSync(dirname(dutyFile), { recursive: true });
    appendFileSync(dutyFile, write.map(x => JSON.stringify(x)).join('\n') + '\n');
  }
  return { woken, retired };
}

export async function observeCoordinatorOrgan(o: { stateRoot: string; agentId: string; now?: Date; organs?: readonly OrganSpec[]; mail?: OrganMailPort;
  /** OWNER-LIVENESS-GATE (B4): the liveness reader (the live runner passes liveOwnerLiveness · scenes inject) · absent / false = off */
  liveness?: import('../elan-ledger/owner-liveness.js').OwnerLiveness | false;
  /** TC-ACT-DOORS: the act port (tests inject · absent = the live cell door) · `false` = acts off (dry body) */
  railProbe?: import('./rail-install.js').RailProbe | false;
  actPort?: import('./act-doors.js').ActPort | false;
  /** ELAN-BRAIN-RESULT-WIRING: the resident brain's pick for this node — the front red already prescribed on this head is re-issued once
   *  (a fresh row · fresh due) instead of waiting silently; no front red = the pick is answered with why (never dropped) */
  brainPick?: { readonly action: string; readonly target: string; readonly why?: string; readonly at?: string };
  /** TC-STAGE-JAM-PRESCRIBE: the stage facts (scenes inject · absent = the bottleneck doctor's last observation) · null = unreadable */
  stageFacts?: import('./stage-jam-live.js').StageFactsPort;
  /** TC-STAGE-JAM-PRESCRIBE: the targets in force (scenes inject · absent = the phase ledger · kit/op-phase liveTargetsInForce) */
  stageTargets?: (now: Date) => import('./stage-jam.js').StageTargets;
  /** TC-SUBCOORD-WATCH: the sub-coordinators' own last ticks (scenes inject · absent = <state>/loop-agents/<id>/last-tick.json) */
  subTicks?: () => Readonly<Record<string, import('./subcoord-watch.js').SubTick | null>>;
  /** OWNER-BODY-RESOLVE: the «대행 요청» OP card port for a dead owner chain (the live runner passes liveProxyCardPort · absent = the
   *  ledger row only, its card retried by a later tick that has a port) */
  proxyCard?: import('../owner-body/index.js').ProxyCardPort;
  /** PROMISE-KEPT-ONE-BAD-DOOR-STOPS-ONLY-ITSELF: authority YAML path (scenes inject · absent = shipped coordinator-authority.yaml) */
  authorityPath?: string }): Promise<CoordinatorObservation> {
  const now = o.now ?? new Date();
  const organs = o.organs ?? loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
  const spec = organOfCoordinator(organs, o.agentId);
  let obs: CoordinatorObservation;
  if (!spec) {
    obs = { at: now.toISOString(), agent: o.agentId, organ: null, seat: null, outcome: 'unknown', why: `no organ names ${o.agentId} as its convener (graphs/loop-agents/_organs/*/organ.yaml)`,
      kpi: { seatCellsWaiting: null, oldestCellWaitMin: null, breaches: null }, breaches: [], captain: null, membersDown: [], frontRed: null, prescription: null };
  } else {
    const facts = await liveOrganFacts(spec, o.stateRoot, now);
    // the coordinator itself is the one ticking — it is up by construction this tick
    const self = { ...facts, members: { ...facts.members, convener: 'up' as const } };
    // TC-ELAN-ACTS-ON-MAIL: this body has no assignment door — say so (assign → null) so a split slot fails in the same tick with its
    // reason instead of «running» with nobody in it until the wall budget (before: no deps → 24 h phantom slots → a kill every tick)
    const tick = await runOrganTick(spec, o.stateRoot, self, now, { assign: () => null });
    const j = judgeCoordinator(spec, o.agentId, self, now);
    obs = { ...j, captain: tick.state.captain?.role ?? null };
    const p = prescriptionsPath(o.stateRoot, spec.id);
    const pol = mailPolicy();
    console.error('before owner', Date.now());
    const { resolveLiveOwnerBody } = await import('../elan-ledger/owner-liveness.js');
    // the live body passes the shared reader (elan-organ.observe runner) · absent / false = no gate (scenes that test other things)
    const lv = o.liveness || null;
    const dead: string[] = [];
    // OWNER-BODY-RESOLVE: every owner goes through THE canonical resolver (kit/owner-body via resolveLiveOwnerBody) — the body that
    // receives the row is recorded on it (resolved_body · resolvedBodyField) · a chain that acts on nothing → the stand-in: one
    // «대행 요청» row ⊕ one OP card per owner per day (an undelivered card of any day is retried every tick — retryProxyCards)
    const ob = await import('../owner-body/index.js');
    const bodies = new Map<string, import('../owner-body/index.js').ResolvedOwnerBody>();
    const ownerOf = (a: string): { owner: string; why: string | null } => {
      // r5: no liveness gate (absent / false) → the body was not judged: the row says unverified ⊕ the deputy → up order to try
      // (fail-closed · never «self», never a resolved_body)
      if (!lv) return { owner: a, why: null };
      // r1d [core]: the organ itself is never a candidate (self_owned_rx) — the walk skips it and goes on to the next deputy / up;
      // nobody live past it = dead (red line ⊕ COS card ⊕ the stand-in row), never a silent keep
      const { legacy: r, resolved } = resolveLiveOwnerBody(a, lv, { exclude: [spec.id.toUpperCase()] });
      bodies.set(r.owner.toUpperCase(), resolved);
      if (r.dead) {
        dead.push(`${a}: ${r.why}`);
        try {
          const bp = ob.loadOwnerBodyPolicy();
          ob.recordProxyRequest(o.stateRoot, ob.proxyRequestRow({ key: `rx:${spec.id}:${resolved.owner}:${now.toISOString().slice(0, 10)}`, door: 'rx',
            ask: `${spec.id} 기관의 ${resolved.owner} 앞 처방을 대행(주인 사슬 전멸)`, resolved, now }, bp), bp, o.proxyCard);
        } catch { /* the red line ⊕ COS card still carry it · the row is retried by the next dead tick */ }
      }
      return r;
    };
    if (o.proxyCard) { try { ob.retryProxyCards(o.stateRoot, ob.loadOwnerBodyPolicy(), o.proxyCard); } catch { /* next tick */ } }
    const resolvedBodyOf = (owner: string): Record<string, unknown> => { const r = bodies.get(owner.toUpperCase()); if (r) return ob.resolvedBodyField(r);
      const map = (require('../liaison/index.js') as typeof import('../liaison/index.js')).loadLiaisonMap();
      return ob.unverifiedBodyField(owner, { deputy: a => map?.actors.get(a)?.deputy ?? null, up: a => map?.actors.get(a)?.up ?? null }); };
    // TC-STAGE-JAM-PRESCRIBE (A7): the stage facts are read once per tick (stale = unmeasured) → the first short pipeline stage → one
    // technical-cause Rx to that stage's owner (once per head) ⊕ one wake line. It runs FIRST: a runaway tick (r1 m5) halts every
    // other act of this tick — no row, no card, no sweep, no door, no mail intake — only the OP line the step itself sent.
    const sj = await import('./stage-jam-live.js');
    const stage = j.outcome === 'off' ? null : sj.stageJamInputs(spec.id, o.stateRoot, now, o.stageFacts, o.stageTargets);
    // TC-SUBCOORD-WATCH: the sub-coordinators' own last ticks — read once · their verify facts ride the same sweep · a stalled sub's
    // age also reaches the stage owner check. r1 m1: for a sub this watch reads, ITS liveness verdict wins over the doctor's number — the
    // stage owner reroute, the stalled row and that row's verify all read one fact (a doctor 0 never verifies a sub this rule finds silent)
    const sw = stage?.policy.subcoords ? await import('./subcoord-watch.js') : null;
    const subTicks = sw && stage ? (o.subTicks ? o.subTicks() : sw.subWatchInputs(stage.policy, (() => { const { loopBodyLive } = require('../mail-door/loop-liveness.js') as typeof import('../mail-door/loop-liveness.js'); const live = loopBodyLive({ stateRoot: o.stateRoot, now: () => now }); const marks = join(dirname(p), 'subcoord-events.json'); return (a: string) => sw.liveSubTick(o.stateRoot, a, now, live, { marks }); })())) : {};
    const subFacts: Record<string, number> = sw && stage ? sw.subWatchFacts(stage.policy, subTicks, stage.targets) : {};
    let halt = false;
    // Once the doctor publishes a capacity table, do not also order a second stage from legacy metrics.
    const tablePublished = spec.id === 'tc' && existsSyncFs(join(o.stateRoot, 'stage-capacity', 'latest.json'));
    if (stage) {
      // r1 m2: the wake line goes out on the live store of this state root when no port was given (never a silent Rx-only tick)
      const notifyPort = o.mail ?? liveOrganMail(defaultMsgStorePathOf(o.stateRoot));
      try {
        const inputs = stage.facts ? { ...stage, facts: { ...stage.facts, ...Object.fromEntries(Object.entries(subFacts).filter(([k]) => k.startsWith('organ_stalled:'))) } } : stage;
        const sjo = sj.stageJamStep({ tablePublished, spec, stateRoot: o.stateRoot, now, rxFile: p, inputs, ownerOf, ledger: organLedgerPolicy(pol), mail: notifyPort });
        obs = { ...obs, stageJam: sjo };
        if (sjo.result === 'runaway') { halt = true; obs = { ...obs, why: `${obs.why} · 🛑 stage runaway — this tick acts 0 (${sjo.why})` }; }
      } catch (e) { obs = { ...obs, why: `${obs.why} · stage-jam failed: ${e instanceof Error ? e.message : String(e)}` }; }
      // TC-SUBCOORD-WATCH: stalled → deputy Rx · misjudge / off-phase → defect cell · breached ∧ acted 0 → Rx to the sub (not on a halted tick)
      if (sw && !halt) {
        try { const r = sw.subWatchStep({ spec, now, rxFile: p, policy: stage.policy, ticks: subTicks, targets: stage.targets, ledger: organLedgerPolicy(pol), link: sj.liaisonLink(), mail: notifyPort }); if (r) obs = { ...obs, subcoords: r }; }
        catch (e) { obs = { ...obs, why: `${obs.why} · subcoord watch failed: ${e instanceof Error ? e.message : String(e)}` }; }
      }
    }
    if (spec.id === 'tc' && j.outcome !== 'off') {
      try {
        const { conductPipeline } = await import('./pipeline-conductor.js');
        const conductor = conductPipeline(o.stateRoot, p, now, halt, o.mail ?? liveOrganMail(defaultMsgStorePathOf(o.stateRoot)),
          o.proxyCard ?? ob.liveProxyCardPort(defaultMsgStorePathOf(o.stateRoot)));
        obs = { ...obs, conductor };
      } catch (e) { obs = { ...obs, outcome: 'unknown', why: `${obs.why} · conductor failed: ${String(e)}` }; }
    }
    // a split that opened no body = delegation failed → one card per unit to the card owner (once per unit · the row records it)
    console.error('before unbound', Date.now());
    const bound = new Set(tick.moves.filter(m => m.kind === 'bind' && m.slot).map(m => m.slot!));
    // read from the tick's moves (never the end state — a same-tick dissolve resets the slots)
    const unbound = tick.moves.filter(m => (m.kind === 'split' || m.kind === 'resplit') && m.slot && !bound.has(m.slot)).flatMap(m => m.units ?? []);
    const carded: string[] = [];
    const have = new Map(readRx(p).map(r => [r.id, r] as const));
    const retry = [...have.values()].filter(r => r.id.startsWith(`${spec.id}:slot-unbound:`) && (r.status === 'open' || r.status === 'handoff')).map(r => r.id.slice(`${spec.id}:slot-unbound:`.length));
    for (const unit of halt ? [] : [...new Set([...unbound, ...retry])]) {
      const row = rxRow({ id: `${spec.id}:slot-unbound:${unit}`, elan: spec.id.toUpperCase(), kpi: 'organ_slot_unbound',
        symptom: `unit ${unit}: the ${spec.id} organ split it to a task Elan but no body was bound (this body has no assignment door)`,
        actor: pol.slotUnboundCardTo, door: 'cos-card', due: new Date(now.getTime() + pol.dueMin * MIN_MS).toISOString(),
        verify: `probe:door-ran:cos-card#${unit}`, succession: [] }, now, organLedgerPolicy(pol));
      const extra = () => ({ organ: spec.id, unit: `slot-unbound:${unit}`, since: now.toISOString(), owner: pol.slotUnboundCardTo });
      const prior = have.get(row.id);
      if (prior?.status === 'verified') continue;
      if (!prior) appendRxOnce(p, [row], extra);
      // the card goes out while the row is open — a refused or failed post is retried on the next split, one card once it lands
      let posted = false;
      try { posted = !!o.mail?.cosCard?.(spec.id.toUpperCase(), `[${spec.id.toUpperCase()} 기관 → COS 카드] ${unit}: 분해(task Elan) 위임이 몸 없이 실패 — 함대 골·손 배정·분해 중 하나를 골라 주세요 (24h 대기 금지 · TC-ELAN-ACTS-ON-MAIL)`, `cell:${unit.split('@')[0]}`); }
      catch { posted = false; }
      if (posted) { appendRx(p, [{ ...row, status: 'verified', why: `cos-card posted for ${unit}` }], extra); carded.push(unit); }
    }
    console.error('after unbound', Date.now(), unbound.length, retry.length);
    if (carded.length) obs = { ...obs, unbound: carded };
    // TC-STALE-PRESCRIPTION-CLOSE: a front-red row whose subject left the hand door closes BEFORE the sweep (never climbs the ladder
    // on a cell no hand can take) — the next red gets its own row below on the same tick
    if (j.outcome !== 'off' && !halt && self.pending) {
      try {
        const rowsNow = readRx(p) as Array<RxRow & { unit?: string }>;
        const units = [...new Set(rowsNow.filter(r => ['open', 'assigned', 'handoff'].includes(r.status) && ['oldest_cell_wait_min', 'seat_cells_waiting'].includes(r.kpi))
          .map(r => /^[^:]+:([^@\s:]+@[^@\s#]+)@/u.exec(r.id)?.[1]).filter((u): u is string => !!u))];
        const states = units.length ? (await import('./sources.js')).seatCellStates(o.stateRoot, units, now) : new Map();
        const closing = staleFrontRedRows(rowsNow, j.seat ?? spec.id.toUpperCase(), u => states.get(u), spec.id, spec.id.toUpperCase(), now);
        for (const c of closing) appendRx(p, [c], () => ({ organ: spec.id, unit: /^[^:]+:([^@\s:]+@[^@\s#]+)@/u.exec(c.id)?.[1] ?? '', owner: c.actor }));
        if (closing.length) obs = { ...obs, staleClosed: closing.map(c => c.id) };
      } catch (e) { obs = { ...obs, why: `${obs.why} · stale close failed: ${e instanceof Error ? e.message : String(e)}` }; }
    }
    // one sweep on this tick's KPI read: verify holds → verified · due passed → the next succession address (kit/elan-ledger)
    const read = (k: string): number | null => (k === 'oldest_cell_wait_min' ? j.kpi.oldestCellWaitMin : k === 'seat_cells_waiting' ? j.kpi.seatCellsWaiting
      : (typeof subFacts[k] === 'number' ? subFacts[k]! : typeof stage?.facts?.[k] === 'number' ? stage.facts[k] as number : null));
    // TC-ELAN-ACT-ZERO: pre-ladder rows are read on the ladder (legacyLadderView · no rewrite) — the sweep hands them on like any row
    // (read failure → no re-reading: an unreadable source leaves the old rows on their stored clock)
    const view = self.pending ? legacyLadderView(spec, organLedgerPolicy(pol).rx.successionTail) : undefined;
    const swept = j.outcome !== 'off' && !halt ? sweepRxFile(p, now, read, organLedgerPolicy(pol), fileProbe(o.stateRoot),
      r => r.id.startsWith('tc:conductor:') ? null : view ? view(r) : r) : [];
    // TC-ELAN-ACT-ZERO: the ledger climb is the act (any front-red hand-off · even onto a legacy self rung) — the wake lines are apart:
    // every owed rung is (re)woken each tick until its keyed line is sent once (a failed send on the climb tick is retried, never lost)
    const climbed = swept.filter(x => x.to === 'handoff' && FRONT_RED_KPIS.has(x.row.kpi)).map(x => `${x.id} → ${x.row.actor}`);
    if (climbed.length) obs = { ...obs, climbed };
    if (j.outcome !== 'off' && !halt) {
      try {
        const w = wakeFrontRedRungs(spec, readRx(p), wakeDutyPath(p), o.mail ?? liveOrganMail(defaultMsgStorePathOf(o.stateRoot)), now);
        if (w.woken.length) obs = { ...obs, woken: w.woken };
        if (w.retired.length) obs = { ...obs, wakeRetired: w.retired };
      } catch (e) { obs = { ...obs, why: `${obs.why} · rung wake failed: ${e instanceof Error ? e.message : String(e)}` }; }
    }
    // the same unit on the same since (head) is prescribed once
    // the organ's own rows inside the last hour are capped (coordinator-authority.yaml assign.per_hour_max) — over the cap = no new row
    const cap = assignCap(spec.id);
    // r1b m-a: the stage-jam and sub-coordinator rows have their own caps (tc-stage-jam.yaml per_stage_hour_max · per_hour_max ·
    // subcoords.per_tick_max) — they never spend the general prescription's hour
    const ownCap = (id: string): boolean => ['tc:conductor:', `${spec.id}:mail#`, `${spec.id}:slot-unbound:`, `${spec.id}:stage-jam:`, `${spec.id}:subcoord:`].some(x => id.startsWith(x));
    const lastHour = readRx(p).filter(r => now.getTime() - Date.parse(r.at) < 60 * MIN_MS && r.id.startsWith(`${spec.id}:`) && !ownCap(r.id)).length; // not-policy: «per hour» = 60 min
    if (halt) { if (j.prescription) obs = { ...obs, prescription: null }; }
    else if (j.prescription && cap !== null && lastHour >= cap) obs = { ...obs, prescription: null, why: `${obs.why} · prescription cap ${cap}/h reached` };
    else if (j.prescription) {
      // B4: the row's accountable owner must be live — a stale loop body hands the row to its deputy (then up) in the same tick
      const live = ownerOf(j.prescription.actor);
      const rx = live.owner === j.prescription.actor ? j.prescription
        : { ...j.prescription, actor: live.owner, owner: live.owner, succession: j.prescription.succession.filter(a => a !== live.owner), symptom: `${j.prescription.symptom} · [책임 승계] ${live.why}` };
      if (rx !== j.prescription) obs = { ...obs, prescription: rx };
      const { organ, unit, since, owner } = rx;
      // OWNER-BODY-RESOLVE: the row names the body that receives it (the owner · or the stand-in when the chain is dead)
      const body = resolvedBodyOf(owner);
      const wrote = appendRxOnce(p, [rx], () => ({ organ, unit, since, owner, ...body })).length > 0;
      let brain: CoordinatorObservation['brainPick'] | undefined;
      if (o.brainPick) {
        const pick = `${o.brainPick.action}:${o.brainPick.target}`;
        if (wrote) brain = { pick, row: rx.id, why: 'new head prescribed this tick' };
        else {
          // one re-issue per pick set (the id carries the pick stamp · a retried walk after a crash writes no second row) — the
          // owner sees a fresh due · the cap above still bounds the hour
          const re = { ...rx, id: `${rx.id}#brain@${o.brainPick.at ?? now.toISOString()}`,
            symptom: `[두뇌 재처방] ${rx.symptom}${o.brainPick.why ? ` · ${o.brainPick.why.slice(0, 160)}` : ''}` };
          const reWrote = appendRxOnce(p, [re], () => ({ organ, unit, since, owner, ...body })).length > 0;
          // a retried walk finds its own row (same pick stamp): the pick is done, but this tick wrote nothing — no new act
          brain = { pick, row: re.id, why: reWrote ? 'front red re-issued' : 'already re-issued for this pick (retried walk)' };
          obs = { ...obs, prescription: re, ...(reWrote ? { prescribedNew: true } : {}) };
        }
      }
      if (wrote) obs = { ...obs, prescribedNew: true };
      if (brain) obs = { ...obs, brainPick: brain };
    } else if (o.brainPick) obs = { ...obs, brainPick: { pick: `${o.brainPick.action}:${o.brainPick.target}`, row: null, why: j.outcome === 'breach' ? 'no front red unit' : `no breach (${j.outcome})` } };
    if (spec.id === 'tc' && j.outcome !== 'off' && o.railProbe !== false) {
      try {
        const { checkRailInstall } = await import('./rail-install.js');
        const { liveCellActPort } = await import('./act-doors.js');
        obs = checkRailInstall(obs, o.stateRoot, now, halt ? false : o.actPort ??
          liveCellActPort({ stateRoot: o.stateRoot, seat: spec.id.toUpperCase(), timeoutSec: pol.route.goalCell.timeoutSec }), o.railProbe);
      } catch (e) { obs = { ...obs, why: obs.why + ' · Rail check failed: ' + String(e) }; }
    }
    // TC-ACT-DOORS A1: the organ drains its own machine-mail cells through its act door (capped · undo first · fail-open)
    if (j.outcome !== 'off' && o.actPort !== false && !halt) {
      try {
        const ad = await import('./act-doors.js');
        const { doors, leftOut } = ad.readActDoors(spec.id, o.authorityPath);
        if (leftOut.length) obs = { ...obs, why: `${obs.why} · act door left out: ${leftOut.map(x => `${x.id} (${x.why})`).join('; ')}` };
        const door = doors.find(d => d.id === 'mail-drain');
        if (door) {
          // m4: the query selects only cells whose title names a machine sender (no head-of-queue starvation by person cells)
          // the drain closes only declared machine senders' cells — a derived sender's cell came from a request (kept)
          const machine = Object.fromEntries(Object.entries(pol.route.machineSenders).filter(([, v]) => !v.infoOnly));
          // m1: a cell closes only when its ORIGINAL mail is read and no person stands behind it (absent original = kept)
          const get = o.mail?.get ?? (o.actPort === undefined ? liveOrganMail().get : undefined);
          const orig = (id: number) => { const m = get?.(id) ?? null; return m === null ? null : { personBehind: mailPersonBehind(m, pol) }; };
          // r1b m4: the cap applies AFTER the exclusions — page through the machine-titled cells until the hour's room is full
          const items: import('./act-doors.js').ActItem[] = []; let seenCells = 0;
          // r1c m4: a persistent cursor — each tick continues where the last stopped (wraps to the start once the end is reached), so
          // any number of excluded cells ahead never hides the machine backlog behind them
          const cursorFile = join(dirname(p), 'mail-drain.cursor');
          let off = (() => { try { const n = Number(readFileSync(cursorFile, 'utf8')); return Number.isFinite(n) && n >= 0 ? n : 0; } catch { return 0; } })();
          const start = off; let wrapped = false; const took = new Set<string>();
          for (let page = 0; page < 50 && items.length < door.perHourMax; page++) { // not-policy: a per-tick scan bound (the cursor carries the rest)
            // after a wrap, scan only up to where this tick started (each cell at most once per tick)
            const limit = wrapped ? Math.min(200, start - off) : 200;
            if (limit <= 0) break;
            const cells = ad.yellowMachineMailCells(o.stateRoot, `${spec.id.toUpperCase()}-MAIL-`, Object.keys(machine), limit, off);
            if (!cells.length) { if (wrapped || start === 0) break; off = 0; wrapped = true; continue; }
            // r1f should: the cursor advances only past cells actually judged — when the hour's room fills mid-page, the rest of the
            // page is the next tick's start (never skipped)
            let used = 0;
            for (const c of cells) {
              if (items.length >= door.perHourMax) break;
              used += 1;
              for (const it of ad.mailDrainItems([c], machine, orig)) { const k = `${it.id}@${it.version ?? ''}`; if (!took.has(k)) { took.add(k); items.push(it); } }
            }
            seenCells += used; off += used;
            if (used < cells.length) break;
          }
          try { mkdirSync(dirname(cursorFile), { recursive: true }); writeFileSync(cursorFile, String(off)); } catch { /* next tick starts over */ }
          // r1b m3: items carry their own (id, version) — no id→version map (one id on two boards stays two items)
          const port = o.actPort ?? ad.liveCellActPort({ seat: spec.id.toUpperCase(), timeoutSec: pol.route.goalCell.timeoutSec });
          const r: ReturnType<typeof ad.runActDoor> = items.length ? ad.runActDoor({ stateRoot: o.stateRoot, organ: spec.id, door, items, port, now }) : { acted: [], capped: 0, undoFile: null };
          const cells = { length: seenCells };
          // REFUSAL-MEMORY: remembered = items refused this hour (not retried) · breaker = the door refused its hourly cap (stopped)
          obs = { ...obs, acts: { door: door.id, acted: r.acted.filter(x => x.ok).length, failed: r.acted.filter(x => !x.ok).length, capped: r.capped, yellowSeen: cells.length, undoFile: r.undoFile,
            ...(r.remembered ? { remembered: r.remembered } : {}), ...(r.breaker ? { breaker: true } : {}), ...(r.stopped ? { stopped: r.stopped } : {}) } };
          if (r.stopped) {
            const s = r.stopped, line = `${s.door} stopped: refused ${s.count} times with «${s.reason}» · ${s.waiting} waiting · ${s.to} can act on them`;
            obs = { ...obs, why: `${obs.why} · ${line}` };
            ad.keepStopCard(o.stateRoot, spec.id, s, `[${spec.id.toUpperCase()} → COS] ${line} · ${s.sample.join(' ')}`, now);
          }
          ad.sendStopCards(o.stateRoot, spec.id, (card, stopped) => !!o.mail?.cosCard?.(spec.id.toUpperCase(), card, `organ:${spec.id}:door-stopped:${stopped}`));
        }
      } catch (e) { obs = { ...obs, why: `${obs.why} · act door failed: ${e instanceof Error ? e.message : String(e)}` }; }
    }
    // SUPER-ELAN-MAIL-INTAKE: the organ reads its own mail (its address) — the kind runner passes the live msg store · absent = none
    if (o.mail && j.outcome !== 'off' && !halt) {
      try { obs = { ...obs, mail: intakeOrganMail(spec, o.agentId, o.stateRoot, now, o.mail, pol, ownerOf) }; }
      catch (e) { obs = { ...obs, why: `${obs.why} · mail intake failed: ${e instanceof Error ? e.message : String(e)}` }; }
    }
    // B4: a chain with nobody live is one red incident line ⊕ one COS card per tick (never a silent row on a dead owner)
    if (dead.length) {
      obs = { ...obs, ownerless: dead, why: `${obs.why} · 🔴 owner chain dead: ${dead.length}` };
      // one card per organ per day (a marker beside the organ ledger) — the red line repeats every tick, the card does not
      const mark = join(dirname(p), `owner-dead-${now.toISOString().slice(0, 10)}.card`);
      if (!existsSyncFs(mark)) {
        try { if (o.mail?.cosCard?.(spec.id.toUpperCase(), `[${spec.id.toUpperCase()} 기관 → COS 카드 · 🔴 책임 주인 전멸] ${dead.join(' / ').slice(0, 1500)} — 살아 있는 주인을 정해 주세요(OWNER-LIVENESS-GATE)`, `organ:${spec.id}:owner-dead`)) { mkdirSync(dirname(mark), { recursive: true }); writeFileSync(mark, now.toISOString()); } } catch { /* the observation still carries ownerless */ }
      }
    }
  }
  const out = observationPath(o.stateRoot, o.agentId);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(obs)); renameSync(tmp, out);
  return obs;
}
