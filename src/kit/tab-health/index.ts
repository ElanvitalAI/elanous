// kit/tab-health — HAND-TAB-NORMALIZE (대표 11-30 05:2x «손탭 정상화, TA 정상화 둘 다 누가 책임소재를 쥐고 있는지 명확하게
// 어싸인하고 액션이 없지 않도록 바로 조치»).
//
// S: 11-30 새벽 HND 손 15개가 옛 build · 우편 감시 끊김 · 입력 대기열 막힘 · 턴 없음으로 서 있었고, 누가 고칠지 정해진 감독이
//    없었다 — 손이 «노는지»(hand-steward idle_hands_with_ready_cells)는 보였지만 «탭이 아픈지»는 아무 KPI 도 아니었다.
// C: 한 손탭의 건강은 이미 한 줄로 읽힌다 — fed snapshot SeatRow(els pane 상태 · build.age · stalled · 입력 대기열 · 마지막 턴 ·
//    안 읽은 우편 · 손 풀 칸). 수복 문도 이미 있다: seat-control migrate(같은 pane · 같은 session 으로 현재 설치본) ⊕ 닫힌 pane 은
//    같은 session 을 --resume 으로 다시 연다 ⊕ OP 깨움 문(opSeatWake).
// A: 이 kit 은 순수 판정만 한다 — 손탭 하나가 왜 아픈지(사유 목록) · 일하는 손은 빼고 · 15분 넘게 아픈 탭 수(KPI) · 이번 틱
//    사다리(재기동 ≤ max_per_tick → 재기동 뒤 work next 깨움 1회 → 재기동 2회에도 안 나으면 사건 1건). 숫자는 전부 그래프
//    YAML(graphs/triggers/hand-tab-health.yaml body.policies) · 사건 기억은 kit/case-ledger(domain hand-tab) — 따로 파일 없음.
//
// 세 얼굴: 관측 = SeatRow(손 역할만 · pane 없는 손은 손 풀 몫) / 판단 근거 = tabPolicy(pn) 의 숫자 · 사유는 이름 붙은 규칙 /
//   수복과 인계 = planTabs 의 사다리 — 실행은 호스트 몸(src/loop-agent/v3/tab-health-kind.ts)의 문, 여기는 계획만.

export type TabReason = 'exited' | 'stalled' | 'seat-unregistered' | 'old-build' | 'mail-unwatched' | 'queue-stuck' | 'no-turn' | 'turn-failed';
export const TAB_REASONS: readonly TabReason[] = ['exited', 'stalled', 'seat-unregistered', 'old-build', 'mail-unwatched', 'queue-stuck', 'no-turn', 'turn-failed'];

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
}
export const TAB_POLICY_NAMES = ['tab_mail_unread_min', 'tab_queue_stuck_min', 'tab_no_turn_min', 'tab_sustain_min', 'tab_restarts_per_tick', 'tab_restarts_before_incident', 'tab_restart_settle_min'] as const;
export function tabPolicy(pn: (name: string) => number): TabPolicy {
  let bgDeferDeadlineMin: number | undefined;
  try { bgDeferDeadlineMin = pn('tab_bg_defer_deadline_min'); } catch { /* optional policy key for older callers */ }
  return {
    mailUnreadMin: pn('tab_mail_unread_min'), queueStuckMin: pn('tab_queue_stuck_min'), noTurnMin: pn('tab_no_turn_min'), sustainMin: pn('tab_sustain_min'),
    maxPerTick: pn('tab_restarts_per_tick'), restartsBeforeIncident: pn('tab_restarts_before_incident'), restartSettleMin: pn('tab_restart_settle_min'),
    ...(bgDeferDeadlineMin !== undefined ? { bgDeferDeadlineMin } : {}),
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

/** Why one hand tab is unhealthy (empty = healthy · not a hand / no pane / working / active bg within deadline = not acted). */
export function judgeTab(r: TabRow, p: TabPolicy, now: Date): TabReason[] {
  if (r.role !== 'hand' || r.pane === 'NO-PANE') return [];
  if (r.pane === 'EXITED') return ['exited'];
  if (r.stalled) return ['stalled'];
  if (isWorking(r)) return [];
  const out = rawReasons(r, p, now);
  if (hasActiveBg(r) && !bgDeferExpired(r, p, now)) return [];
  return out;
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
}
export type TabStep =
  | { readonly action: 'restart-resume'; readonly seat: string; readonly why: string }
  | { readonly action: 'wake-work-next'; readonly seat: string; readonly why: string }
  | { readonly action: 'incident'; readonly seat: string; readonly why: string }
  | { readonly action: 'recover'; readonly seat: string; readonly why: string };

export function judgeTabs(rows: readonly TabRow[], p: TabPolicy, now: Date): TabVerdict[] {
  return rows.filter(r => r.role === 'hand' && r.pane !== 'NO-PANE')
    .map(r => {
      const working = isWorking(r);
      const reasons = judgeTab(r, p, now);
      const underlying = !working && r.pane !== 'EXITED' && !r.stalled ? rawReasons(r, p, now) : [];
      const bgActive = hasActiveBg(r) && underlying.length > 0;
      const bgExpired = bgActive && bgDeferExpired(r, p, now);
      const seatReg = r.seatStateExists === false || r.seatRegistered === false ? false : r.seatRegistered;
      return {
        seat: r.seat.toUpperCase(), reasons, working, session: r.session, pane: r.pane,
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
  const sick = new Set(verdicts.filter(v => v.reasons.length).map(v => v.seat));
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
    if (e?.state === 'escalated') continue; // the incident owner holds it now (one incident per episode)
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
};
