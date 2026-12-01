// THROUGHPUT-FAST-MODE (대표 12-01 «자동 계산으로 늘어나는 것 외에 사용자가 FAST 확장을 원하면 더 공격적으로 가야 합니다») — a
// declared, time-boxed window in which the stage slot allocator (kit/stage-slots) goes as far as the guards allow.
//
// S: the land cap follows the pressure (waiting · loss · lane room) — a careful rule that waits a signal period before each step
//    and shrinks on a loss rate over 30 %. 12-01 18:17: 169 ready, 16 lands/h, cap 4.
// C: when the operator wants more now (a release day · a backlog drain) there was no lever but a hand edit of a number.
// Q: one declared window that is more aggressive, ends by itself and leaves a line in a ledger?
// A: `eln pulse fast --for <dur>` writes the window ({stateRoot}/loop-agents/guardian/throughput-fast.json) and one ledger row
//    (throughput-fast.jsonl: who · when · until · how much). While open: lane room per host under the FAST headroom (the
//    guardian's overload line, not scale_headroom) · a queue over the cap jumps to the queue at once · the down rule holds unless
//    the loss rate surges over loss_rate_abort · review slots per reviewer raised. Ends at `until` (auto · one `expired` row) or
//    `--stop`. Numbers = graphs/policies/throughput-targets.yaml `fast` only. Guards kept: paid VMs stay unapproved (resource
//    facts) · an overloaded host still gives 0 · the GitHub budget still blocks an up step.
// 세 얼굴: 관측 = the snapshot's `fast` and line («FAST ~HH:MMZ(by)») · `eln pulse fast` status · 판단 근거 = the window file ⊕ the YAML ·
//          수복과 인계 = the window closes itself; a loss surge still shrinks; the ledger row names who opened it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const MIN = 60_000; // not-policy: one minute in ms (unit conversion)

export interface FastPolicy {
  /** The guardian policy key whose value is the lane headroom (load ÷ ncpu) in the window (graphs/loop-agents/guardian/agent.yaml). */
  readonly laneHeadroomPolicy: string;
  /** Concurrent reviews per unblocked reviewer half in the window. */
  readonly reviewPerReviewerSlots: number;
  /** A loss rate over this still shrinks in the window (a real surge). */
  readonly lossRateAbort: number;
  readonly defaultWindowMin: number;
  readonly maxWindowMin: number;
}
/** The window file. */
export interface FastState { readonly at: string; readonly until: string; readonly by: string; readonly why: string; readonly windowMin: number }
/** The window the allocator applies (kit/stage-slots stageSlotsTick · planStageCap). */
export interface FastWindow { readonly until: number; readonly by: string; readonly headroom: number; readonly reviewPerReviewerSlots: number; readonly lossRateAbort: number }

/** Parse throughput-targets.yaml `fast` · a missing / invalid value throws (no invented number). */
export function parseFastPolicy(doc: unknown): FastPolicy {
  const f = ((doc && typeof doc === 'object' ? (doc as Record<string, unknown>).fast : null) ?? null) as Record<string, unknown> | null;
  if (!f || typeof f !== 'object') throw new Error('throughput-targets policy: fast missing');
  const n = (k: string, min: number, max = Infinity): number => {
    const v = f[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`throughput-targets policy: invalid fast.${k}`);
    return v;
  };
  const key = f.lane_headroom_policy;
  if (typeof key !== 'string' || !/^[a-z_]+$/u.test(key)) throw new Error('throughput-targets policy: invalid fast.lane_headroom_policy');
  const p = { laneHeadroomPolicy: key, reviewPerReviewerSlots: n('review_per_reviewer_slots', 1), lossRateAbort: n('loss_rate_abort', 0, 1),
    defaultWindowMin: n('default_window_min', 1), maxWindowMin: n('max_window_min', 1) };
  if (p.defaultWindowMin > p.maxWindowMin) throw new Error('throughput-targets policy: fast.default_window_min above max_window_min');
  return p;
}

