// kit/tab-health — HAND-TAB-NORMALIZE (대표 11-30 05:2x «손탭 정상화, TA 정상화 둘 다 누가 책임소재를 쥐고 있는지 명확하게
// 어싸인하고 액션이 없지 않도록 바로 조치»).
//
// S: 11-30 새벽 HND 손 15개가 옛 build · 우편 감시 끊김 · 입력 대기열 막힘 · 턴 없음으로 서 있었고, 누가 고칠지 정해진 감독이
//    없었다 — 손이 «노는지»(dsp idle_hands_with_ready_cells)는 보였지만 «탭이 아픈지»는 아무 KPI 도 아니었다.
// C: 한 손탭의 건강은 이미 한 줄로 읽힌다 — fed snapshot SeatRow(els pane 상태 · build.age · stalled · 입력 대기열 · 마지막 턴 ·
//    안 읽은 우편 · 손 풀 칸). 수복 문도 이미 있다: seat-control migrate(같은 pane · 같은 session 으로 현재 설치본) ⊕ 닫힌 pane 은
//    같은 session 을 --resume 으로 다시 연다 ⊕ OP 깨움 문(opSeatWake).
// A: 이 kit 은 순수 판정만 한다 — 손탭 하나가 왜 아픈지(사유 목록) · 일하는 손은 빼고 · 15분 넘게 아픈 탭 수(KPI) · 이번 틱
//    사다리(재기동 ≤ max_per_tick → 재기동 뒤 work next 깨움 1회 → 재기동 2회에도 안 나으면 사건 1건). 숫자는 전부 그래프
//    YAML(graphs/triggers/hand-tab-health.yaml body.policies) · 사건 기억은 kit/case-ledger(domain hand-tab) — 따로 파일 없음.
//
// 세 얼굴: 관측 = SeatRow(손 역할만 · pane 없는 손은 손 풀 몫) / 판단 근거 = tabPolicy(pn) 의 숫자 · 사유는 이름 붙은 규칙 /
//   수복과 인계 = planTabs 의 사다리 — 실행은 호스트 몸(src/loop-agent/v3/tab-health-kind.ts)의 문, 여기는 계획만.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseResetAt } from '../../llm/quota-reset.js';

export type TabReason = 'exited' | 'stalled' | 'seat-unregistered' | 'old-build' | 'mail-unwatched' | 'queue-stuck' | 'no-turn' | 'turn-failed' | 'llm-error';
export const TAB_REASONS: readonly TabReason[] = ['exited', 'stalled', 'seat-unregistered', 'old-build', 'mail-unwatched', 'queue-stuck', 'no-turn', 'turn-failed', 'llm-error'];

// ── HAND-LLM-ERROR-AUTO-RESUME (대표 12-02 14:0x) — what the screen says ────────────────────────────────────────────────────
// The tab classes the OP reads at a glance. healthy = working or idle with a cell · unhealthy = the older reasons (exited ·
// stalled · seat-unregistered · queue · mail · turn) with no screen class that explains them.
// ACP-PARITY-RESUME-RESET: quota-exhausted = the brain's subscription window is used up (ACP «has reached its subscription
// limit» · native «usage limit» · the Next TUI «Rate limit exceeded» card) — the resume waits for the window's reset.
export type TabClass = 'llm-error-stopped' | 'quota-exhausted' | 'waiting-hq' | 'no-work' | 'credits-mode' | 'stale-build' | 'healthy' | 'unhealthy';
export const TAB_CLASSES: readonly TabClass[] = ['llm-error-stopped', 'quota-exhausted', 'waiting-hq', 'no-work', 'credits-mode', 'stale-build', 'healthy', 'unhealthy'];
export type ScreenClass = 'credits-mode' | 'quota-exhausted' | 'llm-error-stopped' | 'stale-build' | 'waiting-hq' | 'no-work';
/** First match wins, in this order (credits before everything: a paid-credits hand is never touched · quota before the
 *  generic llm-error: an exhausted window also prints «Could not process the request»). */
