import type { OwnerRelease } from '../../kit/work-pull/stale-owners.js';
import { tickHasTime, tickRead } from '../../kit/tick-clock/index.js';
import type { SeatRow } from '../../kit/fleet-conductor/seat-wait.js';
import { DOCTOR, withAct, type FlowStep } from '../../kit/flow-step/index.js';
import { cardLabel, postedMsgRef } from '../posted-ref.js';
// DSP 몸 — 파일명은 PLUGIN-FIRST 래칫 기준선 때문에 유지 · FU PLUGIN-FIRST-RENAME
// dsp (행정관 · L0 OP) — LOOP-AGENT v2 body (SUPERVISOR-REVIVE-1127 «행정관·보드»).
//
// S: six loops watch «idle hands» (board-steward · steward-space · op-next-action · tf-hq-wake · seat-inbox · work-feeder)
//    and most of them end in a card to OP («OP planner 가 배정» — 4/28 answered). Idle hands sit next to unowned ready cells.
// C: the pairing is mechanical — an idle non-judge hand, an unowned yellow cell whose predecessors are closed — and the
//    federation already has the pull path for it (OP-PUSH-BUDGET 11-27: priorityOrder ⊕ a pull hint · the hand claims on
//    `eln work next`) and the model-by-difficulty directive (seat-model/<SEAT>.json).
// Q: who closes «idle hand ↔ unowned cell» without another card to OP?
// A: per tick pair the longest-idle hand with the highest-priority ready cell; `assign` = the op-next-action (b) path —
//    pull hint (addPullHints) ⊕ model directive by difficulty ⊕ one pull mail ⊕ one shared-ledger wake. Undo =
//    `unassign` (drop the hint; the hand has not claimed). A hint lives one lease (45 min) and then expires by itself.
//
// 세 얼굴:
//   관측 = the worker census (src/worker/census.ts liveWorkerCensus — WORKER-UNIFY: the one join GUARDIAN · RUN-DOCTOR read ·
//          one idle predicate) ⊕ current checklist (yellow · unowned or coordinator-held · predecessors) ⊕ hints
//          STEWARD-HQ 11-28: «ready» = the `eln work next` board — unowned OR held by a coordinator (HQ · ladder depth 2).
//          0.3.39 roster cells sit under OP/TC (53 ready · 48 P0/P1) and the 19 unowned ones lack a done-when, so the
//          unowned-only reading said ready 0 → KPI «충족» while hands idled (false green).
//          STEWARD-READY-LANES 11-28: the same green-triage lane rule as `eln work next` / the space steward (cell-wait.ts) —
//          a lane-a cell («merged ⊕ receipt → judge now») is JUD's, never hinted to a hand (21 of 0.3.39's yellow cells).
//   판단 근거 = KPI idle_hands_with_ready_cells = min(idle unhinted hands, ready unhinted cells) ≤ 0 · cellDifficulty
//   수복과 인계 = assign (hint ⊕ model ⊕ pull mail ⊕ wake) / unassign (undo) · no ready cells = not this body's breach
//          SUPERVISORS-EXECUTE-NOT-PROPOSE (대표 11-28 17:3x · L4: 4 idle hands with ready cells since 07:48Z — hints sat untaken):
//          a hint the hand has not taken in claim_after_hint_min → claim-for: the steward claims that cell FOR the hand through
//          the same `eln work next` door (writer/owner lease · work-pull writer.lease_min) and wakes it once — never a second
//          hint. Undo = unclaim (compare-and-set back) · the lease also lapses by itself. A HOLD over the cell → no claim.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queueAgeMinutes } from '../../kit/stage-slots/index.js';
import { RECIPE_DOOR_LINE } from '../../kit/recipe-book/index.js';
import { filterByActivePool, type ActivePoolPolicy } from '../../kit/resource-facts/llm-pack.js';
import { areaCellOf, isSeatCoordinator, pickByArea } from '../../kit/seat-area/index.js';
import { claimedWithoutTurn } from '../../kit/work-pull/claim-for.js';
import { readLoopThreads, threadBacklog, type LoopThreadsDecl, type ThreadStat } from '../../kit/loop-threads/index.js';
import { cardsRoot, type AgentCard } from '../card.js';
import type { BodyEnv } from '../registry.js';
import type { DSP_HANDLERS, HandlerTable } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { fileAgentMemory } from '../memory.js';
import { overdueAssignDoors } from '../../kit/mail-door/prescription-mail.js';
import { livePost } from '../live.js';
import { pn } from '../policy-context.js';
import { liveSupplyPickable, supplyPickablePolicy } from '../../kit/supply-pickable/live.js';
import { liveActive } from '../../kit/op-phase/live.js';
import { blockedHandsIncidents, type StuckHandsTally } from '../../kit/stuck-hands/index.js';
import { recoveryCovers, type RecoveryHold } from '../../kit/op-phase/index.js';
import { isSupplyReadyCell, waitingForOrder } from '../../kit/supply-ready/index.js';
import type { ContractKpi, ElanObservation } from '../../kit/elan-resident/index.js';
import { withHandActionLease } from '../../kit/elan-resident/hand-action-lease.js';
import type { ElanDecision, ElanDecisionInput } from '../../kit/elan-resident/decide.js';
import { LEASE_HOLDER_CHOICES, unhealthyLeases, type HolderHealth, type UnhealthyLease } from '../../kit/elan-resident/lease-health.js';
import { pairingFacet } from '../../kit/elan-resident/pairing.js';
import { answerAskingHands, askingSeatsFromFacts } from '../../kit/work-pull/asking-seats.js';
import { handBrainExclusion, readWorldHostBrains } from '../../resource-ledger/world-summary.js';
import type { WorldHostBrains } from '../../resource-ledger/world-types.js';
import { isJudgeHand } from '../../seat/hand-pool.js';
import { censusHandViews, censusWorkingHands, formatWorkingHandsLine, handsUnknown, type WorkerCensus, type WorkingHandsKpi } from '../../worker/census.js';

export const AGENT_ID = 'dsp';
/** fed-state tail read for the asking seats (12-16: ~1 MB ≈ 3 h of facts · the window is minutes). */
export const ASKING_TAIL_BYTES = 4 * 1024 * 1024;
/** Same exclusion as op-next-action: umbrella/decision cells are never assigned. */
const NOT_ASSIGNABLE = new Set(['umbrella', 'decision']);
const PRIORITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2 };

export interface Hand {
  readonly seat: string;
  readonly state: 'idle' | 'working' | 'no-pane';
  readonly since?: number;
  readonly judge?: boolean;
  readonly cell?: string;
  /** HANDS-ACTIVE-POOL-WIRE: hand runtime (`claude-code` · `agy` · `eln` · `codex`), optional for backward compat. */
  readonly runtime?: string;
  /** HANDS-ACTIVE-POOL-WIRE: pinned model alias or model id (e.g. `grok` · `or-glm` · `terra`), optional. */
  readonly model?: string;
  readonly brainFamily?: string;
  /** HANDS-ACTIVE-POOL-WIRE: host where the hand tab runs (used for `active_pool.spread: per-host`). */
  readonly host?: string;
  /** WORKER-UNIFY-V2 profile (§19): how the observed brain is paced (worker-fleet.yaml profile.brains) — own-window = outside the eln tab cap. */
  readonly pacedBy?: 'own-window' | 'active-pool';
  /** DSP-TO-ELAN discovery (kit/elan-resident/discovery): a registry row bound to an els pane on a host whose panes were not
   *  listed — not idle, not gone: counted apart («관측 못 함»). */
  readonly unobserved?: boolean;
}
export interface Cell { readonly isMust?: boolean; readonly evidence?: string; readonly pullRank?: number; readonly id: string; readonly title: string; readonly status: string; readonly owner?: string; readonly priority?: string; readonly predecessors?: readonly string[]; readonly dispatchKind?: string; readonly paths: readonly string[];
  /** The owner is a coordinator (HQ or ladder depth 2) — the cell is on the board, same as `eln work next` (leaders route, hands work). */
  readonly coordinatorHeld?: boolean;
  /** green-triage lane (cell-wait.ts HandLane): judge = lane a (JUD signs · not hand work) · evidence = lane b. Absent = supply. */
  readonly lane?: 'judge' | 'evidence';
  /** WORK-PULL-REACHES-ROSTER — place in the shared order (kit/work-pull comparePull: roster class → roster rank → priority ·
   *  0 = first). Absent = by priority. */
  readonly rank?: number;
  readonly roster?: boolean;
  /** SEAT-AREA-GUARD-ALL-PATHS — every repo path the cell names (kit/seat-area cellAreaPaths over title ⊕ body ⊕ done-when),
   *  the same signal `eln seat assign` checks. Absent = only the labelled `paths`. */
  readonly areaPaths?: readonly string[];
  /** DUP-PR-SAME-CELL-SUPERSEDE — open PR numbers already implementing this cell (DSP never assigns a second hand). */
  readonly openPrs?: readonly number[]; }
export interface Hint { readonly seat: string; readonly until: string }

export interface OverdueAssign { readonly cell: string; readonly seat: string; readonly msgId?: number; readonly alertId?: number; readonly answered?: boolean }

export interface DspDeps {
  /** Federation hand pool (null = unreadable). */
  readHands(now: Date): Promise<readonly Hand[] | null> | readonly Hand[] | null;
  /** Reason the read-only work-next door cannot dispatch to this hand, or null if its WIP slot is free. */
  dispatchBlock?(seat: string, now: Date, fresh?: boolean): string | null;
  /** The current release's cells (null = unreadable). */
  readCells(): { readonly version: string; readonly cells: readonly Cell[] } | null;
  /** Live (unexpired) pull hints by cell (null = unreadable → treated as none). */
  readHints(now: Date): Record<string, Hint> | null;
  hint(cell: string, seat: string, by: string, now: Date): void;
  /** Drop one hint; false when there was none. */
  unhint(cell: string): boolean;
  /** Write the seat's model directive for the cell; returns the assignment line. */
  modelFor(seat: string, cell: Cell, now: Date): { line: string; tier: string };
  /** One mail (the runtime's ports.post, deduped). */
  post(key: string, to: string, body: string): number | string | null;
  /** SEAT-IDENTITY-WITHOUT-SEAT-STATE ⓓ — did `seat` see mail `mailId` (msg receipt seen or later)? null = unknown.
   *  The assign / claim-for mail counts as «sent» only on this receipt; no receipt by kit/incident `mail-seen` → incident. */
  mailSeen?(mailId: number, seat: string): boolean | null;
  /** One wake through the shared wake ledger (types into an idle pane). */
  wake(seat: string, cell: string, mailId: number): Promise<string> | string;
  /** SUPERVISORS-EXECUTE-NOT-PROPOSE: claim the hand's next cell through `eln work next` (the hinted cell ranks first for it) —
   *  the claimed cell id, or why not. Absent (a world without the claim door) = hints only, as before. */
  claimFor?(seat: string, now: Date): { ok: true; cell: string; line: string } | { ok: false; line: string };
  /** STEWARDS-LIVE — the wake after claimFor: the one claim-for door (kit/work-pull/claim-for) already claimed the shared
   *  wake ledger, so this only types into the pane. Absent = `wake` (a world whose claimFor does not touch the ledger). */
  wakeClaimed?(seat: string, cell: string, mailId: number): Promise<string> | string;
  /** Undo of claimFor: compare-and-set the cell's writer / owner `seat` → none (false = it is no longer the hand's). */
  unclaim?(cell: string, seat: string): boolean;
  /** SEAT-ASSIGN-ALERTS-TO-ASSIGNER: overdue SEAT-ASSIGN rows (from COS 미회신 alert or overdue assign mail) for DSP to release and reassign. */
  readOverdueAssigns?(now: Date): OverdueAssign[];
  assignAnswered?(msgId: number): boolean;
  /** SEAT-ASSIGN-ALERTS-TO-ASSIGNER: mark a COS 미회신 alert as handled once its overdue assignments are processed. */
  ackOverdueAssign?(alertId: number): void;
  /** SEAT-AREA-GUARD (graphs/policies/seat-roles.yaml · kit/seat-area seatTakesCell): may this hand be handed this cell?
   *  Absent = every pair fits (pre-policy). */
  seatFit?(seat: string, cell: Cell): { ok: true; rule: string; area?: boolean } | { ok: false; reason: string };
  /** HAND-POOL-LEDGER-SCALE — the demand signal (signal only): ready cells · idle hands · live hands, one fed-state row per
   *  observe. The guardian's hand-pool graph reads it and decides the scale. Absent = no signal. Fail-open. */
  recordDemand?(s: { ready: number; idle: number; hands: number; waitMinutes?: readonly number[] }): void;
  /** Organ `spawn-hand`: open/request an additional hand when ready cells wait with 0 idle hands. */
  spawnHand?(input: { ready: number; hands: number; backlog: number; target: string; now: Date }): Promise<{ ok: boolean; line: string; ref?: string }> | { ok: boolean; line: string; ref?: string };
  /** STUCK-HAND-DETECTION ⓐ — hands stuck on someone (open ✋ ⊕ work blocks ⊕ pane codes ⊕ screens, remote hosts included) and
   *  the fuel-exhausted providers seen on hand screens. Absent / throws = not measured (KPI blocked_hands «?»). */
  readStuck?(now: Date): Promise<StuckRead | null> | StuckRead | null;
  /** WORKER-UNIFY — the one worker census (src/worker/census.ts) the «일하는 손 비율» KPI is counted over (hands ⊕ ACP harness
   *  children). Absent / null = the KPI is unobservable this tick (never a fake ratio). */
  readCensus?(now: Date): Promise<WorkerCensus | null> | WorkerCensus | null;
  /** Plan audited owner releases from the same census used for dispatch. */
  staleOwners?(now: Date, version: string, census: WorkerCensus, marks: Record<string, string>, asking: ReadonlySet<string>): OwnerRelease[];
  /** The KPI file of working_hands_ratio (agent.yaml kpis · from working-hands.json). Absent = not written. */
  writeWorkingHands?(row: { at: string; version: string; rosterReady: number | null; kpi: { working_hands_ratio: number | null }; facet: WorkingHandsKpi; line: string }): void;
  /** SEATS-AND-GOALS-MEET: the fleet's waiting goals and free seats against the last look (kit/fleet-conductor/seat-wait). null = no fleet ledger. */
  lookAtSeats?(now: Date): { readonly row: SeatRow; readonly steps: readonly FlowStep[] } | null;
  /** The KPI file of seat_and_goal_min, with the steps already taken. */
  writeSeats?(row: SeatRow): void;
  /** Take the step: the named goals are placed first, or one repair opens for the hold. The conductor launches. */
  stepForSeats?(step: FlowStep, now: Date): void;
  /** FLEET-PLACES-BY-THE-DSP-LINE: this tick's line for the fleet (kit/dispatch/fleet-line) · `add` = goals named for the front now. */
  writeFleetLine?(now: Date, add?: ReadonlyArray<{ id: string; rule: string; why?: string }>): { urgent: number; refused: string[] } | void;
  /** DSP may make at most one bounded, audited share step after the fleet answer is read. */
  controlFleetShares?(now: Date, signal?: AbortSignal): Promise<{ changed: boolean; rolledBack: boolean; reason: string }>;
  /** The KPI file of blocked_hands (agent.yaml kpis · from blocked-hands.json). Absent = not written. */
  writeStuck?(row: { at: string; kpi: { blocked_hands: number; unobserved: number }; line: string }): void;
  /** HANDS-ACTIVE-POOL-WIRE: `hands.yaml active_pool` policy reader (absent = pre-policy, all hands eligible). */
  readActivePool?(): ActivePoolPolicy | null;
  readHostBrains?(now: Date): WorldHostBrains;
  /** OP-PHASE RECOVERY (kit/op-phase liveRecoveryHold): the run doctor's cause in force — its cells (and cells whose open PR is the
   *  cause's) are not assigned / claimed until the phase ends (the owner's fix first). Absent / null / throws = no hold. */
  readRecovery?(now: Date): RecoveryHold | null;
  /** ELAN-INTELLIGENCE-CONTRACT — explicit health of lease holders by seat (erroring · stale with why). Absent = only the body's own
   *  «holds a cell, no turn for unhealthy_lease_stale_min» reading. */
  readHandHealth?(now: Date): Readonly<Record<string, HolderHealth>> | null;
  /** ELAN-GAP-DSP — seats the census calls stalled (with or without a cell). Absent = only readCensus (if present) or no stalled-hand reading in this world. */
  readStalledHands?(now: Date): Promise<readonly string[] | null> | readonly string[] | null;
  /** Quarantined zombie hands excluded from stalled/stopped recovery (wired from liveQuarantinedHands in liveDeps). */
  readQuarantined?(now: Date): ReadonlySet<string> | readonly string[];
  /** DSP-ANSWER-ASKING-HANDS — seats whose latest work fact (fed-state type work) is a fresh `eln work next → empty`: the hand
   *  itself just asked for work and the door had nothing it may take unhinted. Proof of life newer than the pane census (no-pane ·
   *  blocked screen). Absent / null = not measured (the census alone, as before). */
  readAskingSeats?(now: Date, freshMin: number): ReadonlySet<string> | null;
  /** ELAN-INTELLIGENCE-CONTRACT (b) — a decision point (kit/elan-resident/decide elanDecide: fences → Jev → rule fallback).
   *  Absent = the rule alone (recorded as rule-fallback · «no decide port»). */
  decide?(input: ElanDecisionInput): Promise<ElanDecision>;
  /** LOOP-V4-WAVE2-DSP: wall/sim clock in ms for tick and thread budget enforcement (defaults to Date.now). */
  clock?(): number;
  /** LOOP-V4-WAVE2-DSP: this agent's `threads:` declaration (kit/loop-threads · absent = read agent.yaml). */
  threads?(): LoopThreadsDecl | null;
}

