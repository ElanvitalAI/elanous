// SEAT-STATE-ENUM — one pane's seat status as codes ({state, reason?, since}) and the `els ls --state/--ws` filter.
// The status comes from what the pane's eln reported (a code on the event wire) or from the server's own facts (pane exited,
// output clock, stall window). Nothing here reads a screen: a changed sentence on screen never changes a state.
// 출처: seat-state/OP/orders/SEAT-STATE-ENUM-1123.md (SeatState · BlockReason 표 · pull 절).
import { isSeatState, isBlockReason, seatStateNeedsReason, SEAT_STATES, type BlockReason, type SeatState } from '../agent-events/protocol.js';
import { blockKindOf } from './seat-marks.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

/** What an eln pane reported last (the code event), kept per pane by the server. */
export interface ReportedSeat { readonly state: SeatState; readonly reason?: BlockReason; readonly detail?: string; readonly at: number }

export interface PaneSeatStatus {
  readonly state: SeatState;
  /** Present exactly when `state` needs one (BLOCKED, WAITING_APPROVAL, WAITING_REPLY). */
  readonly reason?: BlockReason;
  readonly detail?: string;
  /** Epoch ms the pane entered this state (with this reason). */
  readonly since: number;
  /** `reported` = the pane's eln said so; `derived` = the server's own facts (exit, output clock, stall window). */
  readonly source: 'reported' | 'derived';
}

export interface SeatStatusInput {
  readonly exited: boolean;
  /** The listing's activity state (working · idle · blocked · exited · done · unknown). */
  readonly activityState: string;
  /** The server's stall verdict for a working pane (ELS-TAB-STATE-BADGE). */
  readonly stalled: boolean;
  /** The pane's own code report, when its eln sent one for the current turn state. */
  readonly reported?: ReportedSeat;
  /** The pane's eln reported the v1 word `waiting-input` without a code. */
  readonly legacyWaitingInput?: boolean;
  /** Folder of the pane not reachable (the server marks it blocked). */
  readonly unavailable?: boolean;
}

/** The state (and reason) without `since` — the caller keeps the clock per pane. */
export function seatStatusOf(input: SeatStatusInput): Omit<PaneSeatStatus, 'since'> & { readonly at?: number } {
  if (input.exited) return { state: 'EXITED', source: 'derived' };
  const r = input.reported;
  if (r) {
    // The server judges a stall: a pane that says WORKING but went quiet past the window is STALLED.
    if (r.state === 'WORKING' && input.stalled) return { state: 'STALLED', source: 'derived' };
    return { state: r.state, ...(r.reason ? { reason: r.reason } : {}), ...(r.detail ? { detail: r.detail } : {}), source: 'reported', at: r.at };
  }
  if (input.legacyWaitingInput) return { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', source: 'derived' };
  if (input.unavailable) return { state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: 'cwd-unavailable', source: 'derived' };
  if (input.activityState === 'working') return { state: input.stalled ? 'STALLED' : 'WORKING', source: 'derived' };
  if (input.activityState === 'exited') return { state: 'EXITED', source: 'derived' };
  // A v1 `blocked` with no code names no reason; the person-needed reading is the honest one.
  if (input.activityState === 'blocked') return { state: 'BLOCKED', reason: 'HUMAN_DECISION', source: 'derived' };
  return { state: 'IDLE', source: 'derived' };
}

/** Keeps `since` per pane: the clock restarts only when the state or the reason changes. */
export function createSeatStatusClock(now: () => number) {
  const seen = new Map<string, { key: string; since: number }>();
  return {
    stamp(pane: string, status: Omit<PaneSeatStatus, 'since'> & { readonly at?: number }): PaneSeatStatus {
      const key = `${status.state}/${status.reason ?? ''}`;
      const prior = seen.get(pane);
      const since = prior && prior.key === key ? prior.since : status.at ?? now();
      if (!prior || prior.key !== key) seen.set(pane, { key, since });
      return { state: status.state, ...(status.reason ? { reason: status.reason } : {}), ...(status.detail ? { detail: status.detail } : {}), since, source: status.source };
    },
    forget(pane: string): void { seen.delete(pane); },
  };
}

/** A `status` value from another host's listing, validated (codes only; anything else is dropped). */
export function parsePaneSeatStatus(value: unknown): PaneSeatStatus | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!isSeatState(raw.state) || typeof raw.since !== 'number' || !Number.isFinite(raw.since)) return undefined;
  const needs = seatStateNeedsReason(raw.state);
  if (needs && !isBlockReason(raw.reason)) return undefined;
  return { state: raw.state, ...(needs && isBlockReason(raw.reason) ? { reason: raw.reason } : {}),
    ...(typeof raw.detail === 'string' ? { detail: raw.detail.slice(0, 200) } : {}), since: raw.since,
    source: raw.source === 'reported' ? 'reported' : 'derived' };
}