export const SCREEN_CLASS_ORDER: readonly ScreenClass[] = ['credits-mode', 'quota-exhausted', 'llm-error-stopped', 'stale-build', 'waiting-hq', 'no-work'];
/** Classes an older pack may leave out (absent = that class is never read from the screen). */
const OPTIONAL_SCREEN_CLASSES: ReadonlySet<ScreenClass> = new Set(['quota-exhausted']);
export interface ScreenSignatures {
  readonly tailLines: number;
  readonly classes: Readonly<Record<Exclude<ScreenClass, 'quota-exhausted'>, readonly string[]>> & { readonly 'quota-exhausted'?: readonly string[] };
  readonly resumeText: string;
}
export const HAND_TAB_SCREEN_FILE = join(import.meta.dir, '../../../graphs/policies/hand-tab-screen.yaml');
/** The pack graphs/policies/hand-tab-screen.yaml → signatures. A malformed pack throws — no silent default in TypeScript. */
export function screenSignaturesFrom(doc: unknown): ScreenSignatures {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('hand-tab-screen: the pack is not a map');
  const o = doc as Record<string, unknown>;
  const tail = o.tail_lines;
  if (typeof tail !== 'number' || !Number.isInteger(tail) || tail <= 0) throw new Error('hand-tab-screen: tail_lines must be a positive integer');
  if (typeof o.resume_text !== 'string' || !o.resume_text.trim()) throw new Error('hand-tab-screen: resume_text must be a non-empty string');
  const cls = o.classes;
  if (!cls || typeof cls !== 'object' || Array.isArray(cls)) throw new Error('hand-tab-screen: classes must be a map');
  const out = {} as Record<ScreenClass, readonly string[]>;
  for (const k of SCREEN_CLASS_ORDER) {
    const v = (cls as Record<string, unknown>)[k];
    if (v === undefined && OPTIONAL_SCREEN_CLASSES.has(k)) continue;
    if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'string' && x.length > 0)) throw new Error(`hand-tab-screen: classes.${k} must be a non-empty list of strings`);
    out[k] = v as string[];
  }
  return { tailLines: tail, classes: out, resumeText: o.resume_text };
}
export function readScreenSignatures(file: string = HAND_TAB_SCREEN_FILE): ScreenSignatures {
  return screenSignaturesFrom(parseYaml(readFileSync(file, 'utf8')));
}
/** The screen class of one tab's screen (last tailLines non-empty lines · literal match · first class in order wins). */
export function screenClass(screen: string | null | undefined, sig: ScreenSignatures | null | undefined): ScreenClass | null {
  if (!screen || !sig) return null;
  const tail = screen.split('\n').filter(l => l.trim()).slice(-sig.tailLines).join('\n');
  for (const k of SCREEN_CLASS_ORDER) if ((sig.classes[k] ?? []).some(m => tail.includes(m))) return k;
  return null;
}

/** ACP-PARITY-RESUME-RESET: the reset instant (ISO) a quota-exhausted screen names — read only from the tail lines that carry
 *  a quota signature and the line after each (the Next TUI card «· resets <ISO>» · ACP «until <ISO>» · native «try again in
 *  2 hours») · null = the screen names none (the ladder then waits tab_quota_unknown_wait_min). */
export function screenResetAt(screen: string | null | undefined, sig: ScreenSignatures | null | undefined, now: Date): string | null {
  const marks = sig?.classes['quota-exhausted'];
  if (!screen || !marks?.length) return null;
  const tail = screen.split('\n').filter(l => l.trim()).slice(-sig!.tailLines);
  for (let i = tail.length - 1; i >= 0; i--) {
    if (!marks.some(m => tail[i]!.includes(m))) continue;
    const at = parseResetAt(tail.slice(i, i + 2).join(' '), now);
    if (at) return at;
  }
  return null;
}

/** The fed snapshot SeatRow fields this kit reads (src/fed-observe/snapshot.ts SeatRow is structurally one of these). */
export interface TabRow {
  readonly seat: string;
  readonly role: string;
  /** els seat state (WORKING · IDLE · EXITED · BLOCKED …) · NO-PANE = no pane at all (the hand pool's job, not ours). */
  readonly pane: string;
  readonly since: string | null;
  readonly build: { readonly age: string | null };
  readonly stalled: boolean;
  readonly queue: number | null;
  readonly lastTurn: { readonly at: string | null; readonly outcome: string } | null;
  readonly mail: { readonly unacked: number; readonly oldestAgeMin: number | null } | null;
  readonly hand: { readonly state: string; readonly cell: string | null } | null;
  readonly session: string | null;
  /** HAND-TAB-HEAL-STEWARD: whether seat-state/<SEAT> directory exists on disk (absent = not checked). */
  readonly seatStateExists?: boolean;
  /** HAND-TAB-HEAL-STEWARD: whether live pty_manifest TUI row has a non-empty seat identity (absent = not checked). */
  readonly seatRegistered?: boolean;
  /** HAND-TAB-HEAL-STEWARD: explicit mail-watch attachment signal (false = disconnected · absent = infer from oldest unread). */
  readonly mailWatchConnected?: boolean;
  /** HAND-TAB-HEAL-STEWARD: active background child tasks on this hand — migration waits until 0. */
  readonly activeBgTasks?: number;
  /** Earliest start timestamp of an active background task (for bg-defer HITL deadline). */
  readonly bgStartedAt?: string | null;
  /** HAND-LLM-ERROR-AUTO-RESUME: the pane's screen (plain text) · absent = not read this tick (classes from reasons only). */
  readonly screen?: string | null;
}

