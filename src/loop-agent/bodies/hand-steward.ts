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
//   관측 = hand pool (liveHandPool) ⊕ current checklist (yellow · unowned or coordinator-held · predecessors) ⊕ hints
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
import { RECIPE_DOOR_LINE } from '../../kit/recipe-book/index.js';
import { filterByActivePool, llmActivePool, type ActivePoolPolicy } from '../../kit/resource-facts/llm-pack.js';
import { areaCellOf, pickByArea } from '../../kit/seat-area/index.js';
import { claimedWithoutTurn } from '../../kit/work-pull/claim-for.js';
import type { AgentCard } from '../card.js';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { livePost } from '../live.js';
import { pn } from '../policy-context.js';
import { blockedHandsIncidents, type StuckHandsTally } from '../../kit/stuck-hands/index.js';
import { recoveryCovers, type RecoveryHold } from '../../kit/op-phase/index.js';
import { isSupplyReadyCell } from '../../kit/supply-ready/index.js';

export const AGENT_ID = 'dsp';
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
  /** HANDS-ACTIVE-POOL-WIRE: host where the hand tab runs (used for `active_pool.spread: per-host`). */
  readonly host?: string;
}
export interface Cell { readonly id: string; readonly title: string; readonly status: string; readonly owner?: string; readonly priority?: string; readonly predecessors?: readonly string[]; readonly dispatchKind?: string; readonly paths: readonly string[];
  /** The owner is a coordinator (HQ or ladder depth 2) — the cell is on the board, same as `eln work next` (leaders route, hands work). */
  readonly coordinatorHeld?: boolean;
  /** green-triage lane (cell-wait.ts HandLane): judge = lane a (JUD signs · not hand work) · evidence = lane b. Absent = supply. */
  readonly lane?: 'judge' | 'evidence';
  /** WORK-PULL-REACHES-ROSTER — place in the shared order (kit/work-pull comparePull: roster class → roster rank → priority ·
   *  0 = first). Absent = by priority. */
  readonly rank?: number;
  /** SEAT-AREA-GUARD-ALL-PATHS — every repo path the cell names (kit/seat-area cellAreaPaths over title ⊕ body ⊕ done-when),
   *  the same signal `eln seat assign` checks. Absent = only the labelled `paths`. */
  readonly areaPaths?: readonly string[];
  /** DUP-PR-SAME-CELL-SUPERSEDE — open PR numbers already implementing this cell (DSP never assigns a second hand). */
  readonly openPrs?: readonly number[]; }
export interface Hint { readonly seat: string; readonly until: string }