/** `--state BLOCKED,WAITING_APPROVAL` → the codes; an unknown word is an error that names the valid codes. */
export function parseStateFilter(text: string): { ok: true; states: SeatState[] } | { ok: false; message: string } {
  const words = text.split(',').map((word) => word.trim().toUpperCase()).filter(Boolean);
  const bad = words.filter((word) => !isSeatState(word));
  if (words.length === 0 || bad.length > 0) return { ok: false, message: `els ls --state: unknown state ${bad.join(',') || '(empty)'}; one of ${SEAT_STATES.join(', ')}` };
  return { ok: true, states: words as SeatState[] };
}

interface ListedPane { readonly workspace?: unknown; readonly ws?: unknown; readonly status?: unknown; readonly seat?: unknown; readonly host?: unknown; readonly address?: unknown }

/** HND-ONE-SPACE (대표 12-02 12:5x): the hand pool's rule — which seats are pool hands and the one space they belong to (HND). */
export interface HandsSpace { readonly isHand: (seat: string) => boolean; readonly home: string }

/** HND-ONE-SPACE — the hand pool's space rule from seat-roles.yaml (pool hands · hands.home_workspace) · unreadable = none. */
export function liveHandsSpace(): HandsSpace | undefined {
  try {
    const { liveSeatRoles } = require('../kit/seat-area/index.js') as typeof import('../kit/seat-area/index.js');
    const { isPoolHand } = require('../kit/seat-area/display.js') as typeof import('../kit/seat-area/display.js');
    const { policy, source } = liveSeatRoles();
    const home = policy.hands?.homeWorkspace;
    return source === 'yaml' && home ? { isHand: (seat: string) => isPoolHand(seat, policy), home } : undefined;
  } catch { return undefined; }
}

/** The space a listed pane belongs to: a pool hand → the hands' home (HND) on whichever host its pane runs; any other pane → its
 *  workspace name (else its workspace id). The host is never a space — it is the pane's `host` (boardHostOf). */
export function boardSpaceOf(pane: ListedPane, hands?: HandsSpace): string {
  const seat = typeof pane.seat === 'string' ? pane.seat : '';
  if (seat && hands) { try { if (hands.isHand(seat)) return hands.home; } catch { /* unreadable rule: the workspace name */ } }
  return typeof pane.workspace === 'string' && pane.workspace ? pane.workspace : typeof pane.ws === 'string' ? pane.ws : '';
}

/** The host a listed pane runs on: the federation's `host` field, else the address head («msb1:w…/t…/p…» → msb1). */
export function boardHostOf(pane: ListedPane): string {
  if (typeof pane.host === 'string' && pane.host) return pane.host;
  const address = typeof pane.address === 'string' ? pane.address : '';
  const at = address.indexOf(':');
  return at > 0 ? address.slice(0, at) : '';
}
interface ListedWorkspace { readonly id?: unknown; readonly name?: unknown; readonly coordinatorSeat?: unknown }

/**
 * Which spaces a viewer sees in a state query (#39757 coordinator hierarchy): OP, the HQ coordinator seat and a seatless
 * caller see every space; a seat that coordinates spaces sees those spaces; any other seat sees every space (reading is free).
 * Returns undefined for «all», else the space names.
 */
export function viewerSpaces(viewer: string | null | undefined, listed: { readonly hqCoordinatorSeat?: unknown; readonly workspaces?: readonly ListedWorkspace[] }): string[] | undefined {
  if (!viewer || viewer === 'unknown' || isOpFaceSeat(viewer) || viewer === listed.hqCoordinatorSeat) return undefined;
  const own = (listed.workspaces ?? []).filter((ws) => ws.coordinatorSeat === viewer && typeof ws.name === 'string').map((ws) => ws.name as string);
  return own.length > 0 ? own : undefined;
}

/** Keep panes whose status is one of `states` (when given) and whose space is `ws` (when given) and inside `scope`. */
export function filterPanesBySeatState<P extends ListedPane>(panes: readonly P[], opts: { states?: readonly SeatState[]; ws?: string; scope?: readonly string[]; hands?: HandsSpace; host?: string }): P[] {
  return panes.filter((pane) => {
    const space = boardSpaceOf(pane, opts.hands);
    if (opts.ws !== undefined && space !== opts.ws) return false;
    if (opts.scope && !opts.scope.includes(space)) return false;
    if (opts.host !== undefined && boardHostOf(pane).toLowerCase() !== opts.host.toLowerCase()) return false;
    if (!opts.states) return true;
    const status = parsePaneSeatStatus(pane.status);
    return status !== undefined && opts.states.includes(status.state);
  });
}

interface BoardPane extends ListedPane { readonly address?: unknown; readonly seat?: unknown; readonly title?: unknown; readonly model?: unknown }

/** `els status-board` rows: seat · state · reason · since (age) · model · address. Codes only; a pane without a status reads «?».
 *  With `spaces` (HND-ONE-SPACE): a SPACE column first and a HOST column after the seat — rows grouped by space (first-seen order,
 *  each space's rows in listing order), so every host's hands read as one HND block with the host as a column, not a space. */