export interface TabPolicy {
  /** unread mail this old on an idle hand = its mail watch is not attached */
  readonly mailUnreadMin: number;
  /** queued input lines on a hand idle this long = the input queue is stuck */
  readonly queueStuckMin: number;
  /** a hand with a reason to turn (a cell · unread mail) and no turn this long */
  readonly noTurnMin: number;
  /** an unhealthy tab lasting this long counts in the KPI */
  readonly sustainMin: number;
  readonly maxPerTick: number;
  /** restarts per episode before the incident */
  readonly restartsBeforeIncident: number;
  /** a restarted tab gets this long to come back before the next rung */
  readonly restartSettleMin: number;
  /** max minutes to defer migration while a background task runs before HITL incident (optional for older callers) */
  readonly bgDeferDeadlineMin?: number;
  /** HAND-LLM-ERROR-AUTO-RESUME (optional for older callers): llm-error resumes per tick · backoff between resumes of one hand ·
   *  the window and count after which the provider switch is proposed instead · consecutive KPI breach ticks → one incident. */
  readonly llmResumePerTick?: number;
  readonly llmResumeBackoffMin?: number;
  readonly llmFailWindowMin?: number;
  readonly llmFailMax?: number;
  readonly kpiBreachTicksIncident?: number;
  /** an escalated tab still sick gets one more same-session restart after this long (unset = never — the old behaviour) */
  readonly escalatedRetryMin?: number;
  /** ACP-PARITY-RESUME-RESET (optional for older callers — unset = the quota tab is resumed like any llm-error tab):
   *  resume this long after the named reset · no reset named → wait this long after the stop (or the last probe) ·
   *  never wait longer than this before one probe (a far or skewed reset is capped) · a window opening later than this
   *  → propose moving the hand to another subscription brain (once per episode). */
  readonly quotaResetGraceMin?: number;
  readonly quotaUnknownWaitMin?: number;
  readonly quotaProbeMaxMin?: number;
  readonly quotaHandoffMin?: number;
}
export const TAB_POLICY_NAMES = ['tab_mail_unread_min', 'tab_queue_stuck_min', 'tab_no_turn_min', 'tab_sustain_min', 'tab_restarts_per_tick', 'tab_restarts_before_incident', 'tab_restart_settle_min'] as const;
export const TAB_LLM_POLICY_NAMES = ['tab_llm_resume_per_tick', 'tab_llm_resume_backoff_min', 'tab_llm_fail_window_min', 'tab_llm_fail_max', 'tab_kpi_breach_ticks_incident', 'tab_escalated_retry_min'] as const;
export const TAB_QUOTA_POLICY_NAMES = ['tab_quota_reset_grace_min', 'tab_quota_unknown_wait_min', 'tab_quota_probe_max_min', 'tab_quota_handoff_min'] as const;
export function tabPolicy(pn: (name: string) => number): TabPolicy {
  const opt = (name: string): number | undefined => { try { return pn(name); } catch { return undefined; } }; // optional keys for older callers
  const bgDeferDeadlineMin = opt('tab_bg_defer_deadline_min');
  const llm: Record<string, number | undefined> = {
    llmResumePerTick: opt('tab_llm_resume_per_tick'), llmResumeBackoffMin: opt('tab_llm_resume_backoff_min'), llmFailWindowMin: opt('tab_llm_fail_window_min'),
    llmFailMax: opt('tab_llm_fail_max'), kpiBreachTicksIncident: opt('tab_kpi_breach_ticks_incident'), escalatedRetryMin: opt('tab_escalated_retry_min'),
    quotaResetGraceMin: opt('tab_quota_reset_grace_min'), quotaUnknownWaitMin: opt('tab_quota_unknown_wait_min'), quotaProbeMaxMin: opt('tab_quota_probe_max_min'),
    quotaHandoffMin: opt('tab_quota_handoff_min'),
  };
  return {
    mailUnreadMin: pn('tab_mail_unread_min'), queueStuckMin: pn('tab_queue_stuck_min'), noTurnMin: pn('tab_no_turn_min'), sustainMin: pn('tab_sustain_min'),
    maxPerTick: pn('tab_restarts_per_tick'), restartsBeforeIncident: pn('tab_restarts_before_incident'), restartSettleMin: pn('tab_restart_settle_min'),
    ...(bgDeferDeadlineMin !== undefined ? { bgDeferDeadlineMin } : {}),
    ...Object.fromEntries(Object.entries(llm).filter(([, v]) => v !== undefined)),
  };
}