/** `90m` · `2h` · `1h30m` → minutes · null = unreadable. */
export function parseWindowMin(raw: string): number | null {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?$/u.exec(raw.trim());
  if (!m || (!m[1] && !m[2])) return null;
  const min = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  return min > 0 ? min : null;
}

/** A new window: the asked length (or the default) clamped to max_window_min · `clamped` says when it was cut. */
export function openFast(input: { policy: FastPolicy; now: Date; forMin: number | null; by: string; why: string }): FastState & { clamped: boolean } {
  const want = input.forMin ?? input.policy.defaultWindowMin;
  const windowMin = Math.min(want, input.policy.maxWindowMin);
  return { at: input.now.toISOString(), until: new Date(input.now.getTime() + windowMin * MIN).toISOString(), by: input.by, why: input.why, windowMin, clamped: windowMin < want };
}

/** The window file when it is well-formed and still open at `now` · else null. */
export function activeFast(state: unknown, now: number): FastState | null {
  const s = state as Partial<FastState> | null;
  if (!s || typeof s !== 'object' || typeof s.until !== 'string' || typeof s.at !== 'string' || typeof s.by !== 'string') return null;
  const until = Date.parse(s.until);
  return Number.isFinite(until) && now < until ? { at: s.at, until: s.until, by: s.by, why: typeof s.why === 'string' ? s.why : '', windowMin: typeof s.windowMin === 'number' ? s.windowMin : 0 } : null;
}

/** The allocator's window from an open state, the policy and the guardian's headroom value · null = no open window. */
export function fastWindowOf(state: unknown, policy: FastPolicy, headroom: number, now: number): FastWindow | null {
  const s = activeFast(state, now);
  return s ? { until: Date.parse(s.until), by: s.by, headroom, reviewPerReviewerSlots: policy.reviewPerReviewerSlots, lossRateAbort: policy.lossRateAbort } : null;
}

// ── live (the window file ⊕ the ledger · never throws on read) ──────────────────────────────────────────────────────────

export const fastStatePath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'throughput-fast.json');
export const fastLedgerPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'throughput-fast.jsonl');

export function readFastState(stateRoot: string): unknown {
  try { return JSON.parse(readFileSync(fastStatePath(stateRoot), 'utf8')); } catch { return null; }
}
const ledger = (stateRoot: string, row: Record<string, unknown>): void => {
  const p = fastLedgerPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(row)}\n`);
};

/** Open (or replace) the window · one ledger row (action start · who · when · until · how much). */
export function startFast(stateRoot: string, s: FastState & { clamped?: boolean }, policy: FastPolicy): void {
  const p = fastStatePath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  const { clamped, ...state } = s;
  writeFileSync(`${p}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${p}.tmp`, p);
  ledger(stateRoot, { at: s.at, action: 'start', by: s.by, until: s.until, windowMin: s.windowMin, ...(clamped ? { clamped: true } : {}), why: s.why,
    how: { laneHeadroomPolicy: policy.laneHeadroomPolicy, reviewPerReviewerSlots: policy.reviewPerReviewerSlots, lossRateAbort: policy.lossRateAbort } });
}

/** Close the window by hand (`--stop`) or at its end (`expired`) · one ledger row · false = no window file. */
export function closeFast(stateRoot: string, action: 'stop' | 'expired', by: string, now: Date): boolean {
  const p = fastStatePath(stateRoot);
  if (!existsSync(p)) return false;
  const prev = readFastState(stateRoot) as Partial<FastState> | null;
  rmSync(p, { force: true });
  ledger(stateRoot, { at: now.toISOString(), action, by, opened: prev?.at ?? null, openedBy: prev?.by ?? null, until: prev?.until ?? null });
  return true;
}

/** The allocator tick: a window past its end is closed (one `expired` row) · returns the action line or null. */
export function expireFast(stateRoot: string, now: Date): string | null {
  if (!existsSync(fastStatePath(stateRoot))) return null;
  if (activeFast(readFastState(stateRoot), now.getTime())) return null; // a torn / unreadable window file closes too
  return closeFast(stateRoot, 'expired', 'GUARDIAN', now) ? 'FAST 창 끝 — 보통 규칙으로 복귀' : null;
}