export function statusBoardLines(panes: readonly BoardPane[], nowMs: number, spaces?: { readonly hands?: HandsSpace }): string[] {
  const age = (since: number): string => { const s = Math.max(0, Math.floor((nowMs - since) / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`; };
  const order: string[] = [];
  const spaceOf = (pane: BoardPane): string => { const sp = boardSpaceOf(pane, spaces?.hands) || '-'; if (!order.includes(sp)) order.push(sp); return sp; };
  const rows = panes.map((pane) => {
    const status = parsePaneSeatStatus(pane.status);
    const who = typeof pane.seat === 'string' && pane.seat ? pane.seat : typeof pane.title === 'string' ? pane.title : '?';
    const cells = [who, status?.state ?? '?', status?.reason ?? '-', status ? age(status.since) : '-', typeof pane.model === 'string' && pane.model ? pane.model : '-', typeof pane.address === 'string' ? pane.address : ''];
    return spaces ? [spaceOf(pane), who, boardHostOf(pane) || '-', ...cells.slice(1)] : cells;
  });
  if (spaces) rows.sort((a, b) => order.indexOf(a[0]!) - order.indexOf(b[0]!));
  const head = spaces ? ['SPACE', 'SEAT', 'HOST', 'STATE', 'REASON', 'SINCE', 'MODEL', 'ADDRESS'] : ['SEAT', 'STATE', 'REASON', 'SINCE', 'MODEL', 'ADDRESS'];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: readonly string[]): string => cells.map((c, i) => i === cells.length - 1 ? c : c.padEnd(widths[i]!)).join('  ').trimEnd();
  return [line(head), ...rows.map(line)];
}

// HAND-RAISE-SEMANTICS ④ (대표 11-30 16:3x «OP 는 인지를 제대로 못 하나요?») — ONE line for OP's board: the seats that stopped, by what
// they wait on, from the same reading the els marks use (graphs/policies/seat-marks.yaml ⊕ the ✋ ledger rung). The ✋ count of the
// ledger and the ✋ of the sidebar no longer count different things: ✋ here = a person must act.
export interface BlockedSeatsSummary {
  readonly total: number;
  /** ✋ — a person (대표 · OP) must act. */
  readonly person: readonly string[];
  /** ⏳ — waits on another party: owner → seats. */
  readonly waiting: ReadonlyMap<string, readonly string[]>;
  readonly oldest: { readonly seat: string; readonly ageMs: number } | null;
}

/** BLOCKED / WAITING_APPROVAL panes grouped by what they wait on. `rungOf(seat)` = the holder of the seat's open ✋ (ledger). */
export function blockedSeatsSummary(panes: readonly BoardPane[], nowMs: number, rungOf: (seat: string) => string | undefined = () => undefined): BlockedSeatsSummary {
  const person: string[] = []; const waiting = new Map<string, string[]>(); let oldest: BlockedSeatsSummary['oldest'] = null; let total = 0;
  for (const pane of panes) {
    const status = parsePaneSeatStatus(pane.status);
    if (!status || (status.state !== 'BLOCKED' && status.state !== 'WAITING_APPROVAL')) continue;
    const seat = typeof pane.seat === 'string' && pane.seat ? pane.seat : typeof pane.title === 'string' ? pane.title : '?';
    const rung = rungOf(seat);
    const block = blockKindOf({ seatState: status.state, ...(status.reason ? { seatReason: status.reason } : {}), seatSource: status.source, ...(status.detail ? { seatDetail: status.detail } : {}), ...(rung ? { handRung: rung } : {}) });
    total += 1;
    if (block.kind === 'wait') { const on = block.on ?? '?'; waiting.set(on, [...(waiting.get(on) ?? []), seat]); } else person.push(seat);
    const ageMs = Math.max(0, nowMs - status.since);
    if (!oldest || ageMs > oldest.ageMs) oldest = { seat, ageMs };
  }
  return { total, person, waiting, oldest };
}

/** «⏸ 막힌 자리 11 — ✋ 사람 2 (HAND-05 HAND-06) · ⏳ 대기 9 (GUARDIAN 4 · DSP 3 · TC 2) · 최장 HAND-29 13m» · none → «⏸ 막힌 자리 0». */
export function blockedSeatsLine(s: BlockedSeatsSummary): string {
  if (s.total === 0) return '⏸ 막힌 자리 0';
  const age = (ms: number): string => { const m = Math.floor(ms / 60_000); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? `${m % 60}m` : ''}`; };
  const waits = [...s.waiting].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([on, seats]) => `${on} ${seats.length}`);
  const nWait = [...s.waiting.values()].reduce((n, seats) => n + seats.length, 0);
  return `⏸ 막힌 자리 ${s.total} — ✋ 사람 ${s.person.length}${s.person.length ? ` (${s.person.slice(0, 5).join(' ')}${s.person.length > 5 ? ' …' : ''})` : ''}`
    + ` · ⏳ 대기 ${nWait}${waits.length ? ` (${waits.join(' · ')})` : ''}${s.oldest ? ` · 최장 ${s.oldest.seat} ${age(s.oldest.ageMs)}` : ''}`;
}