const MIN = 60_000; // not-policy: unit conversion
const ageMin = (iso: string | null | undefined, now: Date): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? (now.getTime() - t) / MIN : null;
};

/** A hand in a live turn (and not flagged stalled) is working — never restarted, never counted. */
export function isWorking(r: TabRow): boolean {
  return !r.stalled && (r.pane === 'WORKING' || r.lastTurn?.outcome === 'running');
}

/** A hand with an active background task (e.g. pregate / long command) defers migration until finished. */
export function hasActiveBg(r: TabRow): boolean {
  return !r.stalled && (r.activeBgTasks ?? 0) > 0;
}

/** True when a background-deferred hand has waited past tab_bg_defer_deadline_min (escalate HITL, never kill). */
export function bgDeferExpired(r: TabRow, p: TabPolicy, now: Date): boolean {
  if (!hasActiveBg(r) || p.bgDeferDeadlineMin === undefined) return false;
  const waited = ageMin(r.bgStartedAt, now);
  return waited !== null && waited >= p.bgDeferDeadlineMin;
}

function rawReasons(r: TabRow, p: TabPolicy, now: Date): TabReason[] {
  const out: TabReason[] = [];
  if (r.seatStateExists === false || r.seatRegistered === false) out.push('seat-unregistered');
  if (r.build.age === 'older') out.push('old-build');
  const unread = (r.mail?.unacked ?? 0) > 0;
  if (r.mailWatchConnected === false || (unread && (r.mail?.oldestAgeMin ?? 0) >= p.mailUnreadMin)) out.push('mail-unwatched');
  const idle = ageMin(r.since, now);
  if ((r.queue ?? 0) > 0 && idle !== null && idle >= p.queueStuckMin) out.push('queue-stuck');
  const turnAge = r.lastTurn?.at ? ageMin(r.lastTurn.at, now) : (idle ?? r.mail?.oldestAgeMin ?? null);
  if ((r.hand?.cell || unread) && turnAge !== null && turnAge >= p.noTurnMin) out.push('no-turn');
  if (r.lastTurn?.outcome === 'failed') out.push('turn-failed');
  return out;
}

const BACKLOG_REASONS: ReadonlySet<TabReason> = new Set(['mail-unwatched', 'no-turn']);

/** Why one hand tab is unhealthy (empty = healthy · not a hand / no pane / working / active bg within deadline = not acted).
 *  With a screen (sig given): credits-mode = never sick (a decision, not a fault — OP card) · llm-error-stopped adds
 *  'llm-error' · «⟳ 재기동 필요» adds 'old-build' · waiting-hq / no-work explain away the backlog-only reasons (mail · turn). */
export function judgeTab(r: TabRow, p: TabPolicy, now: Date, sig?: ScreenSignatures | null): TabReason[] {
  if (r.role !== 'hand' || r.pane === 'NO-PANE') return [];
  const sc = screenClass(r.screen, sig);
  if (sc === 'credits-mode') return [];
  if (r.pane === 'EXITED') return ['exited'];
  if (r.stalled) return ['stalled'];
  if (isWorking(r)) return [];
  const out = rawReasons(r, p, now);
  if (sc === 'llm-error-stopped' || sc === 'quota-exhausted') return ['llm-error', ...out];
  if (hasActiveBg(r) && !bgDeferExpired(r, p, now)) return [];
  if (sc === 'stale-build' && !out.includes('old-build')) out.unshift('old-build');
  if ((sc === 'waiting-hq' || sc === 'no-work') && out.every(x => BACKLOG_REASONS.has(x))) return [];
  return out;
}

/** The one class of a judged tab (see TabClass). */
export function classOf(r: TabRow, reasons: readonly TabReason[], working: boolean, sig?: ScreenSignatures | null): TabClass {
  const sc = screenClass(r.screen, sig);
  if (sc === 'credits-mode') return 'credits-mode';
  if (working) return 'healthy';
  if (reasons.includes('llm-error')) return sc === 'quota-exhausted' ? 'quota-exhausted' : 'llm-error-stopped';
  if (reasons.includes('old-build')) return 'stale-build';
  if (reasons.length) return 'unhealthy';
  if (sc === 'waiting-hq') return 'waiting-hq';
  if (sc === 'no-work') return 'no-work';
  return !r.hand?.cell && !(r.mail?.unacked ?? 0) && !(r.activeBgTasks ?? 0) ? 'no-work' : 'healthy';
}

