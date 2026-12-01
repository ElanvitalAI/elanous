// KIT decision-fence · DECISION-FENCE-AT-CUT (0.4.5 P1):
// Memory-barrier semantics for federation decisions at release cut:
//   1. Monotonic decision epoch (`epoch: 0 -> 1 -> 2 -> ...`), incremented atomically on every decided card or board switch.
//   2. Per-seat confirmation (`acks[seat].epoch`) recording the latest decision epoch each seat has received & acknowledged.
//   3. Cut-node fence check (`checkDecisionFenceAtCut`): verifies every required seat has confirmed `targetEpoch`; any
//      missing seat produces a single structured cut warning card and holds the fence until confirmed.
//   4. Stale-directive execution guard (`guardDirectiveExecution`): after an epoch switch, any directive tagged with an
//      older epoch (< currentEpoch) is refused with 0 executed actions.
//
// Persistence: atomic lock + tmp-file rename at `<stateRoot>/decisions/fence.json` (UTF-8 JSON + real LF).
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface SeatFenceAck {
  readonly epoch: number;
  readonly at: string;
  readonly via?: string;
}

export interface DecisionEpochRecord {
  readonly epoch: number;
  readonly decisionId: string;
  readonly at: string;
  readonly title?: string;
}

export interface DecisionFenceState {
  readonly schema: 1;
  readonly epoch: number;
  readonly lastDecisionId?: string;
  readonly lastTitle?: string;
  readonly updatedAt: string;
  readonly acks: Readonly<Record<string, SeatFenceAck>>;
  readonly history: readonly DecisionEpochRecord[];
}

export interface CutFenceWarningCard {
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly missingSeats: readonly string[];
}

export interface CutFenceVerdict {
  readonly ok: boolean;
  readonly targetEpoch: number;
  readonly currentEpoch: number;
  readonly confirmed: readonly { readonly seat: string; readonly epoch: number }[];
  readonly unconfirmed: readonly { readonly seat: string; readonly confirmedEpoch: number; readonly missingDelta: number }[];
  readonly warningCard: CutFenceWarningCard | null;
}

export interface DirectiveFenceCheck {
  readonly allowed: boolean;
  readonly reason: 'current-epoch' | 'stale-directive' | 'future-epoch';
  readonly seat: string;
  readonly directiveEpoch: number;
  readonly currentEpoch: number;
  readonly seatConfirmedEpoch: number;
}

const canonSeat = (seat: string): string => seat.trim().toUpperCase();

export function decisionFencePath(stateRoot: string): string {
  return join(stateRoot, 'decisions', 'fence.json');
}

function emptyFenceState(at: string): DecisionFenceState {
  return { schema: 1, epoch: 0, updatedAt: at, acks: {}, history: [] };
}

function readFenceUnlocked(stateRoot: string, nowIso: string): DecisionFenceState {
  const path = decisionFencePath(stateRoot);
  if (!existsSync(path)) return emptyFenceState(nowIso);
  const raw = readFileSync(path, 'utf8');
  const parsed = JSON.parse(raw) as Partial<DecisionFenceState>;
  const epoch = typeof parsed.epoch === 'number' && Number.isSafeInteger(parsed.epoch) && parsed.epoch >= 0 ? parsed.epoch : 0;
  const acks: Record<string, SeatFenceAck> = {};
  if (parsed.acks && typeof parsed.acks === 'object') {
    for (const [k, v] of Object.entries(parsed.acks)) {
      if (v && typeof v === 'object' && typeof v.epoch === 'number' && Number.isSafeInteger(v.epoch) && v.epoch >= 0) {
        acks[canonSeat(k)] = {
          epoch: v.epoch,
          at: typeof v.at === 'string' ? v.at : nowIso,
          ...(typeof v.via === 'string' ? { via: v.via } : {}),
        };
      }
    }
  }
  const history = Array.isArray(parsed.history)
    ? parsed.history.filter((h): h is DecisionEpochRecord =>
        Boolean(h && typeof h.epoch === 'number' && typeof h.decisionId === 'string' && typeof h.at === 'string'))
    : [];
  return {
    schema: 1,
    epoch,
    ...(typeof parsed.lastDecisionId === 'string' ? { lastDecisionId: parsed.lastDecisionId } : {}),
    ...(typeof parsed.lastTitle === 'string' ? { lastTitle: parsed.lastTitle } : {}),
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : nowIso,
    acks,
    history,
  };
}