export interface DspDeps {
  /** Federation hand pool (null = unreadable). */
  readHands(now: Date): Promise<readonly Hand[] | null> | readonly Hand[] | null;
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
  wake(seat: string, cell: string, mailId: number | string): Promise<string> | string;
  /** SUPERVISORS-EXECUTE-NOT-PROPOSE: claim the hand's next cell through `eln work next` (the hinted cell ranks first for it) —
   *  the claimed cell id, or why not. Absent (a world without the claim door) = hints only, as before. */
  claimFor?(seat: string, now: Date): { ok: true; cell: string; line: string } | { ok: false; line: string };
  /** STEWARDS-LIVE — the wake after claimFor: the one claim-for door (kit/work-pull/claim-for) already claimed the shared
   *  wake ledger, so this only types into the pane. Absent = `wake` (a world whose claimFor does not touch the ledger). */
  wakeClaimed?(seat: string, cell: string, mailId: number | string): Promise<string> | string;
  /** Undo of claimFor: compare-and-set the cell's writer / owner `seat` → none (false = it is no longer the hand's). */
  unclaim?(cell: string, seat: string): boolean;
  /** SEAT-AREA-GUARD (graphs/policies/seat-roles.yaml · kit/seat-area seatTakesCell): may this hand be handed this cell?
   *  Absent = every pair fits (pre-policy). */
  seatFit?(seat: string, cell: Cell): { ok: true; rule: string; area?: boolean } | { ok: false; reason: string };
  /** HAND-POOL-LEDGER-SCALE — the demand signal (signal only): ready cells · idle hands · live hands, one fed-state row per
   *  observe. The guardian's hand-pool graph reads it and decides the scale. Absent = no signal. Fail-open. */
  recordDemand?(s: { ready: number; idle: number; hands: number }): void;
  /** STUCK-HAND-DETECTION ⓐ — hands stuck on someone (open ✋ ⊕ work blocks ⊕ pane codes ⊕ screens, remote hosts included) and
   *  the fuel-exhausted providers seen on hand screens. Absent / throws = not measured (KPI blocked_hands «?»). */
  readStuck?(now: Date): Promise<StuckRead | null> | StuckRead | null;
  /** The KPI file of blocked_hands (agent.yaml kpis · from blocked-hands.json). Absent = not written. */
  writeStuck?(row: { at: string; kpi: { blocked_hands: number; unobserved: number }; line: string }): void;
  /** HANDS-ACTIVE-POOL-WIRE: `hands.yaml active_pool` policy reader (absent = pre-policy, all hands eligible). */
  readActivePool?(): ActivePoolPolicy | null;
  /** OP-PHASE RECOVERY (kit/op-phase liveRecoveryHold): the run doctor's cause in force — its cells (and cells whose open PR is the
   *  cause's) are not assigned / claimed until the phase ends (the owner's fix first). Absent / null / throws = no hold. */
  readRecovery?(now: Date): RecoveryHold | null;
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
const mailSeenReadback = (seat: string, mailId: number | string) => ({ action: 'mail-seen', target: seat.toUpperCase(), ref: `mail:${mailId}` });

export function createBody(env: BodyEnv, deps: DspDeps = liveDeps(env.stateRoot, env.card)): AgentBody {
  let lastHands: readonly Hand[] = []; let lastCells: readonly Cell[] = []; let lastHints: Record<string, Hint> = {}; let lastVersion = '';
  let lastPool: ActivePoolPolicy | null = null;
  let lastExcluded = new Map<string, string>();
  let lastStale: Array<{ cell: Cell; hand: Hand; ageMin: number }> = [];
  let lastNoStart: Array<{ cell: string; seat: string; ageMin: number }> = [];
  let lastHold: RecoveryHold | null = null;
  const heldWhy = (c: Cell): string | null => recoveryCovers(lastHold, c.id, c.openPrs ?? []);
  const stuckOf = async (now: Date, afterMin: number | null, facts: string[]): Promise<{ key: string; owner: string; detail: string; refs: string[] }[]> => {
    if (!deps.readStuck) return [];
    let read: StuckRead | null = null;
    try { read = await deps.readStuck(now); } catch { read = null; }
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
      const nowMs = ctx.now.getTime();
      const hands = await deps.readHands(ctx.now);
      const board = deps.readCells();
      const hints = deps.readHints(ctx.now) ?? {};
      const activePool = deps.readActivePool ? (() => { try { return deps.readActivePool!(); } catch { return null; } })() : null;
      lastHands = hands ?? []; lastCells = board?.cells ?? []; lastHints = hints; lastVersion = board?.version ?? '';
      lastPool = activePool;
      lastHold = deps.readRecovery ? (() => { try { return deps.readRecovery!(ctx.now); } catch { return null; } })() : null;
      const facts: string[] = [];
      if (!hands) facts.push('손 풀(hand pool) 을 읽지 못함 — KPI 모름');
      if (!board) facts.push('체크리스트를 읽지 못함 — KPI 모름');
      if (!hands || !board) return { kpi: null, subjects: [], facts };
      const poolFilter = filterByActivePool(hands, hints, activePool);
      lastExcluded = new Map(poolFilter.excluded.map((e) => [e.seat.toUpperCase(), e.reason]));
      const hintedSeats = new Set(Object.values(hints).map(h => h.seat.toUpperCase()));
      const closed = new Set(board.cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
      const claimed = deps.claimFor ? claimedSeats(ctx.state.acted, nowMs, pn('claim_hold_min')) : new Set<string>();
      const idle = poolFilter.eligible.filter(h => h.state === 'idle' && !h.judge && !h.cell && !claimed.has(h.seat.toUpperCase()));
      if (poolFilter.excluded.length) {
        facts.push(`활성 풀 제외 ${poolFilter.excluded.length}(${poolFilter.excluded.slice(0, 6).map((e) => e.seat).join('·')})`);
      }
      lastStale = !deps.claimFor ? [] : staleHints(hints, ctx.state.acted, hands, board.cells, nowMs, pn('claim_after_hint_min')).filter(x => !heldWhy(x.cell));
      if (lastHold) { const n = board.cells.filter(c => isReady(c, closed) && heldWhy(c)).length; facts.push(`수습 국면 — 원인 ${lastHold.cause}(주인 ${lastHold.owner}) 의 준비 칸 ${n} 배정 중지`); }
      lastNoStart = !deps.claimFor ? [] : claimedWithoutTurn(ctx.state.acted, hands, nowMs, pn('claim_start_min'), pn('claim_hold_min'));
      const idleFree = idle.filter(h => !hintedSeats.has(h.seat.toUpperCase()));
      const ready = board.cells.filter(c => isReady(c, closed));
      const readyFree = ready.filter(c => !hints[c.id]);
      const idleMin = Math.round(idle.reduce((s, h) => s + (h.since ? Math.max(0, nowMs - h.since) / 60_000 : 0), 0));
      const held = ready.filter(c => c.coordinatorHeld).length;
      const judgeLane = board.cells.filter(c => c.status === 'yellow' && c.lane === 'judge').length;
      try { deps.recordDemand?.({ ready: ready.length, idle: idle.length, hands: hands.filter(h => h.state !== 'no-pane' && !h.judge).length }); } catch { /* a signal never blocks the tick */ }
      facts.push(`판 ${board.version} · 놀고 있는 손 ${idle.length}(힌트 대기 ${idle.length - idleFree.length}) · 준비 칸 ${ready.length}(조율자 보유 ${held} · 힌트 ${ready.length - readyFree.length}) · 유휴 손-분 ${idleMin}${judgeLane ? ` · 판정 줄(a) ${judgeLane} 제외(JUD)` : ''}`);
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
      const stuckIncidents = await stuckOf(ctx.now, ctx.state ? (() => { try { return pn('blocked_hands_incident_min'); } catch { return null; } })() : null, facts);
      const all = [...incidents, ...stuckIncidents];
      return { kpi: Math.min(idleFree.length, readyFree.length), subjects, facts, ...(all.length ? { incidents: all } : {}) };
    },
    plan(_obs, ctx): PlannedAction[] {
      // an untaken hint → claim it for the hand (never a second hint); the other idle hands get their first hint
      const release = lastNoStart.map(({ cell, seat, ageMin }) => ({ action: 'unclaim', target: target(cell, seat), why: `${seat} 가 대신 잡은 ${cell} 를 ${Math.round(ageMin)}분 시작 안 함 — 풀어서 다음 손` }));
      const claim = lastStale.map(({ cell, hand, ageMin }) => ({ action: 'claim-for', target: target(cell.id, hand.seat), why: `${hand.seat} 가 ${cell.id} 힌트를 ${Math.round(ageMin)}분 안 잡음 — 대신 잡고 깨움` }));
      const claimed = deps.claimFor ? claimedSeats(ctx.state.acted, ctx.now.getTime(), pn('claim_hold_min')) : new Set<string>();
      const poolEligible = filterByActivePool(lastHands, lastHints, lastPool).eligible;
      const hands = poolEligible.filter(h => !claimed.has(h.seat.toUpperCase()));
      const fit = deps.seatFit ? (seat: string, cell: Cell) => deps.seatFit!(seat, cell) : undefined;
      const cells = lastHold ? lastCells.filter(c => !heldWhy(c)) : lastCells; // OP-PHASE RECOVERY: the cause's cells wait
      return [...release, ...claim, ...pairsFitting(hands, cells, lastHints, fit).map(({ hand, cell }) => {
        const f = fit?.(hand.seat, cell);
        return { action: 'assign', target: target(cell.id, hand.seat),
          why: `${hand.seat} idle · ${cell.id} ${cell.priority ?? '-'} 준비(${cell.coordinatorHeld ? `조율자 ${cell.owner} 보유` : '주인 없음'} · 선행 닫힘)${f?.ok ? ` · area match: ${f.rule}` : ''}` };
      })];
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
          const hand = lastHands.find(h => h.seat.toUpperCase() === p.seat);
          const cell = lastCells.find(c => c.id === p.cell);
          const closed = new Set(lastCells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
          if (!hand || hand.state !== 'idle' || hand.judge || hand.cell) return { ok: false, line: `${p.seat}: 지금 놀고 있는 구현 손이 아니다` };
          const excludedWhy = lastExcluded.get(p.seat);
          if (excludedWhy) return { ok: false, line: `${p.seat}: ${excludedWhy}` };
          if (!cell || !isReady(cell, closed)) return { ok: false, line: `${p.cell}: 준비 칸(주인 없음 · 조율자 보유)이 아니다` };
          if (lastHints[cell.id]) return { ok: false, line: `${p.cell}: 이미 ${lastHints[cell.id]!.seat} 에 힌트` };
          const held = heldWhy(cell);
          if (held) return { ok: false, line: `${p.cell}: ${held} — 배정 중지` };
          // SEAT-AREA-GUARD — a coordinator (MK · UX) only gets cells inside its areas; a non-pool seat none.
          let area = '';
          try { const f = deps.seatFit?.(p.seat, cell); if (f && !f.ok) return { ok: false, line: `${p.cell}: ${f.reason}` }; if (f?.ok) area = ` · area match: ${f.rule}`; } catch { /* guard unavailable — the pre-policy hint */ }
          deps.hint(cell.id, p.seat, ctx.card.address, ctx.now);
          const model = deps.modelFor(p.seat, cell, ctx.now);
          // This is a pull request, not an ownership claim. Give the recipient a concrete response deadline.
          const due = new Date(ctx.now.getTime() + 30 * 60_000).toISOString();
          const id = deps.post(`dsp:${cell.id}:${p.seat}:${ctx.now.toISOString().slice(0, 13)}`, p.seat,
            `[${ctx.card.address} · pull] ${cell.id} «${cell.title.slice(0, 80)}» (${lastVersion}) 를 \`eln work next\` 로 잡아라 · 담당 ${p.seat} · 기한 ${due}${area} · ${model.line} · ${RECIPE_DOOR_LINE}`);
          const woke = id !== null ? await deps.wake(p.seat, cell.id, id) : 'mail deduped · no wake';
          return { ok: true, line: `${cell.id} → ${p.seat} 힌트 · ${model.tier}${id !== null ? ` · 우편 #${id} 보냄(수신 확인 대기)` : ''} · ${woke}`, ref: `cell:${cell.id}`, undo: `unassign ${t}`,
            ...(id !== null ? { readback: mailSeenReadback(p.seat, id) } : {}) };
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
          const c = deps.claimFor(p.seat, ctx.now);
          if (!c.ok) return { ok: false, line: `${t}: 대신 잡기 실패 — ${c.line}` };
          deps.unhint(p.cell); // the hint did its job (or another cell was first for the hand) — never re-hinted
          const id = deps.post(`dsp-claim:${c.cell}:${p.seat}`, p.seat,
            `[${ctx.card.address} · 대신 잡음] ${c.cell} 를 네 이름으로 잡았다(${lastVersion} · 힌트 ${Math.round(st.ageMin)}분 무응답 · 임대 ${pn('claim_hold_min')}분 — 진행 신호가 없으면 보드로 돌아간다). 지금 시작: eln release checklist evidence ${c.cell} --json · 못 하면 eln work block ${c.cell} · ${RECIPE_DOOR_LINE}`);
          const woke = id !== null ? await (deps.wakeClaimed ?? deps.wake)(p.seat, c.cell, id) : 'mail deduped · no wake';
          return { ok: true, line: `${c.cell} → ${p.seat} 대신 잡음(${c.line})${id !== null ? ` · 우편 #${id}` : ''} · ${woke}`, ref: `cell:${c.cell}`, undo: `unclaim ${target(c.cell, p.seat)}`,
            before: `hint ${p.cell}@${p.seat} ${Math.round(st.ageMin)}분 무응답`, after: `claimed ${c.cell} by ${p.seat}`,
            ...(id !== null ? { readback: mailSeenReadback(p.seat, id) } : {}) };
        },
      },
      unclaim: {
        describe: 'claim-for 의 되돌림 — 그 손이 아직 그 칸의 writer/주인이면 비운다(compare-and-set · 이미 진행 중이면 안 건드림)',
        run(t): ActionResult {
          const p = parseTarget(t);
          if (!p) return { ok: false, line: `${t}: 대상은 <칸>@<손>` };
          return deps.unclaim?.(p.cell, p.seat) ? { ok: true, line: `${p.cell} 를 ${p.seat} 에게서 비움`, ref: `cell:${p.cell}`, undo: `claim-for ${t}` }
            : { ok: false, line: `${p.cell}: 이제 ${p.seat} 의 칸이 아니다(이미 바뀜)` };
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
    },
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
export function liveDeps(stateRoot: string, card?: AgentCard): DspDeps {
  const post = livePost(stateRoot, card, AGENT_ID);
  const instanceRoot = (): string => (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
  /** WORK-NEXT-AFTER-CUT — the board hands work on (release-loop/working-version.ts: the current board, or the next scheduled
   *  version once its cut is done) — readCells, claim-for (`eln work next`) and unclaim read the same one. */
  const boardVersion = (): string => (require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js')).workingBoardVersion();
  return {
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
    readActivePool() {
      return llmActivePool();
    },
    async readHands(now) {
      try {
        const { liveHandPool } = require('../../seat/hand-pool-live.js') as typeof import('../../seat/hand-pool-live.js');
        const { isJudgeHand } = require('../../seat/hand-pool.js') as typeof import('../../seat/hand-pool.js');
        const { readSeatModelDirective } = require('../../seat/model-by-difficulty.js') as typeof import('../../seat/model-by-difficulty.js');
        const reg = (() => {
          const out = new Map<string, { runtime?: string; host?: string }>();
          try {
            const sr = require('../../loops/seat-registry.js') as typeof import('../../loops/seat-registry.js');
            const r = sr.readSeatRegistry(sr.seatRegistryPath(instanceRoot()));
            if (r.status === 'ready') {
              for (const row of r.registry.seats) {
                out.set(row.address.toUpperCase(), {
                  ...(row.runtime ? { runtime: row.runtime } : {}),
                  ...(row.host ? { host: row.host } : {}),
                });
              }
            }
          } catch { /* fail-soft */ }
          return out;
        })();
        const root = instanceRoot();
        return (await liveHandPool({ now: now.getTime() })).map(h => {
          const seatUp = h.seat.toUpperCase();
          const row = reg.get(seatUp);
          const dir = (() => { try { return readSeatModelDirective(root, seatUp); } catch { return null; } })();
          return {
            seat: h.seat,
            state: h.state,
            ...(h.since !== undefined ? { since: h.since } : {}),
            ...(isJudgeHand(h.seat) ? { judge: true } : {}),
            ...(h.cell ? { cell: h.cell } : {}),
            ...(row?.runtime ? { runtime: row.runtime } : {}),
            ...(row?.host ? { host: row.host } : {}),
            ...(dir?.model ? { model: dir.model } : {}),
          };
        });
      } catch { return null; }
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
        const kept = items.filter(i => live.error || i.status !== 'yellow' || (pp.pullClass(i, live.policy) !== 'never' && !writing(i)));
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
          ...(order.has(i.id) ? { rank: order.get(i.id)! } : {}),
          id: i.id, title: i.title, status: i.status, ...(i.owner ? { owner: i.owner } : {}), ...(i.priority ? { priority: i.priority } : {}),
          ...(i.owner && isCoordinator(i.owner) ? { coordinatorHeld: true } : {}), ...(lanes[i.id] ? { lane: lanes[i.id] } : {}),
          ...(openByCell.get(i.id)?.length ? { openPrs: openByCell.get(i.id)! } : {}),
          ...(i.predecessors ? { predecessors: i.predecessors } : {}), ...(i.dispatchKind ? { dispatchKind: i.dispatchKind } : {}),
          paths: (() => { try { return cl.parseChecklistTargetPaths([i.body ?? '', i.doneCriterion ?? ''].join('\n')); } catch { return []; } })(),
          ...(() => { try { const sa = require('../../kit/seat-area/index.js') as typeof import('../../kit/seat-area/index.js'); const p = sa.cellAreaPaths({ id: i.id, title: i.title, body: i.body ?? '', doneCriterion: i.doneCriterion ?? '' }); return p.length ? { areaPaths: p } : {}; } catch { return {}; } })(),
        }));
        // ASSIGN-ONE-DOOR — open vacancies of this board first.
        const vacant = (() => { try { return new Set((require('../../kit/stage-ledger/assign.js') as typeof import('../../kit/stage-ledger/assign.js')).liveOpenVacancies(nowMs).filter(v => v.version === version).map(v => v.cell)); } catch { return new Set<string>(); } })();
        return { version, cells: (require('../../kit/stage-ledger/assign.js') as typeof import('../../kit/stage-ledger/assign.js')).withVacancyRank(cells, vacant) };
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
    wakeClaimed: (seat, _cell, mailId) => (require('../../kit/work-pull/claim-for-live.js') as typeof import('../../kit/work-pull/claim-for-live.js')).wakeClaimedHand(seat, Number(mailId), AGENT_ID.toUpperCase()),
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
        const woke = await wakeRecipient(seat, Number(mailId), { from: AGENT_ID.toUpperCase(), kind: 'coord' });
        return `wake ${woke.result}${woke.reason ? ` (${woke.reason})` : ''}`;
      } catch (e) { return `wake failed (${(e instanceof Error ? e.message : String(e)).slice(0, 80)})`; }
    },
  };
}