/** One open episode of one tab (the kit/case-ledger case, folded to what the plan needs). */
export interface TabEpisode {
  readonly seat: string;
  readonly detectedAt: string;
  readonly state: 'detected' | 'acting' | 'resolved' | 'escalated';
  /** restarts attempted this episode */
  readonly restarts: number;
  readonly lastRestartAt: string | null;
  /** the last restart returned ok (the door accepted it) */
  readonly restartOk: boolean;
  /** the one «eln work next» wake after a restart went out */
  readonly woke: boolean;
  /** unread mail count observed when wake-work-next ran (readback verifies decrease) */
  readonly unreadAtWake?: number | null;
  /** exit code of work-next readback check when observed */
  readonly workNextRc?: number | null;
}

export interface TabVerdict {
  readonly seat: string;
  readonly reasons: readonly TabReason[];
  readonly working: boolean;
  readonly session: string | null;
  readonly pane: string;
  /** Active bg task is deferring migration of an otherwise sick tab (e.g. old-build). */
  readonly bgDeferred?: boolean;
  /** Active bg task exceeded tab_bg_defer_deadline_min while sick → escalate HITL without killing bg. */
  readonly bgDeadlineExceeded?: boolean;
  readonly unreadCount?: number;
  readonly seatRegistered?: boolean;
  readonly buildAge?: string | null;
  readonly mailWatchConnected?: boolean;
  /** HAND-LLM-ERROR-AUTO-RESUME: the tab's class (always set by judgeTabs · optional for hand-built verdicts). */
  readonly cls?: TabClass;
  /** the resume ladder gave up (provider switch proposed) — the tab walks the restart ladder now */
  readonly llmExhausted?: boolean;
  /** ACP-PARITY-RESUME-RESET: the reset instant a quota-exhausted screen names (null = none named) · quota tabs only. */
  readonly quotaResetAt?: string | null;
  /** inside its planned wait for the window's reset (set by the body from quotaWait) — a decision, not a fault: not counted in
   *  the KPI (like credits-mode) · a long wait is the handoff proposal's, not the KPI incident's */
  readonly quotaWaiting?: boolean;
}
export type TabStep =
  | { readonly action: 'restart-resume'; readonly seat: string; readonly why: string }
  | { readonly action: 'wake-work-next'; readonly seat: string; readonly why: string }
  | { readonly action: 'incident'; readonly seat: string; readonly why: string }
  | { readonly action: 'recover'; readonly seat: string; readonly why: string };

export function judgeTabs(rows: readonly TabRow[], p: TabPolicy, now: Date, sig?: ScreenSignatures | null): TabVerdict[] {
  return rows.filter(r => r.role === 'hand' && r.pane !== 'NO-PANE')
    .map(r => {
      const working = isWorking(r);
      const reasons = judgeTab(r, p, now, sig);
      const underlying = !working && r.pane !== 'EXITED' && !r.stalled ? rawReasons(r, p, now) : [];
      const bgActive = hasActiveBg(r) && underlying.length > 0;
      const bgExpired = bgActive && bgDeferExpired(r, p, now);
      const seatReg = r.seatStateExists === false || r.seatRegistered === false ? false : r.seatRegistered;
      const cls = classOf(r, reasons, working, sig);
      return {
        seat: r.seat.toUpperCase(), reasons, working, session: r.session, pane: r.pane, cls,
        ...(cls === 'quota-exhausted' ? { quotaResetAt: screenResetAt(r.screen, sig, now) } : {}),
        ...(bgActive && !bgExpired ? { bgDeferred: true } : {}),
        ...(bgExpired ? { bgDeadlineExceeded: true } : {}),
        ...(r.mail ? { unreadCount: r.mail.unacked } : {}),
        ...(seatReg !== undefined ? { seatRegistered: seatReg } : {}),
        ...(r.build.age !== undefined ? { buildAge: r.build.age } : {}),
        ...(r.mailWatchConnected !== undefined ? { mailWatchConnected: r.mailWatchConnected } : {}),
      };
    });
}

/** KPI: unhealthy hand tabs whose episode is older than sustain_min (null = rows unread — never 0). */
export function sustainedUnhealthy(verdicts: readonly TabVerdict[] | null, episodes: readonly TabEpisode[], p: TabPolicy, now: Date): number | null {
  if (!verdicts) return null;
  const sick = new Set(verdicts.filter(v => v.reasons.length && !v.quotaWaiting).map(v => v.seat));
  return episodes.filter(e => sick.has(e.seat) && e.state !== 'resolved' && (ageMin(e.detectedAt, now) ?? 0) >= p.sustainMin).length;
}