function writeFenceAtomic(stateRoot: string, state: DecisionFenceState): void {
  const path = decisionFencePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

/** Exclusive short-lived file lock so concurrent confirm + cut checks linearize cleanly without torn writes. */
function withFenceLock<T>(stateRoot: string, work: () => T): T {
  const dir = dirname(decisionFencePath(stateRoot));
  mkdirSync(dir, { recursive: true });
  const lockPath = join(dir, 'fence.lock');
  const staleMs = 10_000;
  const waitLimitMs = 5_000;
  const start = Date.now();
  let fd: number | null = null;
  while (fd === null) {
    try {
      fd = openSync(lockPath, 'wx');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          try { unlinkSync(lockPath); } catch { /* raced */ }
          continue;
        }
      } catch { continue; }
      if (Date.now() - start > waitLimitMs) throw new Error(`decision-fence lock timeout: ${lockPath}`);
      Bun.sleepSync(5);
    }
  }
  try {
    return work();
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(lockPath); } catch { /* ignore */ }
  }
}

/** Read current decision fence state (monotonic epoch + per-seat confirmations). */
export function readDecisionFence(stateRoot: string, now: () => Date = () => new Date()): DecisionFenceState {
  return withFenceLock(stateRoot, () => readFenceUnlocked(stateRoot, now().toISOString()));
}

/**
 * Monotonically advance the decision epoch by +1 (e.g., when a decision commits or a board/release switches).
 * History is bounded to the latest 200 transitions so fence.json remains small and fast.
 */
export function advanceDecisionEpoch(
  stateRoot: string,
  input: { readonly decisionId: string; readonly title?: string; readonly at?: string },
): { readonly epoch: number; readonly previousEpoch: number; readonly state: DecisionFenceState } {
  const decisionId = input.decisionId.trim();
  if (!decisionId) throw new Error('decision-fence: decisionId is required');
  const at = input.at ?? new Date().toISOString();
  return withFenceLock(stateRoot, () => {
    const prev = readFenceUnlocked(stateRoot, at);
    const nextEpoch = prev.epoch + 1;
    const record: DecisionEpochRecord = {
      epoch: nextEpoch,
      decisionId,
      at,
      ...(input.title ? { title: input.title } : {}),
    };
    const history = [...prev.history, record].slice(-200);
    const next: DecisionFenceState = {
      schema: 1,
      epoch: nextEpoch,
      lastDecisionId: decisionId,
      ...(input.title ? { lastTitle: input.title } : {}),
      updatedAt: at,
      acks: prev.acks,
      history,
    };
    writeFenceAtomic(stateRoot, next);
    return { epoch: nextEpoch, previousEpoch: prev.epoch, state: next };
  });
}

/**
 * Record that `seat` has received and acknowledged decision epoch `epoch`.
 * Confirmations are monotonic per seat (never regress) and cannot exceed the current committed epoch.
 */
export function confirmDecisionEpoch(
  stateRoot: string,
  seat: string,
  epoch: number,
  opts: { readonly at?: string; readonly via?: string } = {},
): { readonly seat: string; readonly confirmedEpoch: number; readonly currentEpoch: number; readonly upToDate: boolean } {
  const id = canonSeat(seat);
  if (!id) throw new Error('decision-fence: seat is required');
  if (!Number.isSafeInteger(epoch) || epoch < 0) throw new Error(`decision-fence: invalid epoch ${epoch}`);
  const at = opts.at ?? new Date().toISOString();
  return withFenceLock(stateRoot, () => {
    const prev = readFenceUnlocked(stateRoot, at);
    if (epoch > prev.epoch) {
      throw new Error(`decision-fence: cannot confirm future epoch ${epoch} (current=${prev.epoch})`);
    }
    const prior = prev.acks[id]?.epoch ?? 0;
    const confirmedEpoch = Math.max(prior, epoch);
    const acks: Record<string, SeatFenceAck> = {
      ...prev.acks,
      [id]: { epoch: confirmedEpoch, at, ...(opts.via ? { via: opts.via } : {}) },
    };
    const next: DecisionFenceState = { ...prev, updatedAt: at, acks };
    writeFenceAtomic(stateRoot, next);
    return {
      seat: id,
      confirmedEpoch,
      currentEpoch: prev.epoch,
      upToDate: confirmedEpoch >= prev.epoch,
    };
  });
}