/** What readStuck hands the body (kit/stuck-hands). */
export interface StuckRead { readonly tally: StuckHandsTally; readonly line: string; readonly fuel: readonly { readonly host: string; readonly provider: string; readonly seat: string; readonly key: string }[] }

export const isReady = (c: Cell, closed: ReadonlySet<string>): boolean =>
  !(c.openPrs && c.openPrs.length > 0) && isSupplyReadyCell(c, { closed, includeEvidenceLane: true });

/** Pairs (pure): longest-idle unhinted hand ↔ highest-priority unhinted ready cell. */
export function pairs(hands: readonly Hand[], cells: readonly Cell[], hints: Record<string, Hint>): Array<{ hand: Hand; cell: Cell }> {
  return pairsFitting(hands, cells, hints);
}

/** SEAT-AREA-GUARD — the same pairing with a fit: each ready cell (priority order) → the longest-idle unhinted hand that fits
 *  it by area, else the longest-idle general hand (kit/seat-area pickByArea · absent fit = longest-idle hand ↔ top cell). */
function pairsFitting(hands: readonly Hand[], cells: readonly Cell[], hints: Record<string, Hint>, fit?: (seat: string, cell: Cell) => { ok: boolean; area?: boolean }): Array<{ hand: Hand; cell: Cell }> {
  const hintedSeats = new Set(Object.values(hints).map(h => h.seat.toUpperCase()));
  const closed = new Set(cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
  const idle = hands.filter(h => h.state === 'idle' && !h.judge && !h.cell && !hintedSeats.has(h.seat.toUpperCase()))
    .sort((a, b) => (a.since ?? Number.MAX_SAFE_INTEGER) - (b.since ?? Number.MAX_SAFE_INTEGER) || a.seat.localeCompare(b.seat));
  const ready = cells.filter(c => isReady(c, closed) && !hints[c.id])
    .sort((a, b) => (a.rank !== undefined && b.rank !== undefined ? a.rank - b.rank : (PRIORITY_RANK[a.priority ?? ''] ?? 3) - (PRIORITY_RANK[b.priority ?? ''] ?? 3)) || a.id.localeCompare(b.id));
  const out: Array<{ hand: Hand; cell: Cell }> = [];
  for (const cell of ready) {
    const i = pickByArea(idle, h => h.seat, fit ? seat => fit(seat, cell) : undefined);
    if (i < 0) continue;
    out.push({ hand: idle[i]!, cell });
    idle.splice(i, 1);
    if (!idle.length) break;
  }
  return out;
}

export const target = (cell: string, seat: string): string => `${cell}@${seat.toUpperCase()}`;
/** Seats the steward claimed a cell for within claim_hold_min (their work is in flight even if the pane still reads idle). */
const claimedSeats = (acted: Readonly<Record<string, string>>, nowMs: number, holdMin: number): Set<string> =>
  new Set(Object.entries(acted).filter(([k, at]) => k.startsWith('claim-for:') && nowMs - Date.parse(at) < holdMin * 60_000).map(([k]) => (parseTarget(k.slice('claim-for:'.length))?.seat ?? '')));
/** The guardian — the hand-pool owner (graphs/loop-agents/guardian/agent.yaml identity.address): an assignment failure is told
 *  to it as «not a scale-up» so it does not answer idle hands with more hands. */
const GUARDIAN = 'GUARDIAN';
const IDLE_FLOOR_MARK = 'idle-floor';

/** The steward's own hints a hand has not taken for claim_after_hint_min (the hand still idle, the cell still ready). */
function staleHints(hints: Record<string, Hint>, acted: Readonly<Record<string, string>>, hands: readonly Hand[], cells: readonly Cell[], nowMs: number, graceMin: number): Array<{ cell: Cell; hand: Hand; ageMin: number }> {
  const closed = new Set(cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
  return Object.entries(hints).flatMap(([cellId, h]) => {
    const at = acted[`assign:${target(cellId, h.seat)}`];
    const ageMin = at ? (nowMs - Date.parse(at)) / 60_000 : -1;
    const hand = hands.find(x => x.seat.toUpperCase() === h.seat.toUpperCase());
    const cell = cells.find(c => c.id === cellId);
    return ageMin >= graceMin && hand && hand.state === 'idle' && !hand.judge && !hand.cell && cell && isReady(cell, closed) ? [{ cell, hand, ageMin }] : [];
  });
}
export const parseTarget = (t: string): { cell: string; seat: string } | null => { const m = /^(.+)@([A-Za-z0-9._-]+)$/u.exec(t.trim()); return m ? { cell: m[1]!, seat: m[2]!.toUpperCase() } : null; };

/** SEAT-IDENTITY-WITHOUT-SEAT-STATE ⓓ (11-30: wake mails to folderless hands counted «sent» while 31–53 sat unread) — the
 *  receipt a steward mail expects: the recipient saw it. Deadline = kit/incident policy `readback.deadline_min.mail-seen`. */
const mailSeenReadback = (seat: string, mailId: number) => ({ action: 'mail-seen', target: seat.toUpperCase(), ref: `mail:${mailId}` });
/** DIGEST-REF (#47333 r1 should 2): ports.post answers `digest:<row>` when the card was parked/held — there is no mail row for the
 *  hand, so no wake and no mail-seen receipt (Number('digest:41') = NaN woke nobody). Only a numeric mail id wakes. */
const noWake = (id: number | string | null): string => (id === null ? 'mail deduped · no wake' : `mail parked (${id}) · no wake — no mail row`);

function legacyLessonExcludedSeats(text: string): string[] {
  const mentions = [...text.matchAll(/(?<![A-Z0-9._-])(HAND-[A-Z0-9]+(?:[._-][A-Z0-9]+)*)(?=\s|[（(]|$)/giu)];
  return mentions.flatMap((mention, index) => {
    // Keep a restriction in the same clause and attach it to the nearest preceding hand.
    const clause = text.slice(mention.index + mention[0].length, mentions[index + 1]?.index)
      .split(/[\n\r;!?。]|(?<!\.)\.(?!\.)/u, 1)[0] ?? '';
    return /(?:배정\s*제외|\bclaim-for\s+금지|제한)(?=$|[\s·,，)）])|^\s+excluded from (?:assignment|dispatch)\b/iu.test(clause)
      ? [mention[1]!]
      : [];
  });
}

export function createBody(env: BodyEnv, deps: DspDeps = liveDeps(env.stateRoot, env.card)): AgentBody {
  let lastHands: readonly Hand[] = []; let lastCells: readonly Cell[] = []; let lastHints: Record<string, Hint> = {}; let lastVersion = '';
  const memory = env.card?.id ? fileAgentMemory(env.stateRoot, env.card.id, env.card.supervisor) : null;
  let lastEligible: readonly Hand[] = [];
  const lessonBlocks = (): Map<string, string> => {
    const excluded = new Map<string, string>();
    if (!memory) return excluded;
    for (const lesson of memory.lessons()) {
      if (lesson.status !== 'active') continue;
      for (const seat of lesson.excludeSeats ?? legacyLessonExcludedSeats(lesson.text)) {
        excluded.set(seat.toUpperCase(), `Excluded by lesson ${lesson.id}`);
      }
    }
    return excluded;
  };
  const doorBlock = (seat: string, now: Date, fresh = false): string | null => {
    try { return deps.dispatchBlock?.(seat, now, fresh) ?? null; }
    catch { return 'Work-next facts unavailable'; }
  };
  const brainBlock = (hand: Hand | undefined, now: Date, hostBrains?: WorldHostBrains): string | null => {
    if (!hand?.host || !deps.readHostBrains) return null;
    try { return handBrainExclusion(hostBrains ?? deps.readHostBrains(now), hand.host, hand.brainFamily); }
    catch { return 'World ledger hand brain tags unavailable'; }
  };
  const recheck = (seat: string, now: Date): string | null =>
    lessonBlocks().get(seat) ?? brainBlock(lastHands.find(h => h.seat.toUpperCase() === seat.toUpperCase()), now)
    ?? doorBlock(seat, now, true);
  let lastExcluded = new Map<string, string>();
  let lastStale: Array<{ cell: Cell; hand: Hand; ageMin: number }> = [];
  let lastNoStart: Array<{ cell: string; seat: string; ageMin: number }> = [];
  let lastOverdueAssigns: OverdueAssign[] = [];
  let lastHold: RecoveryHold | null = null;
  let lastStuck: StuckRead | null = null;
  let lastSeats: { readonly row: SeatRow; readonly steps: readonly FlowStep[] } | null = null;
  let absent: OwnerRelease[] = [];
  let lastRelease: Array<UnhealthyLease & { readonly decision: ElanDecision }> = [];
  let lastStalled: string[] = [];
  let reapCandidates: string[] = [];
  const handedOff = new Set<string>();
  let lastRecover: Array<{ seat: string; cell: string; why: string }> = [];
  let lastStopped: Array<{ seat: string; cell: string | null; why: string; noPane: boolean }> = [];
  let fleetShareInFlight: Promise<{ changed: boolean; rolledBack: boolean; reason: string }> | null = null;
  type DspThreadId = 'assign' | 'claim';
  const clock = (): number => deps.clock?.() ?? Date.now();
  const readPolicy = (key: string): number | null => {
    try { const v = pn(key); return typeof v === 'number' && Number.isFinite(v) ? v : null; }
    catch { return null; }
  };
  let tickStartMs = clock();
  let tickBudgetSec: number | null = null;
  let tickDecl: LoopThreadsDecl | null = null;
  let threadCounters: Record<DspThreadId, { usedMs: number; done: number; deferred: number; lagMin: number | null; budgetSec: number }> = {
    assign: { usedMs: 0, done: 0, deferred: 0, lagMin: null, budgetSec: 0 },
    claim: { usedMs: 0, done: 0, deferred: 0, lagMin: null, budgetSec: 0 },
  };
  let lastThreadOver: Record<string, number> = {};
  let tickTouched = new Set<string>(); // DSP-ASSIGN-PAIRING-FAIL: hands this tick's assign already took (one pairing per hand per tick)
  // DSP-ASSIGN-OBSERVE-STARVE (12-10 11:30Z 실측: tick used 399 s of 45 · assign used 0.1 s of its 25 s · done 1 · «행동 1/7» every
  // tick · idle_hands_with_ready_cells 9): the tick clock started at observe, so a slow observe (⊕ the elan brain turn) left the
  // threads «budget spent» before they ran — only the progress-floor item got through. The threads' clock now starts when the act
  // phase first asks for budget: observe time is reported (onTickEnd usedSec) but never charged to a thread.
  let actStartMs: number | null = null;
  const budgetLeftMs = (threadId: DspThreadId): number => {
    if (actStartMs === null) actStartMs = clock();
    const tickLeft = tickBudgetSec !== null && tickBudgetSec > 0 ? tickBudgetSec * 1000 - (clock() - actStartMs) : Number.POSITIVE_INFINITY;
    const threadSpecBudget = threadCounters[threadId].budgetSec;
    const threadLeft = threadSpecBudget > 0 ? threadSpecBudget * 1000 - threadCounters[threadId].usedMs : Number.POSITIVE_INFINITY;
    return Math.min(tickLeft, threadLeft);
  };
  const runThreaded = async (threadId: DspThreadId, targetName: string, work: () => Promise<ActionResult> | ActionResult): Promise<ActionResult> => {
    // DSP-ASSIGN-THREAD-STALL (12-09 16:0x · 602–694분 적체): a slow observe (⊕ the elan brain turn inside it) used to leave
    // every assign «budget spent» before its first item, which kept acted-0 open, which called the brain again (a spiral).
    // Progress floor: a thread's FIRST item of a tick always runs, even when the tick budget (or the wall slice) is already
    // spent. Only later items defer. The budget clock itself starts at the act phase (DSP-ASSIGN-OBSERVE-STARVE) so a slow
    // observe is reported but not charged — the floor is what still guarantees the first item when that budget is gone.
    if (actStartMs === null) actStartMs = clock();
    if (threadCounters[threadId].done > 0 && (!tickHasTime() || budgetLeftMs(threadId) <= 0)) {
      threadCounters[threadId].deferred += 1;
      return { ok: false, deferred: true, line: `${targetName}: ${threadId} 쓰레드/틱 예산 소진 — 다음 틱으로 미룸` };
    }
    const t0 = clock();
    try {
      const res = await work();
      if (!res.deferred) threadCounters[threadId].done += 1;
      return res;
    } finally {
      threadCounters[threadId].usedMs += Math.max(0, clock() - t0);
    }
  };
  const heldWhy = (c: Cell): string | null => recoveryCovers(lastHold, c.id, c.openPrs ?? []);
  const stuckOf = async (asked: Promise<StuckRead | null> | null, now: Date, afterMin: number | null, facts: string[]): Promise<{ key: string; owner: string; detail: string; refs: string[] }[]> => {
    if (!asked) return [];
    const read = await asked;
    lastStuck = read;
    if (!read) { facts.push('막힌 손을 읽지 못함 — blocked_hands 모름'); return []; }
    facts.push(read.line);
    try { deps.writeStuck?.({ at: now.toISOString(), kpi: { blocked_hands: read.tally.count, unobserved: read.tally.unobserved.length }, line: read.line }); } catch { /* the KPI file is a reading, never a blocker */ }
    const late = afterMin === null ? [] : blockedHandsIncidents(read.tally, afterMin).map(i => ({ ...i, refs: [`loop:${AGENT_ID}`, 'stuck-hands'] }));
    const fuel = read.fuel.map(f => ({ key: f.key, owner: GUARDIAN, detail: `손 화면 연료 소진 — ${f.host} ${f.provider} (${f.seat} 화면) · 그 호스트 손에 다른 공급자로 · ${AGENT_ID}`, refs: [`loop:${AGENT_ID}`, `seat:${f.seat}`] }));
    if (fuel.length) facts.push(`연료 소진 ${fuel.map(f => f.key).join(' · ')} → ${GUARDIAN}`);
    return [...late, ...fuel];
  };
  return {
    async observe(ctx): Promise<Observation> {
      tickStartMs = clock();
      actStartMs = null;
      tickBudgetSec = ctx.state ? readPolicy('tick_budget_sec') : null;
      tickDecl = ctx.state
        ? (deps.threads ? deps.threads() : (() => { try { return readLoopThreads(env.card.id, cardsRoot()); } catch { return null; } })())
        : null;
      const specBudget = (id: DspThreadId): number =>
        tickDecl?.threads.find(t => t.id === id)?.budgetSec ?? (ctx.state ? (readPolicy(`thread_${id}_budget_sec`) ?? 0) : 0);
      threadCounters = {
        assign: { usedMs: 0, done: 0, deferred: 0, lagMin: null, budgetSec: specBudget('assign') },
        claim: { usedMs: 0, done: 0, deferred: 0, lagMin: null, budgetSec: specBudget('claim') },
      };
      lastThreadOver = {};
      absent = [];
      tickTouched = new Set<string>();
      const nowMs = ctx.now.getTime();
      const askingMin = readPolicy('asking_fresh_min');
      const askingSeats: ReadonlySet<string> = (() => {
        if (!deps.readAskingSeats || askingMin === null || !(askingMin > 0)) return new Set<string>();
        try { return deps.readAskingSeats(ctx.now, askingMin) ?? new Set<string>(); } catch { return new Set<string>(); }
      })();
      const facts: string[] = [];
      // Before the hands: reading them takes a minute, and a tick that is cut off there must still leave this look.
      lastSeats = null;
      try {
        lastSeats = deps.lookAtSeats?.(ctx.now) ?? null;
        if (lastSeats) {
          const { row, steps } = lastSeats, waits = Object.entries(row.held ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => `${c} ${n}`).join(' · ');
          facts.push(`함대 빈자리 ${row.free ?? '못 잼'} · 기다리는 골 ${row.waiting} · 함께 있던 시간 ${row.kpi.seat_and_goal_min ?? '못 잼'}분${waits ? ` · 오래 막은 까닭 ${waits}` : ''}${steps.map(s => ` → ${s.code}: ${s.way}`).join('')}`);
          if (ctx.level === 'live') deps.writeSeats?.(row);
        }
      } catch (e) { facts.push(`함대 자리를 읽지 못함 — ${String(e).slice(0, 100)}`); }
      // The fleet places by this line. Written before the hands are read: a tick that is cut off there still renews it.
      if (ctx.level === 'live') try { const said = deps.writeFleetLine?.(ctx.now); if (said && (said.urgent || said.refused.length)) facts.push(`급한 골 ${said.urgent}개를 앞줄에${said.refused.length ? ` · 받지 않은 표시: ${said.refused.join(' / ').slice(0, 200)}` : ''}`); } catch (e) { facts.push(`함대 줄을 쓰지 못함 — ${String(e).slice(0, 100)}`); }
      if (ctx.level === 'live' && deps.controlFleetShares) try {
        if (fleetShareInFlight) {
          facts.push('fleet_share: previous control is still running; this tick made no second call · 함대 몫');
        } else {
          const abort = new AbortController();
          const run = Promise.resolve().then(() => deps.controlFleetShares!(ctx.now, abort.signal));
          let tracked!: Promise<{ changed: boolean; rolledBack: boolean; reason: string }>;
          const finish = () => { if (fleetShareInFlight === tracked) fleetShareInFlight = null; };
          tracked = run.then(value => { finish(); return value; }, error => { finish(); throw error; });
          fleetShareInFlight = tracked;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timedOut = new Promise<{ changed: false; rolledBack: false; reason: string }>(resolve => {
            timer = setTimeout(() => resolve({ changed: false, rolledBack: false, reason: 'share control timed out' }), 5000); // Bound share control to five seconds so a late controller cannot hold the steward tick.
          });
          const shares = await Promise.race([tracked, timedOut]);
          if (timer) clearTimeout(timer);
          if (shares.reason === 'share control timed out') abort.abort();
          facts.push(`fleet_share: ${shares.reason} · 함대 몫`);
        }
      } catch (e) { facts.push(`fleet_share: control failed safely — ${String(e).slice(0, 100)} · 함대 몫`); }
      // Asked side by side. A late one is answered by its last value (an assignment reads its hand again before it acts).
      const stuckAsked = deps.readStuck
        ? (ctx.ask ? ctx.ask('stuck-hands', () => deps.readStuck!(ctx.now)).then(a => a.value) : tickRead(Infinity, () => deps.readStuck!(ctx.now)).catch(() => null))
        : null;
      const hands = answerAskingHands(ctx.ask ? (await ctx.ask('hands', () => deps.readHands(ctx.now))).value : await tickRead(Infinity, () => deps.readHands(ctx.now)), askingSeats);
      const board = deps.readCells();
      const hints = deps.readHints(ctx.now) ?? {};
      const activePool = deps.readActivePool ? (() => { try { return deps.readActivePool!(); } catch { return null; } })() : null;
      lastHands = hands ?? []; lastCells = board?.cells ?? []; lastHints = hints; lastVersion = board?.version ?? '';
      lastEligible = []; lastExcluded = new Map(); lastStale = []; lastNoStart = []; lastOverdueAssigns = [];
      lastHold = deps.readRecovery ? (() => { try { return deps.readRecovery!(ctx.now); } catch { return null; } })() : null;
      if (askingSeats.size) facts.push(`일 달라는 손 ${askingSeats.size}(${[...askingSeats].sort().join('·')}) — 최근 eln work next 빈손 · 화면 판독보다 우선(멈춤 아님)`);
      lastStuck = null; lastRelease = []; lastStalled = []; reapCandidates = []; lastRecover = []; lastStopped = [];
      if (!hands) facts.push('손 풀(hand pool) 을 읽지 못함 — KPI 모름');
      if (!board) facts.push('체크리스트를 읽지 못함 — KPI 모름');
      // ELAN-INTELLIGENCE-CONTRACT (c): an unread KPI carries its reason (never a bare `?`)
      if (!hands || !board) return { kpi: null, subjects: [], facts, unobservable: [!hands ? 'hand pool unreadable' : '', !board ? 'release checklist unreadable' : ''].filter(Boolean).join(' · ') } as ElanObservation;
      const poolFilter = filterByActivePool(hands, hints, activePool);
      lastExcluded = new Map(poolFilter.excluded.map((e) => [e.seat.toUpperCase(), e.reason]));
      const hintedSeats = new Set(Object.values(hints).map(h => h.seat.toUpperCase()));
      const closed = new Set(board.cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
      const claimed = deps.claimFor ? claimedSeats(ctx.state.acted, nowMs, pn('claim_hold_min')) : new Set<string>();
      for (const [seat, reason] of lessonBlocks()) lastExcluded.set(seat, reason);
      // Read the ledger once for candidate planning and again before a dispatch side effect.
      const hostBrains = (() => { try { return deps.readHostBrains?.(ctx.now); } catch { return null; } })();
      const idle = poolFilter.eligible.filter(h => h.state === 'idle' && !h.judge && !h.cell && !claimed.has(h.seat.toUpperCase())).filter(h => {
        const seat = h.seat.toUpperCase();
        const brainReason = hostBrains === null && h.host
          ? 'World ledger hand brain tags unavailable'
          : brainBlock(h, ctx.now, hostBrains ?? undefined);
        const reason = lastExcluded.get(seat) ?? brainReason ?? doorBlock(seat, ctx.now);
        if (reason) {
          lastExcluded.set(seat, reason);
          facts.push(`Dispatch skipped ${seat}: ${reason}`);
        }
        return !reason;
      });
      lastEligible = idle;
      if (poolFilter.excluded.length) {
        facts.push(`활성 풀 제외 ${poolFilter.excluded.length}(${poolFilter.excluded.slice(0, 6).map((e) => e.seat).join('·')})`);
      }
      lastStale = !deps.claimFor ? [] : staleHints(hints, ctx.state.acted, idle, board.cells, nowMs, pn('claim_after_hint_min')).filter(x => !heldWhy(x.cell));
      if (lastHold) { const n = board.cells.filter(c => isReady(c, closed) && heldWhy(c)).length; facts.push(`수습 국면 — 원인 ${lastHold.cause}(주인 ${lastHold.owner}) 의 준비 칸 ${n} 배정 중지`); }
      lastNoStart = !deps.claimFor ? [] : claimedWithoutTurn(ctx.state.acted, hands, nowMs, pn('claim_start_min'), pn('claim_hold_min'));
      try {
        const rawOverdue = deps.readOverdueAssigns?.(ctx.now) ?? [];
        const boardMap = new Map(board.cells.map(c => [c.id, c]));
        const held = (r: OverdueAssign): boolean | null => {
          const c = boardMap.get(r.cell);
          return r.answered ? false : c ? c.status === 'yellow' && (c.owner ?? '').split('/')[0]!.toUpperCase() === r.seat.toUpperCase() : null;
        };
        lastOverdueAssigns = rawOverdue.filter(r => held(r) === true);
        const left = new Set(rawOverdue.filter(r => held(r) !== false).map(r => r.alertId));
        for (const id of new Set(rawOverdue.map(r => r.alertId))) if (id !== undefined && !left.has(id)) deps.ackOverdueAssign?.(id);
      } catch { lastOverdueAssigns = []; }
      if (lastOverdueAssigns.length) facts.push(`배정 미회신 ${lastOverdueAssigns.length}건(${lastOverdueAssigns.map(x => `${x.cell}@${x.seat}`).join('·')}) → 풀고 재배정`);
      const idleFree = idle.filter(h => !hintedSeats.has(h.seat.toUpperCase()));
      const ready = board.cells.filter(c => isReady(c, closed));
      const readyFree = ready.filter(c => !hints[c.id]);
      const idleMin = Math.round(idle.reduce((s, h) => s + (h.since ? Math.max(0, nowMs - h.since) / 60_000 : 0), 0));
      const held = ready.filter(c => c.coordinatorHeld).length;
      const judgeLane = board.cells.filter(c => c.status === 'yellow' && c.lane === 'judge').length;
      if (ctx.state) {
        const marks = (ctx.state.marks ??= {});
        const prefix = 'impl-ready:';
        const stillReady = new Set(readyFree.map(c => `${prefix}${board.version}/${c.id}`));
        for (const key of Object.keys(marks)) {
          if (key.startsWith(prefix) && !stillReady.has(key)) delete marks[key];
        }
        // The board provides readiness, but no transition timestamp. Measure from first observation.
        const waitMinutes = [...stillReady].flatMap(key => queueAgeMinutes(nowMs, marks[key] ??= ctx.now.toISOString()));
        // DSP-ASSIGN-THREAD-STALL: the assign thread's lag is a PAIRING lag — how long an idle eligible hand and a ready cell
        // have waited side by side. Ready cells with no idle hand are a hand shortage (working_hands facet supply → GUARDIAN),
        // not this thread's backlog (12-09: 694분 «적체» = 222 ready cells · 0 idle hands → RUN-DOCTOR → OP, wrong owner).
        const idleWaits = idle.map(h => (h.since ? Math.max(0, nowMs - h.since) / 60_000 : Number.POSITIVE_INFINITY));
        const pairLag = waitMinutes.length && idle.length ? Math.min(Math.max(0, ...waitMinutes), Math.max(...idleWaits)) : 0;
        threadCounters.assign.lagMin = Math.round(pairLag * 10) / 10;
        if (deps.recordDemand) {
          try { deps.recordDemand({ ready: ready.length, idle: idle.length, hands: hands.filter(h => h.state !== 'no-pane' && !h.judge).length, waitMinutes }); }
          catch { /* a signal never blocks the tick */ }
        }
      } else {
        threadCounters.assign.lagMin = readyFree.length === 0 ? 0 : null;
      }
      facts.push(`판 ${board.version} · 놀고 있는 손 ${idle.length}(힌트 대기 ${idle.length - idleFree.length}) · 준비 칸 ${ready.length}(조율자 보유 ${held} · 힌트 ${ready.length - readyFree.length}) · 유휴 손-분 ${idleMin}${judgeLane ? ` · 판정 줄(a) ${judgeLane} 제외(JUD)` : ''}`);
      // «일하는 손 비율» (대표 CROWN-20261203-1700 · A = DSP · C = RUN-DOCTOR · GUARDIAN) — the census over every worker that can
      // take a cell, ready = the cells this tick may assign (a recovery hold's cells are not ready work)
      const censusSnap = await (async () => {
        if (!deps.readCensus) return null;
        try { return await tickRead(Infinity, () => deps.readCensus!(ctx.now)); } catch { return null; }
      })();
      if (censusSnap && deps.staleOwners && ctx.state) {
        try {
          absent = deps.staleOwners(ctx.now, board.version, censusSnap, ctx.state.marks ??= {}, askingSeats);
          if (absent.length) facts.push(`Dead owners without leases: ${absent.length} cells`);
        } catch (error) { facts.push(`Owner release deferred: ${String(error).slice(0, 200)}`); }
      }
      const available = ready.filter(x => !heldWhy(x));
      const working = censusSnap ? censusWorkingHands(censusSnap, available.length) : null;
      if (working) {
        const line = formatWorkingHandsLine(working);
        facts.push(line);
        const rosterReady = available.some(x => x.roster === undefined) ? null : available.filter(x => x.roster).length;
        try { deps.writeWorkingHands?.({ at: ctx.now.toISOString(), version: board.version, rosterReady, kpi: { working_hands_ratio: working.ratio }, facet: working, line }); } catch { /* a reading, never a blocker */ }
      } else if (deps.readCensus) facts.push('일하는 손 비율 모름 — 워커 센서스를 읽지 못함');
      const subjects: Subject[] = [
        ...idleFree.map(h => ({ id: h.seat, kind: 'idle-hand', summary: `idle${h.since ? ` ${Math.round((nowMs - h.since) / 60_000)}분` : ''}`, ...(h.since ? { ageMin: (nowMs - h.since) / 60_000 } : {}) })),
        ...readyFree.slice(0, 10).map(c => ({ id: c.id, kind: 'ready-cell', summary: `${c.priority ?? '-'} ${c.title.slice(0, 60)}` })),
        ...Object.entries(hints).map(([cell, h]) => ({ id: target(cell, h.seat), kind: lastStale.some(x => x.cell.id === cell) ? 'hint-stale' : 'hinted', summary: `until ${h.until.slice(11, 16)}Z` })),
      ];
      if (lastStale.length) facts.push(`안 잡힌 힌트 ${lastStale.length}(${pn('claim_after_hint_min')}분+) → 대신 잡음`);
      if (lastNoStart.length) facts.push(`대신 잡았는데 턴 없음 ${lastNoStart.length}(${pn('claim_start_min')}분+) → 풀어서 다음 손`);
      // ASSIGN-ACTIVE ②: idle panes ≥ idle_floor_hands next to ready cells for idle_floor_min → an incident to the guardian:
      // «assignment failed, not a scale-up» (assign first, add hands after). The clock lives in the agent state (marks).
      const idlePanes = hands.filter(h => h.state === 'idle' && !h.judge).length;
      // a bare observe (no runtime state or no policy context — replay harnesses driving the body directly) keeps no clock:
      // it reads no floor policy rather than inventing one (bodies hold no default)
      const floor = ctx.state ? (() => { try { return { hands: pn('idle_floor_hands'), min: pn('idle_floor_min') }; } catch { return null; } })() : null;
      const marks: Record<string, string> = floor ? (ctx.state.marks ??= {}) : {};
      const floorOn = !!floor && ready.length > 0 && idlePanes >= floor.hands;
      if (!floorOn) delete marks[IDLE_FLOOR_MARK];
      else marks[IDLE_FLOOR_MARK] ??= ctx.now.toISOString();
      const floorMin = floorOn ? (nowMs - Date.parse(marks[IDLE_FLOOR_MARK]!)) / 60_000 : 0;
      const incidents = floor && floorOn && floorMin >= floor.min ? [{ key: 'assign-failure:idle-hands-with-ready-cells', owner: GUARDIAN,
        detail: `증설이 아니라 배정 실패 — 쉬는 손 ${idlePanes} · 준비 칸 ${ready.length} · ${Math.round(floorMin)}분 지속(판 ${board.version} · 힌트 ${Object.keys(hints).length} · 안 잡힌 힌트 ${lastStale.length} · 턴 없는 대신 잡기 ${lastNoStart.length}) · 손 풀 증설 전에 배정 문(hint → claim-for → work next WIP) 점검 · ${AGENT_ID}`,
        refs: [`loop:${AGENT_ID}`] }] : [];
      if (incidents.length) facts.push(`배정 실패 사건 → ${GUARDIAN}(쉬는 손 ${idlePanes} · ${Math.round(floorMin)}분)`);
      // STUCK-HAND-DETECTION ⓐ — a hand waiting on someone is not «idle with no ready cell = met»: count it apart (KPI
      // blocked_hands · target 0) · past blocked_hands_incident_min → one incident per awaited owner (the ledger raises its card)
      // · a fuel-exhausted provider on a hand screen → the guardian's incident fuel-exhausted:<host>:<provider>.
      const stuckIncidents = await stuckOf(stuckAsked, ctx.now, ctx.state ? (() => { try { return pn('blocked_hands_incident_min'); } catch { return null; } })() : null, facts);
      const claimAges = [...lastStale.map(x => x.ageMin), ...lastNoStart.map(x => x.ageMin), ...lastRelease.map(x => x.ageMin)];
      threadCounters.claim.lagMin = claimAges.length ? Math.round(Math.max(0, ...claimAges) * 10) / 10 : 0;
      const threadBacklogIncidents: Array<{ key: string; owner: string; detail: string; severity?: string; refs?: readonly string[] }> = [];
      if (ctx.state && tickDecl) {
        const stateMarks = (ctx.state.marks ??= {});
        const prevOver: Record<string, number> = {};
        for (const spec of tickDecl.threads) {
          const parsed = Number.parseInt(stateMarks[`thread-over:${spec.id}`] ?? '0', 10);
          if (Number.isFinite(parsed) && parsed > 0) prevOver[spec.id] = parsed;
        }
        const prelimStats: ThreadStat[] = [
          { id: 'assign', usedSec: 0, budgetSec: threadCounters.assign.budgetSec, lagMin: threadCounters.assign.lagMin, done: 0, deferred: 0 },
          { id: 'claim', usedSec: 0, budgetSec: threadCounters.claim.budgetSec, lagMin: threadCounters.claim.lagMin, done: 0, deferred: 0 },
        ];
        const backlog = threadBacklog(env.card.id, tickDecl, prelimStats, prevOver);
        lastThreadOver = backlog.next;
        for (const [k, count] of Object.entries(backlog.next)) stateMarks[`thread-over:${k}`] = String(count);
        threadBacklogIncidents.push(...backlog.incidents);
        facts.push(`쓰레드 · assign 지연 ${threadCounters.assign.lagMin ?? '?'}분 · claim 지연 ${threadCounters.claim.lagMin ?? '?'}분${backlog.over.length ? ` · 목표 넘김 ${backlog.over.join(',')}` : ''}`);
      }
      const all = [...incidents, ...stuckIncidents, ...threadBacklogIncidents];
      const unobserved = hands.filter(h => h.unobserved);
      if (unobserved.length) facts.push(`원장에 있으나 관측 못 한 손 ${unobserved.length}(${[...new Set(unobserved.map(h => h.host ?? '?'))].join('·')} 패널 목록 없음) — 쉬는 손으로 세지 않음`);
      // ELAN-INTELLIGENCE-CONTRACT organ release-unhealthy-lease: a hand holding a cell (WIP 1) that is erroring or has no turn for
      // unhealthy_lease_stale_min — the decision point asks Jev (site elan.dsp.lease-holder) · the rule releases at
      // unhealthy_lease_release_min (fallback only) · the receipt names the path
      const policies = ctx.state ? (() => { try { return { stale: pn('unhealthy_lease_stale_min'), release: pn('unhealthy_lease_release_min') }; } catch { return null; } })() : null;
      const health: Record<string, HolderHealth> = {};
      // a stuck-hands status / screen signal (the pane itself says blocked · error screen) = erroring · explicit signals win
      for (const h of (lastStuck as StuckRead | null)?.tally.hands ?? []) if (h.sources.some(x => x === 'status' || x === 'screen')) health[h.seat.toUpperCase()] = { state: 'erroring', why: `${h.seat} ${h.why ?? 'blocked screen'} (${h.sources.join('·')})`, sinceMs: nowMs - h.ageMs };
      try { Object.assign(health, deps.readHandHealth?.(ctx.now) ?? {}); } catch { /* a health signal is an extra */ }
      const unhealthy = policies ? unhealthyLeases(hands, health, nowMs, policies.stale) : [];
      const declined: Record<string, string> = {};
      const decisionCursor = 'tick-budget:lease-decisions';
      const first = unhealthy.findIndex(u => JSON.stringify([u.item, u.seat]) === marks[decisionCursor]);
      const decisions = first < 0 ? unhealthy : [...unhealthy.slice(first), ...unhealthy.slice(0, first)];
      delete marks[decisionCursor];
      for (const u of decisions) {
        if (!tickHasTime()) {
          marks[decisionCursor] = JSON.stringify([u.item, u.seat]);
          break;
        }
        const rule = (): { choice: string; why: string } => (u.ageMin >= policies!.release
          ? { choice: 'release-and-retarget', why: `${u.state} ${Math.round(u.ageMin)}m ≥ ${policies!.release}m` }
          : { choice: 'keep-waiting', why: `${u.state} ${Math.round(u.ageMin)}m < ${policies!.release}m` });
        const input: ElanDecisionInput = { site: 'elan.dsp.lease-holder', choices: LEASE_HOLDER_CHOICES, fenceAnswer: 'ask-owner', rule,
          state: { holder: { seat: u.seat, state: u.state, why: u.why, ageMin: Math.round(u.ageMin) }, cell: u.item, board: { idle: idle.length, ready: ready.length } } };
        let d: ElanDecision;
        try { d = deps.decide ? await tickRead(Infinity, () => deps.decide!(input)) : (() => { const r = rule(); return { site: input.site, choice: r.choice, path: 'rule-fallback' as const, confidence: null, why: `no decide port · rule: ${r.why}`, fenced: [] }; })(); }
        catch (e) { const r = rule(); d = { site: input.site, choice: r.choice, path: 'rule-fallback', confidence: null, why: `decide threw ${String(e).slice(0, 60)} · rule: ${r.why}`, fenced: [] }; }
        facts.push(`임대 주인 ${u.seat}(${u.item}) ${u.state} ${Math.round(u.ageMin)}분 — 결정 ${d.choice} [${d.path}${d.confidence !== null ? ` p=${d.confidence.toFixed(2)}` : ''}] ${d.why}`);
        if (d.choice === 'release-and-retarget') lastRelease.push({ ...u, decision: d });
        else declined['release-unhealthy-lease'] = `${u.item}@${u.seat}: ${d.choice} (${d.path} · ${d.why})`.slice(0, 200);
      }
      if (!unhealthy.length) declined['release-unhealthy-lease'] = policies ? `no lease holder erroring or stale ≥ ${policies.stale}m` : 'no policy context (bare observe)';
      // ELAN-GAP-DSP & ELAN-GAP-DSP-DBA2C892 & ELAN-GAP-DSP-DA7ED0B0:
      // 1) Stopped (no-pane) & stuck/blocked hands route to recover-stopped-hand.
      // 2) Remaining no-cell stalled hands pair onto free ready cells via requeue-stalled-hand.
      // 3) Remaining stalled hands (holding a cell not already taken by release-unhealthy-lease, or no ready cell to requeue) recover via recover-stalled-hand.
      const unhealthySeats = new Set(unhealthy.map(u => u.seat.toUpperCase()));
      const judgeSeats = new Set(hands.filter(h => h.judge).map(h => h.seat.toUpperCase()));
      const quarantinedSeats = new Set([...(deps.readQuarantined?.(ctx.now) ?? [])].map(s => s.toUpperCase()));
      const isExcludedStalledSeat = (seatRaw: string): boolean => {
        const s = seatRaw.toUpperCase();
        return !s || judgeSeats.has(s) || isJudgeHand(s) || quarantinedSeats.has(s);
      };
      const handBySeat = new Map(hands.filter(h => !h.judge).map(h => [h.seat.toUpperCase(), h] as const));
      const stoppedMap = new Map<string, { seat: string; cell: string | null; why: string; noPane: boolean }>();
      const heldCellOf = (seat: string): string | null =>
        hands.find(h => h.seat.toUpperCase() === seat)?.cell
        ?? board.cells.find(c => !c.coordinatorHeld && c.status !== 'green' && c.status !== 'done' && c.owner?.toUpperCase() === seat)?.id
        ?? null;
      const addStopped = (seatRaw: string, cell: string | null, why: string, opts?: { noPane?: boolean; ageMin?: number | null }) => {
        const seat = seatRaw.toUpperCase();
        // Skip every seat governed by release-unhealthy-lease (including keep-waiting/ask-owner) plus judge/quarantined seats.
        if (!seat || unhealthySeats.has(seat) || isExcludedStalledSeat(seat) || stoppedMap.has(seat)) return;
        const known = handBySeat.get(seat);
        const noPane = Boolean(opts?.noPane || known?.state === 'no-pane');
        // The hand pool can miss a cell whose board owner is this seat (whether or not a pane remains).
        const resolvedCell = cell ?? known?.cell ?? heldCellOf(seat);
        // DSP-ACTS-ON-REAL-HANDS: a seat without a pane is a hand only while it holds a cell. An empty one is a registry row, whichever
        // reading named it: 12-22, 23 of 28 acts went to eight of them (mail nobody reads · wake skipped), the same ready cells every tick.
        if (noPane && !resolvedCell) return;
        const ageMin = opts?.ageMin ?? (known?.since !== undefined ? (nowMs - known.since) / 60_000 : null);
        if (!noPane && resolvedCell && policies && ageMin !== null && ageMin < policies.release) return;
        stoppedMap.set(seat, { seat, cell: resolvedCell, why, noPane });
      };
      for (const h of hands) if (h.state === 'no-pane' && !h.judge && !isJudgeHand(h.seat) && !h.unobserved) addStopped(h.seat, h.cell ?? null, `${h.seat} stopped (no-pane)`, { noPane: true });
      for (const s of (lastStuck as StuckRead | null)?.tally.hands ?? []) if (!askingSeats.has(s.seat.toUpperCase())) addStopped(s.seat, null, `${s.seat} blocked ${Math.round(s.ageMs / 60_000)}m (${s.sources.join('·')})`, { ageMin: s.ageMs / 60_000 });

      // Only the joined hand pool establishes a reachable seat. A registry id is not a pane address.
      const liveHand = (seat: string): boolean => {
        const h = handBySeat.get(seat.toUpperCase());
        return !!h && !h.unobserved && h.state !== 'no-pane' && !isExcludedStalledSeat(seat);
      };
      const rawStalledNamed = await (async () => { try { return (await tickRead(Infinity, async () => deps.readStalledHands?.(ctx.now))) ?? null; } catch { return null; } })();
      const stalledNamed = rawStalledNamed?.filter(liveHand) ?? null;
      const stalledProfiles = censusSnap?.profiles.filter(p => p.state === 'stalled' || p.stalled);
      const stalledHands = stalledProfiles?.filter(p => p.body === 'hand' && liveHand(p.seat ?? p.id));
      const censusStalled = stalledHands?.map(p => p.seat ?? p.id) ?? null;
      reapCandidates = (stalledProfiles ?? []).filter(p => p.body === 'harness-child' && !handBySeat.has(p.id.toUpperCase())).map(p => p.id);
      if (reapCandidates.length) facts.push(`손 풀 밖 멈춘 하니스 자식 ${reapCandidates.length}건 → ${GUARDIAN} 생존 확인·정리`);
      const stoppedEmergency = idle.length === 0 && ready.length > 0 && (stoppedMap.size > 0 || Boolean(lastStuck));
      if (stoppedEmergency) {
        for (const p of stalledHands ?? []) {
          addStopped(p.seat ?? p.id, p.cell, `${p.seat ?? p.id} stalled in census${p.cell ? ` holding ${p.cell}` : ''}`);
        }
        for (const seat of stalledNamed ?? []) addStopped(seat, null, `${seat} stalled`);
      }
      const hasStalledSource = stalledNamed !== null || censusStalled !== null;
      const allStalled = hasStalledSource ? [...new Set([...(stalledNamed ?? []), ...(censusStalled ?? [])].map(s => s.toUpperCase()))].sort() : [];
      const closedForStalled = new Set(board.cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
      const stalledPool = board.cells.filter(c => isReady(c, closedForStalled) && !hints[c.id] && !heldWhy(c));
      lastStalled = stoppedEmergency ? [] : allStalled.filter(s => !unhealthySeats.has(s) && !stoppedMap.has(s) && !heldCellOf(s));
      const requeuedSeats = new Set(lastStalled.slice(0, stalledPool.length));
      lastStopped = [...stoppedMap.values()].sort((a, b) => a.seat.localeCompare(b.seat));
      const stoppedSeats = new Set(lastStopped.map(s => s.seat.toUpperCase()));
      lastRecover = allStalled
        .filter(s => !unhealthySeats.has(s) && !requeuedSeats.has(s) && !stoppedSeats.has(s))
        .map(seat => {
          const held = heldCellOf(seat);
          return held
            ? { seat, cell: held, why: `${seat} stalled holding ${held} — unclaim & wake to lift working_hands_ratio` }
            : { seat, cell: 'HAND-POOL', why: `${seat} stalled with no ready cell to requeue — wake & re-arm to lift working_hands_ratio` };
        });
      if (requeuedSeats.size) facts.push(`멈춘 손 ${requeuedSeats.size}(${[...requeuedSeats].join('·')}) — 쥔 칸 없음 · unclaim 대상 없음 → requeue-stalled-hand`);
      if (lastRecover.length) facts.push(`멈춘 손 복구 대상 ${lastRecover.length}(${lastRecover.map(r => `${r.cell}@${r.seat}`).join('·')}) → recover-stalled-hand`);
      if (lastStopped.length) facts.push(`멈춤·막힘 손 ${lastStopped.length}(${lastStopped.map(s => s.seat).join('·')}) → recover-stopped-hand`);
      if (!requeuedSeats.size) declined['requeue-stalled-hand'] = !hasStalledSource ? 'no stalled-hand reading in this world' : !lastStalled.length ? 'no stalled hand without a cell' : 'no unhinted ready cell for requeue';
      if (!lastRecover.length) declined['recover-stalled-hand'] = !hasStalledSource ? 'no stalled-hand reading in this world' : !allStalled.length ? 'no stalled hand to recover' : unhealthySeats.size ? 'covered by release-unhealthy-lease' : 'covered by requeue-stalled-hand';
      if (!lastStopped.length) declined['recover-stopped-hand'] = 'no stopped, stalled, or blocked hands needing recovery';
      // declines with reasons (the contract: a breached KPI's organ acts or says why — never silence)
      const pairsNow = pairsFitting(idle, board.cells.filter(c => !heldWhy(c)), hints, deps.seatFit ? (seat, c) => deps.seatFit!(seat, c) : undefined);
      if (!pairsNow.length) declined.assign = idleFree.length === 0 ? `every idle hand already hinted (${idle.length - idleFree.length}) — hints not taken yet` : readyFree.length === 0 ? 'every ready cell already hinted' : 'no idle hand fits a ready cell (area)';
      if (!lastStale.length) declined['claim-for'] = deps.claimFor ? `no hint untaken ≥ claim_after_hint_min` : 'no claim door in this world';
      if (!lastNoStart.length && !absent.length) declined.unclaim = 'no claimed-for cell without a turn';
      declined.unassign = 'brain-only (a hint the hand never took · closed table)';
      if (idle.length > 0 || ready.length === 0) {
        declined['spawn-hand'] = ready.length === 0 ? 'no ready cells waiting' : 'idle hands available for assignment';
      } else {
        declined['spawn-hand'] = 'brain-only (zero idle hands next to ready cells — in closed choice table)';
      }
      // DSP-TO-ELAN — the resident Elan facet (kit/elan-resident pairing · ELAN.md §0i): idle hands ↔ ready cells without the rule gates
      // a bare observe without the agent's policies (replay harnesses) reports no facet — bodies hold no default
      const kpis: ContractKpi[] = [{ name: 'blocked_hands', dir: 'at_most', target: (() => { try { return pn('blocked_hands_max'); } catch { return 0; } })(),
        reading: lastStuck ? { kind: 'value', value: (lastStuck as StuckRead).tally.count } : deps.readStuck ? { kind: 'unobservable', reason: 'stuck-hands read failed (els / remote panes)' } : { kind: 'unobservable', reason: 'no stuck-hands port in this world' } },
        ...(deps.readCensus ? [{ name: 'working_hands_ratio', dir: 'at_least' as const, target: (() => { try { return pn('working_hands_ratio_min'); } catch { return 0; } })(),
          reading: working?.ratio !== null && working ? { kind: 'value' as const, value: working.ratio } : { kind: 'unobservable' as const, reason: working ? 'no hand working, idle with work or stalled (nothing to measure)' : 'worker census unreadable' } }] : [])];
      const elan = (() => { try { const f = pairingFacet({ idle, ready: ready.filter(c => !heldWhy(c)), hints, stale: lastStale.map(x => ({ item: x.cell, worker: x.hand })),
        fits: (seat, c) => { const f = deps.seatFit?.(seat, c); return !f || f.ok; }, target, actions: { claim: 'claim-for', release: 'unassign', hint: 'assign', spawn: 'spawn-hand' },
        itemsMax: pn('brain_choice_cells_max'), workersPerItemMax: pn('brain_choice_hands_max') });
        const stalledChoices = lastStalled.flatMap((seat, i) => {
          const cell = stalledPool[i];
          return cell ? [{ action: 'requeue-stalled-hand', target: target(cell.id, seat), why: `${seat} stalled with no cell to unclaim` }] : [];
        });
        const recoverChoices = lastRecover.map(r => ({ action: 'recover-stalled-hand', target: target(r.cell, r.seat), why: r.why }));
        const handledChoices = new Set([
          ...unhealthy.map(u => u.seat.toUpperCase()),
          ...stalledChoices.map(c => parseTarget(c.target)?.seat ?? ''),
          ...lastRecover.map(r => r.seat.toUpperCase()),
        ]);
        let freePoolIdx = stalledChoices.length;
        const stoppedChoices = lastStopped
          .filter(s => !handledChoices.has(s.seat.toUpperCase()))
          .map(s => {
            const item = s.cell ?? stalledPool[freePoolIdx++]?.id ?? 'HAND-POOL';
            return { action: 'recover-stopped-hand', target: target(item, s.seat), why: s.why };
          });
        return { ...f, kpis, declined, organChoices: [...unhealthy.map(u => ({ action: 'release-unhealthy-lease', target: target(u.item, u.seat), why: u.why })), ...stalledChoices, ...recoverChoices, ...stoppedChoices] }; } catch { return null; } })();
      // ELAN-INTELLIGENCE-CONTRACT (coordinator 12-03 ③): the KPI IS the demand — idle hands next to ready cells without the rule
      // gates (a hint in cooldown is still an idle hand) · the rule-filtered count said 0 «met» while 2–5 workers idled
      // DSP-KPI-NOT-GREEN-WHEN-EMPTY (bare observe — pairing facet absent): a zero-idle pool with a ready backlog is supply
      // starvation, not «met» — the demand is the backlog itself, never min() to green.
      const demand = elan ? elan.demand : (idle.length === 0 && ready.length > 0 ? ready.length : Math.min(idle.length, ready.filter(c => !heldWhy(c)).length));
      if (demand !== Math.min(idleFree.length, readyFree.length)) facts.push(`KPI = 수요 ${demand} (규칙 거른 값 ${Math.min(idleFree.length, readyFree.length)} — 힌트 대기·쿨다운도 쉬는 손)`);
      // Keep the conductor result observable without replacing the demand that drives dispatch.
      const measuredSupply = liveSupplyPickable(env.stateRoot, ctx.now.getTime(), supplyPickablePolicy());
      const resultKpi = measuredSupply.pickablePerIdle;
      const resultTarget = liveActive(env.stateRoot, ctx.now.getTime(), { write: false }).active.targets.landsPerHour;
      const verdict = resultKpi === null || typeof resultTarget !== 'number' ? 'UNMEASURED' : resultKpi < resultTarget ? 'red' : 'green';
      const resultLine = `placement_success_per_idle ${verdict} · ${resultKpi ?? '?'} goals/hand (target ≥ ${resultTarget ?? '?'}) · pickable ${measuredSupply.pickableGoals ?? '?'} · idle ${measuredSupply.idleBodies?.idle ?? '?'}${measuredSupply.why ? ` · ${measuredSupply.why}` : ''}`;
      const obs: ElanObservation = {
        kpi: demand,
        summary: `idle_hands_with_ready_cells ${demand} · ${resultLine}`,
        subjects, facts, ...(all.length ? { incidents: all } : {}), ...(elan ? { elan } : {})
      };
      return tickHasTime() && !marks[decisionCursor] ? obs : { ...obs, partial: true };
    },
    plan(): PlannedAction[] {
      const seats = (lastSeats?.steps ?? []).map(step => ({ action: 'seat-goals', target: `wait:${step.code}`, why: `빈자리 ${lastSeats!.row.free} · ${step.count}골이 ${step.oldestMin}분까지 기다림 (${step.why.slice(0, 100)})` }));
      // an untaken hint → claim it for the hand (never a second hint); the other idle hands get their first hint
      const sick = lastRelease.map(u => ({ action: 'release-unhealthy-lease', target: target(u.item, u.seat), why: `${u.seat} ${u.state} ${Math.round(u.ageMin)}분 — 임대 풀고 건강한 손에 (${u.decision.path})` }));
      const closedForStalled = new Set(lastCells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
      const stalledPool = lastCells.filter(c => isReady(c, closedForStalled) && !lastHints[c.id] && !heldWhy(c));
      const requeue = lastStalled.flatMap((seat, i) => {
        const cell = stalledPool[i];
        return cell ? [{ action: 'requeue-stalled-hand', target: target(cell.id, seat), why: `${seat} 멈춤 · 쥔 칸 없어 unclaim 불가 — ${cell.id} 로 재투입` }] : [];
      });
      const recover = lastRecover.map(r => ({ action: 'recover-stalled-hand', target: target(r.cell, r.seat), why: `${r.seat} 멈춤 복구(${r.cell}) — 일하는 손 비율 회복` }));
      const handledSeats = new Set([...sick.map(x => parseTarget(x.target)?.seat ?? ''), ...requeue.map(x => parseTarget(x.target)?.seat ?? ''), ...recover.map(x => parseTarget(x.target)?.seat ?? '')]);
      let stoppedPoolIdx = requeue.length;
      const recoverStopped = lastStopped
        .filter(s => !handledSeats.has(s.seat))
        .map(s => {
          const item = s.cell ?? stalledPool[stoppedPoolIdx++]?.id ?? 'HAND-POOL';
          return { action: 'recover-stopped-hand', target: target(item, s.seat), why: `${s.why} — 멈춤·막힘 손 직접 복구·회수` };
        });
      const release = lastNoStart.map(({ cell, seat, ageMin }) => ({ action: 'unclaim', target: target(cell, seat), why: `${seat} 가 대신 잡은 ${cell} 를 ${Math.round(ageMin)}분 시작 안 함 — 풀어서 다음 손` }));
      const overdue = lastOverdueAssigns.map(({ cell, seat }) => ({ action: 'unclaim', target: target(cell, seat), why: `${seat} 가 배정 우편에 기한 내 회신 없음 — 풀고 다른 손에 재배정` }));
      const claim = lastStale.map(({ cell, hand, ageMin }) => ({ action: 'claim-for', target: target(cell.id, hand.seat), why: `${hand.seat} 가 ${cell.id} 힌트를 ${Math.round(ageMin)}분 안 잡음 — 대신 잡고 깨움` }));
      const fit = deps.seatFit ? (seat: string, cell: Cell) => deps.seatFit!(seat, cell) : undefined;
      const cells = lastHold ? lastCells.filter(c => !heldWhy(c)) : lastCells; // OP-PHASE RECOVERY: the cause's cells wait
      const expired = absent.map(r => ({ action: 'unclaim', target: target(r.cell, r.seat), why: 'owner-dead-lease' }));
      return [...seats, ...expired, ...sick, ...requeue, ...recover, ...recoverStopped, ...overdue, ...release, ...claim, ...pairsFitting(lastEligible, cells, lastHints, fit).map(({ hand, cell }) => {
        const f = fit?.(hand.seat, cell);
        return { action: 'assign', target: target(cell.id, hand.seat),
          why: `${hand.seat} idle · ${cell.id} ${cell.priority ?? '-'} 준비(${cell.coordinatorHeld ? `조율자 ${cell.owner} 보유` : '주인 없음'} · 선행 닫힘)${f?.ok ? ` · area match: ${f.rule}` : ''}` };
      })];
    },
    planHandoff(): { readonly key: string; readonly detail: string } | null {
      // DSP-KPI-NOT-GREEN-WHEN-EMPTY: no pairable action remains (planned empty) but the pool is starved — zero eligible idle
      // hands against a ready backlog. «일꾼 부족은 수호자» (card values) — the one action left is asking the supervisor for
      // supply (wake / new hands). Not a KPI-breach duplicate: the breach speaks the KPI, this is the actor's request.
      const card = env.card; if (!card) return null;
      const closed = new Set(lastCells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
      const backlog = lastCells.filter(c => isReady(c, closed) && !lastHints[c.id]).length;
      if (backlog === 0 || lastEligible.length > 0) return null;
      return { key: 'hands-short', detail: `[${card.address} → ${card.supervisor}] 일꾼 부족 — 준비 ${backlog} 칸 · 쉬는 손 0 — 손 증원·깨움 요청 (빈 손은 칸을 묻지 않는다: 대기는 여전히 수요)` };
    },
    async onTickEnd(ctx) {
      // Keep cleanup off the dispatch budget and out of read-only observations. The mail key survives restarts.
      const pending = new Set(reapCandidates);
      for (const id of handedOff) if (!pending.has(id)) handedOff.delete(id);
      if (ctx.level === 'live') for (const id of pending) {
        if (handedOff.has(id)) continue;
        const receipt = deps.post(`dsp:reap:${id}`, GUARDIAN,
          `[DSP] 손 풀에 없는 stalled 하니스 자식 ${id} — 프로세스 생존 확인 후 종료된 경우에만 원장 정리(reap) 요청`);
        if (receipt !== null) handedOff.add(id);
      }
      if (!tickDecl && tickBudgetSec === null) return;
      const usedSec = Math.round(Math.max(0, clock() - tickStartMs) / 100) / 10;
      const stats: ThreadStat[] = (['assign', 'claim'] as const).map((id) => ({
        id,
        usedSec: Math.round(threadCounters[id].usedMs / 100) / 10,
        budgetSec: threadCounters[id].budgetSec,
        lagMin: threadCounters[id].lagMin,
        done: threadCounters[id].done,
        deferred: threadCounters[id].deferred,
      }));
      const totalDeferred = threadCounters.assign.deferred + threadCounters.claim.deferred;
      const row = {
        at: ctx.now.toISOString(),
        kpi: {
          tickBudgetSec,
          tickUsedSec: usedSec,
          threadLagMin: { assign: threadCounters.assign.lagMin, claim: threadCounters.claim.lagMin },
        },
        budget: { limitSec: tickBudgetSec, usedSec, deferred: totalDeferred },
        threads: stats.map(t => ({ ...t, over: lastThreadOver[t.id] ?? 0 })),
      };
      try {
        if (!memory) return;
        mkdirSync(memory.root, { recursive: true });
        const filePath = join(memory.root, 'threads.json');
        writeFileSync(`${filePath}.tmp`, `${JSON.stringify(row)}\n`);
        renameSync(`${filePath}.tmp`, filePath);
      } catch { /* thread telemetry never fails the tick */ }
    },
    readback(rb) {
      if (rb.action !== 'mail-seen' || !deps.mailSeen) return null;
      const id = Number((rb.ref ?? '').replace(/^mail:/u, ''));
      return Number.isSafeInteger(id) && id > 0 ? deps.mailSeen(id, rb.target) : null;
    },
    actions: {
      assign: {
        describe: '놀고 있는 손 하나에 주인 없는 준비 칸 하나를 pull 힌트로 건다(난이도별 모델 지시 ⊕ pull 우편 ⊕ 깨움 1회 · 되돌림: unassign <칸>@<손>)',
        async run(t, ctx): Promise<ActionResult> {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          const hand = lastEligible.find(h => h.seat.toUpperCase() === p.seat);
          const cell = lastCells.find(c => c.id === p.cell);
          const closed = new Set(lastCells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
          const excludedWhy = lastExcluded.get(p.seat);
          if (excludedWhy) return { ok: false, line: `${p.seat}: ${excludedWhy}` };
          if (!hand) return { ok: false, line: `${p.seat}: No eligible idle hand` };
          if (!cell || !isReady(cell, closed)) return { ok: false, line: `${p.cell}: 준비 칸(주인 없음 · 조율자 보유)이 아니다` };
          if (lastHints[cell.id]) return { ok: false, line: `${p.cell}: 이미 ${lastHints[cell.id]!.seat} 에 힌트` };
          const held = heldWhy(cell);
          if (held) return { ok: false, line: `${p.cell}: ${held} — 배정 중지` };
          // SEAT-AREA-GUARD — a coordinator (MK · UX) only gets cells inside its areas; a non-pool seat none.
          let area = '';
          try { const f = deps.seatFit?.(p.seat, cell); if (f && !f.ok) return { ok: false, line: `${p.cell}: ${f.reason}` }; if (f?.ok) area = ` · area match: ${f.rule}`; } catch { /* guard unavailable — the pre-policy hint */ }
          // DSP-ASSIGN-PAIRING-FAIL (12-09 · «오늘 assign 12회 실패» with 3–8 idle hands ⊕ ~35 ready cells): the failures were
          // self-contention, not shortage — a deferred item still took the hand lease and left it in its 60s quiet window, so the
          // brain/voice picks for the same hands later in the tick read «lease is held» (failures → failStreak → act-parked). A hand
          // is paired once per tick; a spent budget defers BEFORE the lease; a lease another actor holds is «busy, next tick».
          if (tickTouched.has(p.seat)) return { ok: false, deferred: true, line: `${t}: ${p.seat} 이번 틱에 이미 짝지음 — 다음 틱` };
          // Progress floor (DSP-ASSIGN-THREAD-STALL): the first assign of the tick always takes the lease. A spent tick
          // budget or wall slice defers only the assigns after it, and defers them before the lease.
          if (threadCounters.assign.done > 0 && (!tickHasTime() || budgetLeftMs('assign') <= 0)) {
            threadCounters.assign.deferred += 1;
            return { ok: false, deferred: true, line: `${t}: assign 쓰레드/틱 예산 소진 — 다음 틱으로 미룸` };
          }
          tickTouched.add(p.seat);
          const lease = await withHandActionLease(env.stateRoot, p.seat, ctx.now, () =>
            runThreaded('assign', t, async (): Promise<ActionResult> => {
              const blocked = recheck(p.seat, ctx.now);
              if (blocked) return { ok: false, line: `${p.seat}: ${blocked}` };
              deps.hint(cell.id, p.seat, ctx.card.address, ctx.now);
              const model = deps.modelFor(p.seat, cell, ctx.now);
              // This is a pull request, not an ownership claim. Give the recipient a concrete response deadline.
              const due = new Date(ctx.now.getTime() + 30 * 60_000).toISOString();
              const id = deps.post(`dsp:${cell.id}:${p.seat}:${ctx.now.toISOString().slice(0, 13)}`, p.seat,
                `[${ctx.card.address} · pull] ${cell.id} «${cell.title.slice(0, 80)}» (${lastVersion}) 를 \`eln work next\` 로 잡아라 · 담당 ${p.seat} · 기한 ${due}${area} · ${model.line} · ${RECIPE_DOOR_LINE}`);
              const woke = typeof id === 'number' ? await deps.wake(p.seat, cell.id, id) : noWake(id);
              return { ok: true, line: `${cell.id} → ${p.seat} 힌트 · ${model.tier}${id !== null ? ` · 우편 ${cardLabel(id)} 보냄(수신 확인 대기)` : ''} · ${woke}`, ref: `cell:${cell.id}`, undo: `unassign ${t}`,
                ...(typeof id === 'number' ? { readback: mailSeenReadback(p.seat, id) } : {}) };
            }));
          return lease.acquired ? lease.value : { ok: false, deferred: true, line: `${lease.reason} — 다른 행위자가 이 손을 만지는 중 · 다음 틱` };
        },
      },
      'claim-for': {
        describe: '안 잡힌 힌트(claim_after_hint_min 넘김)의 칸을 그 손 대신 `eln work next` 문으로 잡고(임대 = work-pull writer.lease_min) 한 번 깨운다 · 두 번째 힌트 없음 · 되돌림: unclaim <칸>@<손>',
        async run(t, ctx): Promise<ActionResult> {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          const st = lastStale.find(x => x.cell.id === p.cell && x.hand.seat.toUpperCase() === p.seat);
          if (!st) return { ok: false, line: `${t}: 안 잡힌 힌트가 아니다(손이 움직였거나 칸이 준비 아님)` };
          if (!deps.claimFor) return { ok: false, line: `${t}: 대신 잡기 문 없음` };
          return runThreaded('claim', t, async (): Promise<ActionResult> => {
            const blocked = recheck(p.seat, ctx.now);
            if (blocked) return { ok: false, line: `${p.seat}: ${blocked}` };
            const c = deps.claimFor!(p.seat, ctx.now);
            if (!c.ok) return { ok: false, line: `${t}: 대신 잡기 실패 — ${c.line}` };
            deps.unhint(p.cell); // the hint did its job (or another cell was first for the hand) — never re-hinted
            const id = deps.post(`dsp-claim:${c.cell}:${p.seat}`, p.seat,
              `[${ctx.card.address} · 대신 잡음] ${c.cell} 를 네 이름으로 잡았다(${lastVersion} · 힌트 ${Math.round(st.ageMin)}분 무응답 · 임대 ${pn('claim_hold_min')}분 — 진행 신호가 없으면 보드로 돌아간다). 지금 시작: eln release checklist evidence ${c.cell} --json · 못 하면 eln work block ${c.cell} · ${RECIPE_DOOR_LINE}`);
            const woke = typeof id === 'number' ? await (deps.wakeClaimed ?? deps.wake)(p.seat, c.cell, id) : noWake(id);
            return { ok: true, line: `${c.cell} → ${p.seat} 대신 잡음(${c.line})${id !== null ? ` · 우편 ${cardLabel(id)}` : ''} · ${woke}`, ref: `cell:${c.cell}`, undo: `unclaim ${target(c.cell, p.seat)}`,
              before: `hint ${p.cell}@${p.seat} ${Math.round(st.ageMin)}분 무응답`, after: `claimed ${c.cell} by ${p.seat}`,
              ...(typeof id === 'number' ? { readback: mailSeenReadback(p.seat, id) } : {}) };
          });
        },
      },
      unclaim: {
        describe: 'claim-for 의 되돌림 — 그 손이 아직 그 칸의 writer/주인이면 비운다(compare-and-set · 이미 진행 중이면 안 건드림)',
        async run(t, ctx): Promise<ActionResult> {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          const stale = absent.find(r => r.cell === p.cell && r.seat === p.seat);
          const overdue = lastOverdueAssigns.find(r => r.cell === p.cell && r.seat === p.seat);
          if (overdue?.msgId !== undefined && deps.assignAnswered?.(overdue.msgId)) return { ok: false, line: `${p.cell}: ${p.seat} 가 그 사이 회신했다 — 그대로 둔다` };
          if (stale) return runThreaded('claim', t, () => stale.release()
            ? { ok: true, line: `${t} released (owner-dead-lease)`, ref: `cell:${p.cell}`, undo: `claim-for ${t}` }
            : { ok: false, line: `${t} changed before release` });
          if (overdue) {
            return runThreaded('claim', t, async (): Promise<ActionResult> => {
              if (overdue.msgId !== undefined) {
                const current = deps.readCells()?.cells.find(c => c.id === p.cell);
                const stillOverdue = deps.readOverdueAssigns?.(ctx.now).some(r => !r.answered && r.msgId === overdue.msgId && r.cell === p.cell && r.seat.toUpperCase() === p.seat);
                if (!current || current.status !== 'yellow' || (current.owner ?? '').split('/')[0]!.toUpperCase() !== p.seat || !stillOverdue)
                  return { ok: false, line: `${p.cell}: 배정 또는 회신이 바뀜 — 회수하지 않음` };
              }
              if (!deps.unclaim?.(p.cell, p.seat)) return { ok: false, line: `${p.cell}: 이제 ${p.seat} 의 칸이 아니다(이미 바뀜)` };
              const hinted = new Set(Object.values(lastHints).map(h => h.seat.toUpperCase()));
              const cell = lastCells.find(c => c.id === p.cell);
              const next = lastEligible.filter(h => h.seat.toUpperCase() !== p.seat && !hinted.has(h.seat.toUpperCase()) && !tickTouched.has(h.seat.toUpperCase())
                && !recheck(h.seat.toUpperCase(), ctx.now)
                && (!cell || !deps.seatFit || deps.seatFit(h.seat, cell).ok))
                .sort((a, b) => (a.since ?? Number.MAX_SAFE_INTEGER) - (b.since ?? Number.MAX_SAFE_INTEGER))[0];
              if (!next) return { ok: true, line: `${p.cell} 배정 미회신 풀림(${p.seat}) · 지금 쉬는 손 없음 — 다음 틱 배정`, ref: `cell:${p.cell}`, undo: `claim-for ${t}` };
              tickTouched.add(next.seat.toUpperCase());
              const lease = await withHandActionLease(env.stateRoot, next.seat, ctx.now, async (): Promise<ActionResult> => {
                const blocked = recheck(next.seat.toUpperCase(), ctx.now);
                if (blocked) return { ok: true, line: `${p.cell} 배정 미회신 풀림(${p.seat}) · ${next.seat} 가려짐(${blocked}) — 다음 틱 배정`, ref: `cell:${p.cell}`, undo: `claim-for ${t}` };
                deps.hint(p.cell, next.seat, ctx.card.address, ctx.now);
                if (cell) deps.modelFor(next.seat, cell, ctx.now);
                const id = deps.post(`dsp-retarget:${p.cell}:${next.seat}`, next.seat, `[${ctx.card.address} · 미회신 재배정] ${p.cell} — ${p.seat} 가 기한 내 회신 없어 풀고 너에게 건다. 지금 시작: eln work next · ${RECIPE_DOOR_LINE}`);
                const woke = typeof id === 'number' ? await deps.wake(next.seat, p.cell, id) : noWake(id);
                return { ok: true, line: `${p.cell} ${p.seat}(미회신) → ${next.seat} 재배정 · 우편 #${id ?? '-'} · ${woke}`, ref: `cell:${p.cell}`, undo: `claim-for ${t}`,
                  ...(typeof id === 'number' ? { readback: mailSeenReadback(next.seat, id) } : {}) };
              });
              return lease.acquired ? lease.value
                : { ok: true, line: `${p.cell} 배정 미회신 풀림(${p.seat}) · ${next.seat} ${lease.reason} — 다음 틱 배정`, ref: `cell:${p.cell}`, undo: `claim-for ${t}` };
            });
          }
          return runThreaded('claim', t, () =>
            deps.unclaim?.(p.cell, p.seat) ? { ok: true, line: `${p.cell} 를 ${p.seat} 에게서 비움`, ref: `cell:${p.cell}`, undo: `claim-for ${t}` }
              : { ok: false, line: `${p.cell}: 이제 ${p.seat} 의 칸이 아니다(이미 바뀜)` });
        },
      },
      'release-unhealthy-lease': {
        describe: '오류·멈춘 손이 쥔 칸 임대를 풀고(compare-and-set) 건강한 쉬는 손에 pull 힌트로 다시 건다 · 결정 = Jev(elan.dsp.lease-holder) → 규칙 폴백 · 되돌림: claim-for <칸>@<원래 손>',
        async run(t, ctx): Promise<ActionResult> {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          const u = lastRelease.find(x => x.item === p.cell && x.seat === p.seat);
          if (!u) return { ok: false, line: `${t}: 이번 틱에 풀기로 정한 임대가 아니다` };
          return runThreaded('claim', t, async (): Promise<ActionResult> => {
            if (!deps.unclaim?.(p.cell, p.seat)) return { ok: false, line: `${p.cell}: 이제 ${p.seat} 의 칸이 아니다(이미 바뀜) 또는 풀기 문 없음` };
            const hinted = new Set(Object.values(lastHints).map(h => h.seat.toUpperCase()));
            const cell = lastCells.find(c => c.id === p.cell);
            const next = lastEligible.filter(h => h.seat.toUpperCase() !== p.seat && !hinted.has(h.seat.toUpperCase())
              && !recheck(h.seat.toUpperCase(), ctx.now)
              && (!cell || !deps.seatFit || deps.seatFit(h.seat, cell).ok))
              .sort((a, b) => (a.since ?? Number.MAX_SAFE_INTEGER) - (b.since ?? Number.MAX_SAFE_INTEGER))[0];
            if (!next) return { ok: true, line: `${p.cell} 임대 풀림(${p.seat} ${u.state}) · 지금 건강한 쉬는 손 없음 — 다음 틱 배정`, ref: `cell:${p.cell}`, undo: `claim-for ${t}`, before: `lease ${p.cell}@${p.seat}`, after: `released ${p.cell}` };
            const lease = await withHandActionLease(env.stateRoot, next.seat, ctx.now, async (): Promise<ActionResult> => {
              const blocked = recheck(next.seat.toUpperCase(), ctx.now);
              if (blocked) return { ok: true, line: `${p.cell} 임대 풀림(${p.seat} ${u.state}) · ${next.seat} 가려짐(${blocked}) — 다음 틱 배정`, ref: `cell:${p.cell}`, undo: `claim-for ${t}`, before: `lease ${p.cell}@${p.seat}`, after: `released ${p.cell}` };
              deps.hint(p.cell, next.seat, ctx.card.address, ctx.now);
              const id = deps.post(`dsp-retarget:${p.cell}:${next.seat}`, next.seat, `[${ctx.card.address} · 임대 재배정] ${p.cell} — ${p.seat} 가 ${u.state}(${u.why.slice(0, 80)})라 풀어서 너에게 건다. 지금 시작: eln work next · ${RECIPE_DOOR_LINE}`);
              const woke = typeof id === 'number' ? await deps.wake(next.seat, p.cell, id) : noWake(id);
              return { ok: true, line: `${p.cell} ${p.seat}(${u.state}) → ${next.seat} 재배정 · 우편 #${id ?? '-'} · ${woke}`, ref: `cell:${p.cell}`, undo: `claim-for ${target(p.cell, p.seat)}`,
                before: `lease ${p.cell}@${p.seat} ${u.state}`, after: `hint ${p.cell}@${next.seat.toUpperCase()}`, ...(typeof id === 'number' ? { readback: mailSeenReadback(next.seat, id) } : {}) };
            });
            return lease.acquired ? lease.value
              : { ok: true, line: `${p.cell} 임대 풀림(${p.seat} ${u.state}) · ${next.seat} ${lease.reason} — 다음 틱 배정`, ref: `cell:${p.cell}`, undo: `claim-for ${t}`, before: `lease ${p.cell}@${p.seat}`, after: `released ${p.cell}` };
          });
        },
      },
      'requeue-stalled-hand': {
        describe: '칸을 쥐지 않아 unclaim 할 수 없는 멈춘 손을 준비 칸 하나의 pull 힌트로 재투입한다(되돌림: unassign <칸>@<손>) · run-doctor 를 부르지 않는다',
        async run(t, ctx): Promise<ActionResult> {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          if (!lastStalled.includes(p.seat)) return { ok: false, line: `${p.seat}: 이번 틱의 칸 없는 멈춘 손이 아니다` };
          const cell = lastCells.find(c => c.id === p.cell);
          const closed = new Set(lastCells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
          if (!cell || !isReady(cell, closed)) return { ok: false, line: `${p.cell}: 준비 칸이 아니다` };
          if (lastHints[cell.id]) return { ok: false, line: `${p.cell}: 이미 ${lastHints[cell.id]!.seat} 에 힌트` };
          const held = heldWhy(cell);
          if (held) return { ok: false, line: `${p.cell}: ${held} — 배정 중지` };
          return runThreaded('assign', t, async (): Promise<ActionResult> => {
            deps.hint(cell.id, p.seat, ctx.card.address, ctx.now);
            const id = deps.post(`dsp-requeue:${cell.id}:${p.seat}`, p.seat,
              `[${ctx.card.address} · 재투입] ${cell.id} — 멈춘 손이고 풀 lease·unclaim 대상이 없어 준비 칸으로 다시 건다. 지금 시작: eln work next · ${RECIPE_DOOR_LINE}`);
            const woke = typeof id === 'number' ? await deps.wake(p.seat, cell.id, id) : noWake(id);
            lastStalled = lastStalled.filter(s => s !== p.seat);
            return { ok: true, line: `${cell.id} → ${p.seat} 재투입(멈춤 · unclaim 대상 없음)${id !== null ? ` · 우편 ${cardLabel(id)}` : ''} · ${woke}`, ref: `cell:${cell.id}`, undo: `unassign ${t}`,
              before: `${p.seat} stalled · no cell`, after: `hint ${cell.id}@${p.seat}` };
          });
        },
      },
      'recover-stalled-hand': {
        describe: '멈춘 손이 쥔 칸 임대를 풀거나 멈춘 세션을 깨워 일할 수 있는 상태로 복구한다(일하는 손 비율 회복) · 되돌림: claim-for <칸>@<손> 또는 observe-only',
        async run(t, ctx): Promise<ActionResult> {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          const entry = lastRecover.find(x => x.seat === p.seat && x.cell === p.cell);
          if (!entry) return { ok: false, line: `${t}: 이번 틱의 복구 대상 멈춘 손이 아니다` };
          return runThreaded('claim', t, async (): Promise<ActionResult> => {
            const released = p.cell !== 'HAND-POOL' && !!deps.unclaim?.(p.cell, p.seat);
            const mailBody = released
              ? `[${ctx.card.address} · 멈춘 손 회수] ${p.cell} 임대를 풀고 세션을 깨운다 — 정상화 뒤 다시 잡기: eln work next · ${RECIPE_DOOR_LINE}`
              : `[${ctx.card.address} · 멈춘 손 복구] 멈춘 상태로 관측돼 세션을 깨운다 — 일감 확인: eln work next · ${RECIPE_DOOR_LINE}`;
            const id = deps.post(`dsp-recover:${p.cell}:${p.seat}`, p.seat, mailBody);
            const woke = typeof id === 'number' ? await deps.wake(p.seat, p.cell === 'HAND-POOL' ? 'recover' : p.cell, id) : noWake(id);
            lastRecover = lastRecover.filter(x => !(x.seat === p.seat && x.cell === p.cell));
            return {
              ok: true,
              line: released
                ? `${p.cell} 회수(${p.seat} 멈춤) · 우편 #${id ?? '-'} · ${woke}`
                : `${p.seat} 멈춤 복구(${p.cell})${id !== null ? ` · 우편 ${cardLabel(id)}` : ''} · ${woke}`,
              ref: p.cell !== 'HAND-POOL' ? `cell:${p.cell}` : `seat:${p.seat}`,
              undo: p.cell !== 'HAND-POOL' ? `claim-for ${t}` : 'observe-only',
              before: `${p.seat} stalled (${p.cell})`,
              after: released ? `released ${p.cell} · woke ${p.seat}` : `woke ${p.seat}`,
              ...(typeof id === 'number' ? { readback: mailSeenReadback(p.seat, id) } : {}),
            };
          });
        },
      },
      'recover-stopped-hand': {
        describe: '멈춤·막힘·종료(no-pane) 상태의 손을 회수·복구한다(쥔 칸이 있으면 unclaim 후 깨움, 살아있는 빈 손은 깨움 성공 후 준비 칸 힌트)',
        async run(t, ctx): Promise<ActionResult> {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          const entry = lastStopped.find(s => s.seat === p.seat);
          if (!entry) return { ok: false, line: `${p.seat}: 이번 틱의 멈춤·막힘 복구 대상이 아니다` };
          return runThreaded('claim', t, async (): Promise<ActionResult> => {
            const released = entry.cell && p.cell === entry.cell ? Boolean(deps.unclaim?.(p.cell, p.seat)) : false;
            // nobody reads mail or wakes at a seat without a pane: recovering it is freeing its cell, and a cell that stays held is a failure
            if (entry.noPane && entry.cell) return { ok: released, line: `${p.seat} (${entry.why}) · ${p.cell} ${released ? '임대 회수' : '임대를 풀지 못했다'}`,
              ...(released ? { ref: `cell:${p.cell}`, undo: `claim-for ${t}`, before: entry.why, after: `freed ${p.cell}` } : {}) };
            const id = deps.post(`dsp-recover-stopped:${p.cell}:${p.seat}:${ctx.now.toISOString().slice(0, 13)}`, p.seat,
              `[${ctx.card.address} · 복구] ${p.seat} (${entry.why})${released ? ` · ${p.cell} 임대 회수` : ''} — 지금 복구 후 eln work next · ${RECIPE_DOOR_LINE}`);
            const woke = typeof id === 'number' ? await deps.wake(p.seat, p.cell, id) : noWake(id);
            const wakeOk = typeof id === 'number' && !/^(?:wake failed|wake skipped)\b/i.test(woke) && !/\bno-pane\b/i.test(woke);
            const closed = new Set(lastCells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
            const cell = p.cell !== 'HAND-POOL' ? lastCells.find(c => c.id === p.cell) : undefined;
            const hinted = !entry.noPane && wakeOk && !entry.cell && cell && isReady(cell, closed) && !lastHints[cell.id] && !heldWhy(cell);
            if (hinted && cell) deps.hint(cell.id, p.seat, ctx.card.address, ctx.now);
            lastStopped = lastStopped.filter(s => s.seat !== p.seat);
            const ok = released || wakeOk;
            return { ok, line: `${p.seat} recovery ${ok ? 'action completed' : 'not confirmed'} (${entry.why}${released ? ` · ${p.cell} unclaim` : ''}${hinted ? ` · ${p.cell} 힌트` : ''})${id !== null ? ` · 우편 ${cardLabel(id)}` : ''} · ${woke}`,
              ref: released || hinted ? `cell:${p.cell}` : `seat:${p.seat}`, undo: released ? `claim-for ${t}` : `unassign ${t}`,
              before: entry.why, ...(ok ? { after: released ? `freed ${p.cell}` : `woke ${p.seat}` } : {}) };
          });
        },
      },
      unassign: {
        describe: '손에 건 pull 힌트를 거둔다(assign 의 되돌림 · 이미 잡은 칸은 안 건드림)',
        run(t): ActionResult {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          const h = lastHints[p.cell];
          if (h && h.seat.toUpperCase() !== p.seat) return { ok: false, line: `${p.cell}: 힌트 주인은 ${h.seat}` };
          if (!deps.unhint(p.cell)) return { ok: false, line: `${p.cell}: 힌트 없음(이미 잡았거나 만료)` };
          return { ok: true, line: `${p.cell} 힌트 거둠(${p.seat})`, ref: `cell:${p.cell}`, undo: `assign ${t}` };
        },
      },
      'seat-goals': {
        describe: '함대 자리가 비었는데 골이 20분 넘게 기다리면 까닭마다 한 걸음씩 푼다: 서버 쪽이면 오래 기다린 골을 맨 앞에, 아니면 그 까닭의 수리 하나, 수리 두 번 뒤에도 남으면 RUN-DOCTOR 에게 · 되돌림: 앞자리는 놓이면 저절로 끝난다',
        cooldownMin: () => pn('seat_settle_min'),   // a step is judged first
        async run(t, ctx): Promise<ActionResult> {
          const seen = lastSeats, step = seen?.steps.find(s => t === `wait:${s.code}`);
          if (!seen || !step || !deps.stepForSeats) return { ok: false, line: `${t}: 이번 틱에 본 까닭이 아니다` };
          deps.stepForSeats(step, ctx.now);
          lastSeats = { ...seen, row: { ...seen.row, ...withAct(seen.row, step) } };   // the next step of this tick adds to it
          deps.writeSeats?.(lastSeats.row);
          return { ok: true, line: step.way === 'first' ? `${step.code}: ${step.ids.length}골을 맨 앞에 (${step.ids.join(' ')})` : `${step.code}: ${step.way === DOCTOR ? '수리 두 번으로 풀리지 않아 RUN-DOCTOR 에게' : '수리 하나'} (${step.count}골이 막힘)`, ref: `wait:${step.code}`, undo: 'observe-only' };
        },
      },
      'spawn-hand': {
        describe: '준비 칸 대비 놀고 있는 손이 0개일 때 손 풀 증원 문(hand-pool)으로 새 일꾼을 띄우거나 수호자에게 증원을 요청한다 · 되돌림: observe-only',
        async run(t, ctx): Promise<ActionResult> {
          const closed = new Set(lastCells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
          const ready = lastCells.filter(c => isReady(c, closed));
          const backlog = ready.filter(c => !lastHints[c.id]).length;
          if (lastEligible.length > 0) return { ok: false, line: `${t}: idle hands available (${lastEligible.length}) — use assign` };
          if (!ready.length) return { ok: false, line: `${t}: no ready cells waiting` };
          const activeHands = lastHands.filter(h => h.state !== 'no-pane' && !h.judge).length;
          try { deps.recordDemand?.({ ready: ready.length, idle: 0, hands: activeHands }); } catch { /* fail-open */ }
          if (deps.spawnHand) {
            const r = await deps.spawnHand({ ready: ready.length, hands: activeHands, backlog, target: t, now: ctx.now });
            return { ok: r.ok, line: r.line, ...(r.ref ? { ref: r.ref } : {}), undo: 'observe-only' };
          }
          const key = `dsp:spawn-hand:${ctx.now.toISOString().slice(0, 13)}`;
          const id = deps.post(key, env.card?.supervisor ?? 'OP',
            `[${ctx.card.address} · spawn-hand] 준비 칸 ${ready.length}개 · 쉬는 손 0개 — 새 일꾼 투입 요청`);
          return { ok: true, line: `spawn-hand 요청 · 준비 ${ready.length}개 · 쉬는 손 0${id !== null ? ` · 우편 ${cardLabel(id)}` : ''}`, ...(id !== null ? { ref: postedMsgRef(id) } : {}), undo: 'observe-only' };
        },
      },
    } satisfies HandlerTable<typeof DSP_HANDLERS>,
  };
}

/** `owner` → is it a coordinator seat (HQ or ladder depth 2)? An unreadable ladder knows none (unowned-only, as before). */
export function coordinatorTest(ladder: { hq: string; depthOf(seat: string): number } | null, depths?: readonly number[]): (owner: string) => boolean {
  if (!ladder) return () => false;
  return (owner) => {
    const seat = owner.split('/')[0]!.trim().toUpperCase();
    // WORK-PULL-REACHES-ROSTER — the shared policy's coordinator_depths when given (same test as `eln work next`).
    return !!seat && (depths ? depths.includes(ladder.depthOf(seat)) : (seat === ladder.hq.toUpperCase() || ladder.depthOf(seat) === 2));
  };
}

function liveCoordinatorTest(): (owner: string) => boolean {
  try {
    const { loadFederationLadder } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
    const { livePullPolicy } = require('../../kit/work-pull/index.js') as typeof import('../../kit/work-pull/index.js');
    const live = livePullPolicy();
    return coordinatorTest(loadFederationLadder(), live.error ? undefined : live.policy.coordinatorDepths);
  } catch { return coordinatorTest(null); }
}

// ── live ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** DSP-OBSERVE-HOT-PATH r3 — `workNextContext` = the work-next context maker under the dispatch door (default: the live one ·
 *  a test universe passes liveWorkNextContext with its own environment reads, so the real door runs over its own ledgers). */
export function liveDeps(stateRoot: string, card?: AgentCard, io: { readonly workNextContext?: (nowMs: number) => import('../../kit/work-pull/board-walk-live.js').WorkNextContext; readonly msgStorePath?: string } = {}): DspDeps {
  const post = livePost(stateRoot, card, AGENT_ID);
  const instanceRoot = (): string => (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
  /** WORK-NEXT-AFTER-CUT — the board hands work on (release-loop/working-version.ts: the current board, or the next scheduled
   *  version once its cut is done) — readCells, claim-for (`eln work next`) and unclaim read the same one. */
  const boardVersion = (): string => (require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js')).workingBoardVersion();
  let census: { at: number; c: Promise<WorkerCensus | null> } | null = null;
  const censusOnce = (now: Date): Promise<WorkerCensus | null> => {
    if (census?.at !== now.getTime()) {
      census = { at: now.getTime(), c: (require('../../worker/census.js') as typeof import('../../worker/census.js')).liveWorkerCensus({ now: now.getTime() }).catch(() => null) };
    }
    return census.c;
  };
  // DSP-OBSERVE-HOT-PATH: the quarantine ledger read (≈2 s at HQ load 60) once per tick — readHands ·
  // readQuarantined each re-read it for the same `now`.
  let quarantine: { at: number; q: ReadonlySet<string> } | null = null;
  const quarantinedOnce = (now: Date): ReadonlySet<string> => {
    if (quarantine?.at !== now.getTime()) {
      quarantine = { at: now.getTime(), q: (require('../../kit/stall-elan/zombie-live.js') as typeof import('../../kit/stall-elan/zombie-live.js')).liveQuarantinedHands(now.getTime()) };
    }
    return quarantine.q;
  };
  // DSP-OBSERVE-HOT-PATH: one door context per tick for the observe questions; a re-check before a dispatch side effect re-reads
  // the WIP facts (board cells ⊕ open PRs) and reuses the tick's slow facts (kit/work-pull workNextDoorContexts).
  let doorContexts: ReturnType<typeof import('../../kit/work-pull/board-walk-live.js').workNextDoorContexts> | undefined;
  return {
    dispatchBlock(seat, now, fresh) {
      const { liveWorkNext, workNextDoorContexts } = require('../../kit/work-pull/board-walk-live.js') as typeof import('../../kit/work-pull/board-walk-live.js');
      doorContexts ??= workNextDoorContexts(io.workNextContext);
      const ctx = doorContexts(now, fresh === true);
      // DSP-OBSERVE-HOT-PATH (12-15 06:5x · observe 252.6 s of 300 · act 108.3 s · acted 0): the door only reads exit 4, which
      // work next decides before its pool walk — the full peek re-walked the pool (a git spawn per LAND-REPAIR cell · lanes ·
      // overlap) at 37–137 s per idle hand and again (fresh) per assignment. wipOnly stops at the WIP section: same exit-4 answer.
      const result = liveWorkNext(seat, { peek: true, wipOnly: true, ctx });
      return result.code === 4 ? result.line : null;
    },
    readRecovery(now) {
      return (require('../../kit/op-phase/live.js') as typeof import('../../kit/op-phase/live.js')).liveRecoveryHold(undefined, now.getTime());
    },
    async readStuck(now) {
      try { return await (await import('../../kit/stuck-hands/live.js')).liveStuckHands({ now: now.getTime() }); } catch { return null; }
    },
    writeStuck(row) {
      const { agentHome } = require('../memory.js') as typeof import('../memory.js');
      const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
      const { join } = require('node:path') as typeof import('node:path');
      const home = agentHome(stateRoot, AGENT_ID);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'blocked-hands.json'), `${JSON.stringify(row)}\n`);
    },
    recordDemand: (d) => {
      (require('../../kit/hand-pool-scale/live.js') as typeof import('../../kit/hand-pool-scale/live.js')).recordDemandSignal(d);
      // ASSIGN-ONE-DOOR — a vacancy DSP did not refill within the SLA becomes a case for DSP's L0 (once per vacancy).
      try { (require('../../kit/stage-ledger/assign.js') as typeof import('../../kit/stage-ledger/assign.js')).escalateOverdueVacancies(); } catch { /* signal only */ }
    },
    async spawnHand(input) {
      const hp = await import('../../kit/hand-pool-scale/node.js');
      const res = await hp.handPoolTick('live');
      const actions = Array.isArray(res.actions) ? res.actions as string[] : [];
      const opened = actions.some(a => /^늘림 \S+ \(/u.test(a));
      const blocked = typeof res.blocked === 'string' && res.blocked ? res.blocked : '';
      if (opened) return { ok: true, line: actions.join(' · '), ref: `hand-pool:${input.target}` };
      const id = post(`dsp:spawn-hand:${input.now.toISOString().slice(0, 13)}`, GUARDIAN,
        `[${AGENT_ID.toUpperCase()} · 손 증원 요청] 준비 칸 ${input.ready} · 쉬는 손 0 — 새 일꾼 투입 요청 (${blocked || actions.join(', ') || 'hand-pool'})`);
      return { ok: !blocked || id !== null, line: blocked ? `증원 대기 (${blocked})` : `수호자 증원 요청${id !== null ? ` · 우편 ${cardLabel(id)}` : ''}`, ref: id !== null ? postedMsgRef(id) : `hand-pool:${input.target}` };
    },
    readActivePool() {
      // HANDS-POOL-DYNAMIC: the live pool GUARDIAN persisted under the state root (clamped to the hands.yaml limits) — an install
      // never resets it · no record yet → the limits.
      return (require('../../kit/resource-facts/active-pool-dynamic.js') as typeof import('../../kit/resource-facts/active-pool-dynamic.js')).liveActivePool();
    },
    async decide(input) {
      const { elanDecide } = await import('../../kit/elan-resident/decide.js');
      const { appendJsonl } = await import('../../kit/elan-resident/contract.js');
      const { join } = await import('node:path');
      return elanDecide(input, { record: (d) => appendJsonl(join(stateRoot, 'loop-agents', AGENT_ID, 'elan-decisions.jsonl'), d) });
    },
    // WORKER-UNIFY (one join · one idle definition): the hands are the census' hand rows — the same pane listing, discovery
    // fold, brain (observed, else the seat-model directive) and idle predicate GUARDIAN and RUN-DOCTOR read. One census per tick.
    readCensus: (now) => censusOnce(now),
    staleOwners(now, version, snapshot, marks, asking) {
      const { workNextDoorContexts } = require('../../kit/work-pull/board-walk-live.js') as typeof import('../../kit/work-pull/board-walk-live.js');
      const { staleOwners } = require('../../kit/work-pull/stale-owners.js') as typeof import('../../kit/work-pull/stale-owners.js');
      doorContexts ??= workNextDoorContexts(io.workNextContext);
      return staleOwners(doorContexts(now, false), instanceRoot(), version, snapshot, marks, asking);
    },
    readHostBrains: (now) => readWorldHostBrains(now),
    readQuarantined: (now) => quarantinedOnce(now),
    readAskingSeats: (now, freshMin) => {
      try {
        const { readTailRows } = require('../../kit/pipeline-check/probes.js') as typeof import('../../kit/pipeline-check/probes.js');
        const { fedStatePath } = require('../../fed-state/ledger.js') as typeof import('../../fed-state/ledger.js');
        return askingSeatsFromFacts(readTailRows(fedStatePath(stateRoot), ASKING_TAIL_BYTES), now.getTime(), freshMin);
      } catch { return null; }
    },
    async readHands(now) {
      try {
        const c = await censusOnce(now);
        if (!c || handsUnknown(c)) return null;   // a hand source unreadable = unknown, never «no hands» (census.ts handsUnknown)
        const runtimeOf = (() => {
          const out = new Map<string, string>();
          try {
            const sr = require('../../loops/seat-registry.js') as typeof import('../../loops/seat-registry.js');
            const r = sr.readSeatRegistry(sr.seatRegistryPath(instanceRoot()));
            if (r.status === 'ready') for (const row of r.registry.seats) if (row.runtime) out.set(row.address.toUpperCase(), row.runtime);
          } catch { /* fail-soft */ }
          return out;
        })();
        const quarantined = quarantinedOnce(now);
        const brainFamilies = new Map(c.profiles.map(p => [p.id, p.brain?.family]));
        return censusHandViews(c, seat => isJudgeHand(seat), seat => runtimeOf.get(seat))
          .map(h => ({ ...h, brainFamily: brainFamilies.get(h.seat) }))
          .filter(h => !quarantined.has(h.seat.toUpperCase()));
      } catch { return null; }
    },
    lookAtSeats(now) {
      const { agentHome } = require('../memory.js') as typeof import('../memory.js');
      const { lookAtSeats, SEATS_FILE } = require('../../kit/fleet-conductor/seat-wait.js') as typeof import('../../kit/fleet-conductor/seat-wait.js');
      const { waitingGoals } = require('../../kit/fleet-conductor/goal-queue.js') as typeof import('../../kit/fleet-conductor/goal-queue.js');
      const { readRunTable } = require('../../kit/run-table/index.js') as typeof import('../../kit/run-table/index.js');
      const page = readRunTable(stateRoot, now), fleet = page.parts.fleet!;
      if (fleet.at === null || fleet.late) return null;   // the page RUN-DOCTOR reads too (ONE-PAGE-OF-RUNS)
      const min = (key: string) => pn(key) * 60_000;   // not-policy: minutes to milliseconds
      const p = { lateMs: min('seat_late_min'), windowMs: min('seat_window_min'), gapMs: min('seat_gap_min'), restMs: min('seat_rest_min'), settleMs: min('seat_settle_min'), idsMax: pn('seat_first_max'), repairsMax: pn('seat_repairs_max') };
      const file = join(agentHome(stateRoot, AGENT_ID), SEATS_FILE), queued = waitingGoals(agentHome(stateRoot, 'fleet-conductor'));
      let last: SeatRow | null = null;
      try { last = JSON.parse(readFileSync(file, 'utf8')) as SeatRow; } catch { /* the first look */ }
      // A goal with a write on its way keeps that write: the queue applies only the newest one.
      return lookAtSeats(page.waits.filter(g => !queued.has(g.id)), page.parts.seats!.late ? null : page.seats, last, p, now);
    },
    writeSeats(row) {
      const { agentHome } = require('../memory.js') as typeof import('../memory.js');
      const { SEATS_FILE } = require('../../kit/fleet-conductor/seat-wait.js') as typeof import('../../kit/fleet-conductor/seat-wait.js');
      const home = agentHome(stateRoot, AGENT_ID), file = join(home, SEATS_FILE);
      mkdirSync(home, { recursive: true });
      writeFileSync(`${file}.tmp`, `${JSON.stringify(row)}\n`);
      renameSync(`${file}.tmp`, file);
    },
    writeFleetLine(now, add = []) { return (require('../../kit/dispatch/fleet-line.js') as typeof import('../../kit/dispatch/fleet-line.js')).writeDspFleetLine(stateRoot, now, add); },
    controlFleetShares(now, signal) { return (require('../../kit/dispatch/fleet-share-controller.js') as typeof import('../../kit/dispatch/fleet-share-controller.js')).controlFleetShares((require('../../instance/cli-bin.js') as typeof import('../../instance/cli-bin.js')).runtimeRoot(), stateRoot, now, signal); },
    stepForSeats(step, now) {
      const { agentHome } = require('../memory.js') as typeof import('../memory.js');
      if (step.way === 'first') {   // one way to the front: the line (the conductor still reads `op: 'first'` files queued by an older build)
        (require('../../kit/dispatch/fleet-line.js') as typeof import('../../kit/dispatch/fleet-line.js')).writeDspFleetLine(stateRoot, now, step.ids.map(id => ({ id, rule: 'longest-wait', why: `${step.code}: waited longest behind a hold on the server's side` })));
        return;
      }
      const { recordFailure } = require('../../kit/failure-inbox/index.js') as typeof import('../../kit/failure-inbox/index.js');
      const twice = step.way === DOCTOR;   // another key: the repair that did not help is not opened a third time
      recordFailure(twice ? `Two repairs did not end this hold of fleet goals: ${step.code}` : `Fleet seats are free while goals wait: ${step.code}`, { kind: 'loop', by: twice ? 'RUN-DOCTOR' : 'DSP', ref: `fleet-wait:${step.code}${twice ? ':after-two-repairs' : ''}`, signature: `${step.code}${twice ? ':after-two-repairs' : ''}`,
        evidence: `${twice ? `Two repairs for fleet-wait:${step.code} were opened and the hold stayed. Read what they changed and why it did not help, then name and fix the real cause. ` : ''}${step.count} goals held, the oldest for ${step.oldestMin} minutes: ${step.why}.${step.heldIds?.length ? ` Held goal IDs: ${step.heldIds.join(', ')}.` : ''} Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.${step.code}` }, stateRoot, now.getTime());
    },
    writeWorkingHands(row) {
      const { agentHome } = require('../memory.js') as typeof import('../memory.js');
      const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
      const { join } = require('node:path') as typeof import('node:path');
      const home = agentHome(stateRoot, AGENT_ID);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'working-hands.json'), `${JSON.stringify(row)}\n`);
    },
    readCells() {
      try {
        const cl = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
        const { releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
        const version = boardVersion();
        // POOL-PULL-NEEDS-SPEC: `eln work next` skips an unowned cell without a done-when — never hint/wake a hand onto it
        // (the board steward lists it to OP as needs-spec).
        const { livePullRequiresDoneWhen } = require('../../seat/seat-assign-wip1.js') as typeof import('../../seat/seat-assign-wip1.js');
        const { needsSpec } = require('../../steward/space/work-next.js') as typeof import('../../steward/space/work-next.js');
        const requireDoneWhen = livePullRequiresDoneWhen();
        const isCoordinator = liveCoordinatorTest();
        const items = cl.listChecklist(version, releaseLedgerRoot()).items;
        // STEWARD-READY-LANES — the shared lane reader (unreadable → no lanes: the pre-lane board).
        const lanes = (() => { try { return (require('../../steward/space/sources.js') as typeof import('../../steward/space/sources.js')).liveCellLanes(version, items).cells; } catch { return {}; } })();
        // WORK-PULL-REACHES-ROSTER — the shared order ⊕ «[WIP 잔류 …]» never ⊕ a cell a hand is writing is that hand's
        // (writer claim younger than the lease · the hand's activity is the hand pool's, not read here).
        const pp = require('../../kit/work-pull/index.js') as typeof import('../../kit/work-pull/index.js');
        const live = pp.livePullPolicy();
        const rosterRank = live.error ? undefined : pp.rosterRank(pp.readRoster(instanceRoot()), version);
        const nowMs = Date.now();
        const writing = (i: (typeof items)[number]): boolean => !live.error && !!i.writer && pp.claimUntilMs({ claim: Date.parse(i.writer.at), 'cell-change': Date.parse(i.updatedAt) }, live.policy) >= nowMs;
        const kept = items.filter(i => !waitingForOrder(i)).filter(i => live.error || i.status !== 'yellow' || (pp.pullClass(i, live.policy) !== 'never' && !writing(i)));
        const order = live.error ? new Map<string, number>() : new Map([...kept].sort((a, b) => pp.comparePull(a, b, live.policy, rosterRank) || a.id.localeCompare(b.id)).map((i, n) => [i.id, n]));
        // DUP-PR-SAME-CELL-SUPERSEDE — cells that already have an open PR are excluded from DSP assignment.
        const openByCell = (() => {
          try {
            const ds = require('../../kit/pr-aging/dup-supersede.js') as typeof import('../../kit/pr-aging/dup-supersede.js');
            const cached = ds.readCachedOpenPrs(instanceRoot()).map(p => ({ pr: p.number, title: p.title, body: p.body, headRef: p.headRefName }));
            return ds.openPrsByCell(cached, new Set(items.map(i => i.id)));
          } catch { return new Map<string, number[]>(); }
        })();
        const cells = kept.filter(i => !requireDoneWhen || i.status !== 'yellow' || !needsSpec(i)).map(i => ({
          ...(order.has(i.id) ? { rank: order.get(i.id)!, pullRank: order.get(i.id)!, roster: pp.rosterClass(i, live.policy, rosterRank) } : {}),
          isMust: !!i.must, evidence: i.evidence?.split('\n', 1)[0],
          id: i.id, title: i.title, status: i.status, ...(i.owner ? { owner: i.owner } : {}), ...(i.priority ? { priority: i.priority } : {}),
          ...(i.owner && isCoordinator(i.owner) ? { coordinatorHeld: true } : {}), ...(lanes[i.id] ? { lane: lanes[i.id] } : {}),
          ...(openByCell.get(i.id)?.length ? { openPrs: openByCell.get(i.id)! } : {}),
          ...(i.predecessors ? { predecessors: i.predecessors } : {}), ...(i.dispatchKind ? { dispatchKind: i.dispatchKind } : {}),
          paths: (() => { try { return cl.parseChecklistTargetPaths([i.body ?? '', i.doneCriterion ?? ''].join('\n')); } catch { return []; } })(),
          ...(() => { try { const sa = require('../../kit/seat-area/index.js') as typeof import('../../kit/seat-area/index.js'); const p = sa.cellAreaPaths({ id: i.id, title: i.title, body: i.body ?? '', doneCriterion: i.doneCriterion ?? '' }); return p.length ? { areaPaths: p } : {}; } catch { return {}; } })(),
        }));
        // ASSIGN-ONE-DOOR — open vacancies of this board first.
        const vacant = (() => { try { return new Set((require('../../kit/stage-ledger/assign.js') as typeof import('../../kit/stage-ledger/assign.js')).liveOpenVacancies(nowMs).filter(v => v.version === version).map(v => v.cell)); } catch { return new Set<string>(); } })();
        // RX-ACTOR-READS: open organ prescriptions addressed to DSP (TC · UX · MK super Elans' front-red rows) rank first, like a vacancy.
        const owed = (() => { try { return (require('../../kit/elan-organ/rx-actor.js') as typeof import('../../kit/elan-organ/rx-actor.js')).liveOwedCells(stateRoot, 'DSP', version); } catch { return new Set<string>(); } })();
        return { version, cells: (require('../../kit/stage-ledger/assign.js') as typeof import('../../kit/stage-ledger/assign.js')).withVacancyRank(cells, new Set([...vacant, ...owed])) };
      } catch { return null; }
    },
    readHints(now) {
      try {
        const { readPriorityOrder } = require('../../steward/space/work-next-cli.js') as typeof import('../../steward/space/work-next-cli.js');
        const out: Record<string, Hint> = {};
        for (const [cell, h] of Object.entries(readPriorityOrder(instanceRoot()).hints ?? {})) if (Date.parse(h.until) > now.getTime()) out[cell] = { seat: h.seat, until: h.until };
        return out;
      } catch { return null; }
    },
    hint(cell, seat, by, now) {
      const { addPullHints } = require('../../steward/space/work-next-cli.js') as typeof import('../../steward/space/work-next-cli.js');
      addPullHints(instanceRoot(), [{ cell, seat }], by, now.getTime());
    },
    unhint(cell) {
      const { readPriorityOrder, priorityOrderPath } = require('../../steward/space/work-next-cli.js') as typeof import('../../steward/space/work-next-cli.js');
      const { renameSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
      const root = instanceRoot();
      const cur = readPriorityOrder(root);
      if (!cur.hints?.[cell]) return false;
      const hints = { ...cur.hints }; delete hints[cell];
      const path = priorityOrderPath(root);
      // Same row shape addPullHints writes; the cell keeps its place in priorityOrder (only the seat hint goes).
      writeFileSync(`${path}.tmp`, `${JSON.stringify({ order: cur.order, at: new Date().toISOString(), by: AGENT_ID.toUpperCase(), hints })}\n`);
      renameSync(`${path}.tmp`, path);
      return true;
    },
    modelFor(seat, cell, now) {
      if (isSeatCoordinator(seat)) return { line: 'Coordinator keeps its seat model', tier: 'seat' };
      const m = require('../../seat/model-by-difficulty.js') as typeof import('../../seat/model-by-difficulty.js');
      const { priorAttempts } = require('../../seat/seat-assign-live.js') as typeof import('../../seat/seat-assign-live.js');
      const d = m.directiveFor({ seat, cell: cell.id, facts: { cellId: cell.id, paths: cell.paths, priorAttempts: priorAttempts(cell.id) }, usedShare: m.liveUsedShare, by: AGENT_ID, now });
      if (!d) { m.noModelFallback({ root: instanceRoot(), seat, cell: cell.id, note: 'no acceptable model under the budget', by: AGENT_ID, now }); return { line: 'model: no acceptable model under the budget — your tab returns to its default model (no paid bypass)', tier: m.cellDifficulty({ cellId: cell.id, paths: cell.paths }).tier }; }
      m.writeSeatModelDirective(instanceRoot(), d);
      return { line: m.directiveLine(d), tier: d.tier };
    },
    claimFor(seat, now) {
      // STEWARDS-LIVE — the one claim-for door steward:hq calls too (shared wake ledger first → `eln work next`): two
      // supervisors never pair the same hand inside the ledger's window.
      const { claimForHandLive } = require('../../kit/work-pull/claim-for-live.js') as typeof import('../../kit/work-pull/claim-for-live.js');
      const r = claimForHandLive(seat, { by: AGENT_ID.toUpperCase(), nowMs: now.getTime() });
      return r.ok ? { ok: true, cell: r.cell, line: r.line } : { ok: false, line: `${r.reason} — ${r.line.slice(0, 120)}` };
    },
    wakeClaimed: (seat, _cell, mailId) => (require('../../kit/work-pull/claim-for-live.js') as typeof import('../../kit/work-pull/claim-for-live.js')).wakeClaimedHand(seat, mailId, AGENT_ID.toUpperCase()),
    seatFit(seat, cell) {
      const sa = require('../../kit/seat-area/index.js') as typeof import('../../kit/seat-area/index.js');
      const f = sa.liveSeatFit()(seat, areaCellOf(cell));
      return f.ok ? { ok: true, rule: f.rule, area: f.area } : { ok: false, reason: f.reason };
    },
    unclaim(cell, seat) {
      const cl = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      const { releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
      const version = boardVersion();
      const item = cl.listChecklist(version, releaseLedgerRoot()).items.find(i => i.id === cell);
      if (!item) return false;
      const reason = `dsp unclaim (undo of claim-for ${cell}@${seat})`;
      if (item.writer?.seat?.toUpperCase() === seat) return cl.setWriterIf(version, cell, { expectedOwner: item.owner ?? null, expectedWriter: item.writer.seat, to: null, actor: AGENT_ID.toUpperCase(), reason }).outcome === 'swapped';
      if ((item.owner ?? '').split('/')[0]!.toUpperCase() === seat) return cl.swapOwnerIf(version, cell, { expectedOwner: item.owner!, to: null, actor: AGENT_ID.toUpperCase(), reason }).outcome === 'swapped';
      return false;
    },
    ...overdueAssignDoors(() => {
      const { MsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const { defaultMsgStorePath } = require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js');
      return new MsgStore(io.msgStorePath ?? defaultMsgStorePath());
    }),
    post: (key, to, body) => post(key, to, body, 'coord'),
    mailSeen(mailId, seat) {
      try {
        const { MsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const { defaultMsgStorePath } = require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js');
        const { receiptReaches } = require('../../msg/msg-receipts.js') as typeof import('../../msg/msg-receipts.js');
        const store = new MsgStore(defaultMsgStorePath(), { readOnly: true });
        // seen = a seen-or-later receipt for this seat, or its ack cursor already past the mail (cursor acks write no row).
        try { return store.listReceipts({ messageId: mailId }).some(r => r.recipient.toUpperCase() === seat.toUpperCase() && receiptReaches(r.state, 'seen')) || store.getCursor(seat) >= mailId; }
        finally { store.close(); }
      } catch { return null; }
    },
    async wake(seat, cell, mailId) {
      try {
        const { claimSeatWake, defaultWakeLedgerPath } = require('../../seat/wake-ledger.js') as typeof import('../../seat/wake-ledger.js');
        const claim = claimSeatWake(defaultWakeLedgerPath(), { seat, cell, by: AGENT_ID.toUpperCase(), atMs: Date.now() });
        if (!claim.ok) return `wake skipped (${claim.line})`;
        const { wakeRecipient } = require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js');
        const woke = await wakeRecipient(seat, mailId, { from: AGENT_ID.toUpperCase(), kind: 'coord' });
        return `wake ${woke.result}${woke.reason ? ` (${woke.reason})` : ''}`;
      } catch (e) { return `wake failed (${(e instanceof Error ? e.message : String(e)).slice(0, 80)})`; }
    },
  };
}