const POST_RESTART_WAKE_ONLY: ReadonlySet<TabReason> = new Set(['mail-unwatched', 'no-turn']);
const onlyBacklogReasons = (v: TabVerdict): boolean =>
  v.reasons.length > 0 && v.mailWatchConnected !== false && v.reasons.every(r => POST_RESTART_WAKE_ONLY.has(r));

/**
 * The ladder for this tick. Per unhealthy tab: restart (same session) while restarts < restarts_before_incident and the last
 * restart has had restart_settle_min to work · at the limit and still unhealthy after the settle → ONE incident (escalated) ·
 * a restarted tab that is alive again (registered + desired build, even while unread mail awaits wake) gets ONE «eln work next»
 * wake · a healthy tab (or one working on desired build after wake) → recover · a bg-deferred tab past deadline → HITL incident
 * without killing the running bg task. Restarts are capped at tab_restarts_per_tick (fewest restarts, then oldest episode first).
 */
export function planTabs(verdicts: readonly TabVerdict[], episodes: readonly TabEpisode[], p: TabPolicy, now: Date): TabStep[] {
  const ep = new Map(episodes.filter(e => e.state !== 'resolved').map(e => [e.seat, e] as const));
  const out: TabStep[] = [];
  const restarts: TabStep[] = [];
  const settled = (e: TabEpisode) => !e.lastRestartAt || (ageMin(e.lastRestartAt, now) ?? 0) >= p.restartSettleMin;
  // fewest restarts first (a tab never restarted is not starved by tabs on their second try) · then the oldest episode · then the seat
  const order = (v: TabVerdict) => [ep.get(v.seat)?.restarts ?? 0, ep.get(v.seat)?.detectedAt ?? ''] as const;
  for (const v of [...verdicts].sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1].localeCompare(order(b)[1]) || a.seat.localeCompare(b.seat))) {
    const e = ep.get(v.seat);
    // HAND-LLM-ERROR-AUTO-RESUME: a paid-credits tab is never touched (OP decides) · an llm-error tab walks the resume ladder
    // (planLlm), not the restart ladder — and an old escalated restart episode does not block it.
    if (v.cls === 'credits-mode') continue;
    if (v.reasons.includes('llm-error') && !v.llmExhausted) continue;
    if (v.working) {
      if (e && e.restarts > 0 && e.restartOk && e.woke && v.buildAge !== 'older' && v.seatRegistered !== false) {
        out.push({ action: 'recover', seat: v.seat, why: `재기동 ${e.restarts}회 뒤 작업 시작(정상)` });
      }
      continue;
    }
    if (v.bgDeadlineExceeded) {
      if (e?.state !== 'escalated') out.push({ action: 'incident', seat: v.seat, why: `bg 이주 지연 기한 초과 — 강제 종료 없이 HITL 확인(${v.reasons.join('·')})` });
      continue;
    }
    if (!v.reasons.length) {
      if (!e) continue;
      // came back after a restart: the one work-next wake first, then the case closes on the next tick
      if (e.restarts > 0 && e.restartOk && !e.woke && v.pane !== 'EXITED') out.push({ action: 'wake-work-next', seat: v.seat, why: `재기동 뒤 살아남 — eln work next 깨움 1회` });
      else out.push({ action: 'recover', seat: v.seat, why: e.restarts ? `재기동 ${e.restarts}회 뒤 정상` : '스스로 정상' });
      continue;
    }
    // After a successful restart, if seat registration + desired build are restored and only unread mail / pre-restart no-turn remain,
    // send the one work-next wake to drain unread mail instead of restarting in a loop.
    if (e && e.restarts > 0 && e.restartOk && !e.woke && v.pane !== 'EXITED' && onlyBacklogReasons(v)) {
      out.push({ action: 'wake-work-next', seat: v.seat, why: `재기동 뒤 미읽음 처리 깨움 — eln work next 1회` });
      continue;
    }
    // Readback after wake: if unread mail count is actively decreasing, let the hand finish draining without another restart.
    if (e && e.restarts > 0 && e.restartOk && e.woke && onlyBacklogReasons(v)
      && e.unreadAtWake != null && v.unreadCount != null && v.unreadCount < e.unreadAtWake) {
      continue;
    }
    if (e?.state === 'escalated') {
      // the incident owner holds it (one incident per episode) — but a tab still sick after tab_escalated_retry_min gets ONE
      // more same-session restart (12-02: 30 escalated episodes sat two days with 0 actions while the KPI read 22~25)
      const since = e.lastRestartAt ?? e.detectedAt;
      if (p.escalatedRetryMin !== undefined && p.escalatedRetryMin > 0 && (ageMin(since, now) ?? 0) >= p.escalatedRetryMin) {
        restarts.push({ action: 'restart-resume', seat: v.seat, why: `사건 뒤 ${p.escalatedRetryMin}분 — 재시도 재기동(${v.reasons.join('·')})` });
      }
      continue;
    }
    if (e && e.restarts >= p.restartsBeforeIncident) {
      if (settled(e)) out.push({ action: 'incident', seat: v.seat, why: `재기동 ${e.restarts}회에도 ${v.reasons.join('·')}` });
      continue;
    }
    if (e && !settled(e)) continue;
    restarts.push({ action: 'restart-resume', seat: v.seat, why: v.reasons.join('·') });
  }
  return [...out, ...restarts.slice(0, Math.max(0, p.maxPerTick))];
}