/**
 * Memory-barrier fence check at release cut: verifies every required seat has confirmed `targetEpoch` (defaults to the
 * current committed epoch). Returns `ok: false` + a single structured `warningCard` listing missing seats when any seat
 * lags behind `targetEpoch`.
 */
export function checkDecisionFenceAtCut(
  stateRoot: string,
  requiredSeats: readonly string[],
  opts: { readonly version?: string; readonly minEpoch?: number; readonly now?: () => Date } = {},
): CutFenceVerdict {
  const at = (opts.now ?? (() => new Date()))().toISOString();
  return withFenceLock(stateRoot, () => {
    const state = readFenceUnlocked(stateRoot, at);
    const targetEpoch = opts.minEpoch ?? state.epoch;
    const seats = [...new Set(requiredSeats.map(canonSeat).filter(Boolean))];
    const confirmed: { seat: string; epoch: number }[] = [];
    const unconfirmed: { seat: string; confirmedEpoch: number; missingDelta: number }[] = [];

    for (const seat of seats) {
      const ackEpoch = state.acks[seat]?.epoch ?? 0;
      if (ackEpoch >= targetEpoch) {
        confirmed.push({ seat, epoch: ackEpoch });
      } else {
        unconfirmed.push({ seat, confirmedEpoch: ackEpoch, missingDelta: targetEpoch - ackEpoch });
      }
    }

    if (unconfirmed.length === 0) {
      return { ok: true, targetEpoch, currentEpoch: state.epoch, confirmed, unconfirmed, warningCard: null };
    }

    const missingList = unconfirmed.map((u) => `${u.seat}(확인 판 ${u.confirmedEpoch}/${targetEpoch})`).join(', ');
    const verLabel = opts.version ? ` · ${opts.version}` : '';
    const warningCard: CutFenceWarningCard = {
      key: `cut-decision-fence:epoch-${targetEpoch}`,
      title: `[컷 결정 펜스 경고${verLabel}] 결정 판 ${targetEpoch} 미확인 자리 ${unconfirmed.length}/${seats.length}`,
      body: `[컷 결정 펜스 경고${verLabel}] 결정 판 ${targetEpoch} 미확인 자리: ${missingList} · 확인된 자리 ${confirmed.length}/${seats.length} · 전원 확인 뒤 컷이 통과합니다.`,
      missingSeats: unconfirmed.map((u) => u.seat),
    };
    return { ok: false, targetEpoch, currentEpoch: state.epoch, confirmed, unconfirmed, warningCard };
  });
}

/**
 * Pure/locked stale-directive guard: checks whether a directive tagged with `directiveEpoch` is still current.
 * Any directive with `directiveEpoch < currentEpoch` is rejected (`stale-directive`) so seats never act on stale
 * directives after a board/epoch switch.
 */
export function guardDirectiveExecution(
  stateRoot: string,
  input: { readonly seat: string; readonly directiveEpoch: number; readonly now?: () => Date },
): DirectiveFenceCheck {
  const seat = canonSeat(input.seat);
  const at = (input.now ?? (() => new Date()))().toISOString();
  return withFenceLock(stateRoot, () => {
    const state = readFenceUnlocked(stateRoot, at);
    const seatConfirmedEpoch = state.acks[seat]?.epoch ?? 0;
    if (input.directiveEpoch < state.epoch) {
      return {
        allowed: false,
        reason: 'stale-directive',
        seat,
        directiveEpoch: input.directiveEpoch,
        currentEpoch: state.epoch,
        seatConfirmedEpoch,
      };
    }
    if (input.directiveEpoch > state.epoch) {
      return {
        allowed: false,
        reason: 'future-epoch',
        seat,
        directiveEpoch: input.directiveEpoch,
        currentEpoch: state.epoch,
        seatConfirmedEpoch,
      };
    }
    return {
      allowed: true,
      reason: 'current-epoch',
      seat,
      directiveEpoch: input.directiveEpoch,
      currentEpoch: state.epoch,
      seatConfirmedEpoch,
    };
  });
}

/** Execute `action` ONLY when `directiveEpoch` matches the current decision epoch; stale directives never execute. */
export function executeWithDecisionFence<T>(
  stateRoot: string,
  input: { readonly seat: string; readonly directiveEpoch: number; readonly now?: () => Date },
  action: () => T,
): { readonly check: DirectiveFenceCheck; readonly acted: boolean; readonly result?: T } {
  const check = guardDirectiveExecution(stateRoot, input);
  if (!check.allowed) return { check, acted: false };
  return { check, acted: true, result: action() };
}