export const reasonKo: Readonly<Record<TabReason, string>> = {
  exited: '탭 종료', stalled: '멈춤 표시', 'seat-unregistered': 'seat 미등록', 'old-build': '옛 build', 'mail-unwatched': '우편 감시 끊김', 'queue-stuck': '입력 대기열 막힘', 'no-turn': '턴 없음', 'turn-failed': '턴 실패',
  'llm-error': 'LLM 오류로 멈춤',
};
export const classKo: Readonly<Record<TabClass, string>> = {
  'llm-error-stopped': 'LLM 오류 멈춤', 'quota-exhausted': '구독 창 소진', 'waiting-hq': '본부 대기', 'no-work': '일감 0', 'credits-mode': '유료 크레딧', 'stale-build': '옛 build', healthy: '정상', unhealthy: '그 밖 아픔',
};

// ── HAND-LLM-ERROR-AUTO-RESUME — the resume ladder ───────────────────────────────────────────────────────────────────────
/** One llm-error episode of one tab (kit/case-ledger case `llm:<SEAT>` folded). */
export interface LlmEpisode {
  readonly seat: string;
  /** resume inputs sent this episode (ISO) */
  readonly resumes: readonly string[];
  /** the provider switch was proposed (one incident per episode) */
  readonly proposed: boolean;
  /** ACP-PARITY-RESUME-RESET: when the quota-exhausted screen was first seen this episode (absent = never quota) */
  readonly quotaSeenAt?: string | null;
  /** the last reset instant a screen named this episode (a probe's new screen may name none) */
  readonly quotaResetAt?: string | null;
  /** the move to another subscription brain was proposed (one per episode) */
  readonly handoffProposed?: boolean;
}
export type LlmStep =
  | { readonly action: 'resume-llm'; readonly seat: string; readonly why: string }
  | { readonly action: 'propose-provider-switch'; readonly seat: string; readonly why: string }
  | { readonly action: 'propose-brain-handoff'; readonly seat: string; readonly why: string };

/** ACP-PARITY-RESUME-RESET — when a quota-exhausted tab may get its next resume, and why that instant:
 *  reset = the named reset (+ grace) · reset-past = the named reset already passed (resume now) · reset-capped = the named reset
 *  lies beyond tab_quota_probe_max_min (far window or clock skew — one probe at the cap) · unknown = none named (or the named one
 *  predates the last probe — stale) → tab_quota_unknown_wait_min after the stop or the last probe. handoff = the hand stays
 *  blocked longer than tab_quota_handoff_min in total (from the first quota screen to dueAt). */
export interface QuotaWait { readonly dueAt: string; readonly source: 'reset' | 'reset-past' | 'reset-capped' | 'unknown'; readonly resetAt: string | null; readonly handoff: boolean }
export function quotaWait(v: TabVerdict, e: LlmEpisode | undefined, p: TabPolicy, now: Date): QuotaWait | null {
  if (v.cls !== 'quota-exhausted' || p.quotaUnknownWaitMin === undefined) return null;
  const t = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);
  const seen = Number.isFinite(t(e?.quotaSeenAt)) ? t(e!.quotaSeenAt) : now.getTime();
  const last = e?.resumes.length ? t(e.resumes[e.resumes.length - 1]) : NaN;
  const anchor = Number.isFinite(last) ? Math.max(seen, last) : seen;
  const named = v.quotaResetAt ?? e?.quotaResetAt ?? null;
  const reset = t(named);
  const fresh = Number.isFinite(reset) && !(Number.isFinite(last) && reset <= last);
  let due: number; let source: QuotaWait['source'];
  if (fresh) {
    const cap = anchor + (p.quotaProbeMaxMin ?? Number.POSITIVE_INFINITY) * MIN;
    const want = reset + (p.quotaResetGraceMin ?? 0) * MIN;
    if (want > cap) { due = cap; source = 'reset-capped'; } else { due = want; source = reset <= now.getTime() ? 'reset-past' : 'reset'; }
  } else { due = anchor + p.quotaUnknownWaitMin * MIN; source = 'unknown'; }
  const handoff = p.quotaHandoffMin !== undefined && (due - seen) / MIN > p.quotaHandoffMin;
  return { dueAt: new Date(due).toISOString(), source, resetAt: fresh ? new Date(reset).toISOString() : null, handoff };
}

/**
 * Per llm-error-stopped tab: a resume line now when it never got one (the stop is already on screen) or the last one is
 * older than llm_resume_backoff_min · llm_fail_max resumes inside llm_fail_window_min that did not hold → stop resuming and
 * propose a provider switch ONCE (no more resumes this episode — the case closes when the screen clears). Resumes capped at llm_resume_per_tick (fewest resumes first, then seat). Credits-mode
 * tabs never reach here (judgeTab gives them no reasons).
 */
export function planLlm(verdicts: readonly TabVerdict[], episodes: readonly LlmEpisode[], p: TabPolicy, now: Date): LlmStep[] {
  const cap = p.llmResumePerTick ?? 0;
  const backoff = p.llmResumeBackoffMin ?? 0;
  const windowMin = p.llmFailWindowMin ?? 0;
  const failMax = p.llmFailMax ?? Number.POSITIVE_INFINITY;
  const ep = new Map(episodes.map(e => [e.seat, e] as const));
  const out: LlmStep[] = []; const resumes: Array<{ step: LlmStep; n: number }> = [];
  for (const v of verdicts) {
    if (v.cls === 'credits-mode' || v.working || !v.reasons.includes('llm-error')) continue;
    const e = ep.get(v.seat);
    // ACP-PARITY-RESUME-RESET: an exhausted window is not resumed before it opens again (no hammering) · a long wait proposes
    // the move to another subscription brain once (never a paid metered API — the proposal names subscription brains only)
    const q = quotaWait(v, e, p, now);
    if (q && now.getTime() < Date.parse(q.dueAt)) {
      if (q.handoff && !e?.handoffProposed) out.push({ action: 'propose-brain-handoff', seat: v.seat, why: `구독 창 소진 — ${q.resetAt ? `${q.resetAt} 재개` : '재개 시각 모름'} · 다음 이어가기 ${q.dueAt} · ${p.quotaHandoffMin}분 넘게 막힘 → 다른 구독 두뇌로 이관 제안` });
      continue;
    }
    const all = e?.resumes ?? [];
    const recent = all.filter(at => (ageMin(at, now) ?? Number.POSITIVE_INFINITY) <= windowMin);
    if (recent.length >= failMax) {
      if (!e?.proposed) out.push({ action: 'propose-provider-switch', seat: v.seat, why: `${windowMin}분 안 이어가기 ${recent.length}회에도 LLM 오류 — 공급자 전환 제안` });
      continue;
    }
    if (e?.proposed) continue; // the switch is proposed — the decision owner holds it now (no resume loop on a broken provider)
    const last = all.length ? all[all.length - 1]! : null;
    if (last && (ageMin(last, now) ?? 0) < backoff) continue;
    resumes.push({ step: { action: 'resume-llm', seat: v.seat, why: q ? `구독 창 ${q.source === 'unknown' ? '재개 시각 모름 — 대기 뒤 확인' : q.source === 'reset-capped' ? `재개 ${q.resetAt} 이 너무 멀어 상한에서 확인` : `재개 ${q.resetAt} 지남`} — 이어가기 ${all.length + 1}회째` : `LLM 오류로 멈춤 — 이어가기 ${all.length + 1}회째` }, n: all.length });
  }
  resumes.sort((a, b) => a.n - b.n || a.step.seat.localeCompare(b.step.seat));
  return [...out, ...resumes.slice(0, Math.max(0, cap)).map(x => x.step)];
}

/** KPI breach streak → one incident: true once the breach has lasted kpi_breach_ticks_incident ticks (unset = never). */
export function kpiIncidentDue(breachTicks: number, p: TabPolicy): boolean {
  return p.kpiBreachTicksIncident !== undefined && p.kpiBreachTicksIncident > 0 && breachTicks >= p.kpiBreachTicksIncident;
}
