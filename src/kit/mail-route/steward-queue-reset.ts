// SEAT-QUEUE-RESET · automatic (대표 11-30 06:0x «대기열 > N 이 M분 지속이면 우편 집사가 이 문을 스스로 실행 → 사건 기록»).
// The mail steward's tick (graphs/triggers/steward-mail.yaml · every 10 min) watches each recipient's unread ledger mail.
// When it stays above `queueReset.unreadOver` for `queueReset.sustainMinutes`, the steward runs the same outside door
// (`eln seat queue reset`, src/msg/seat-queue-reset.ts) as COS (was STEWARD-MAIL), and ONE incident mail goes to the steward's
// supervisor (steward-mail.yaml `wakeConfirm.incidentTo`). On the next ticks it checks the OUTCOME: the TUI's boundary
// report (`.done.json`) shows seat mail ≤ the kept count. If no boundary report arrives within `queueReset.outcomeMinutes`,
// one follow-up incident goes out. State: <state>/steward/queue-reset-watch.json. Numbers: steward-mail.yaml `queueReset`.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MsgStore } from '../../msg/msg-store.js';
import { parseKeepClasses, readQueueResetDone, runSeatQueueReset } from '../../msg/seat-queue-reset.js';
import type { StewardMailPolicy } from './steward-mail.js';

export const STEWARD_QUEUE_RESET_BY = 'COS'; // the OP chief of staff (steward-mail · was STEWARD-MAIL until COS-RENAME 11-30)

interface WatchRow { overSince: string | null; lastResetAt: string | null; pending: { signalAt: string; kept: number; receipt: string | null } | null }
type Watch = Record<string, WatchRow>;

const readWatch = (path: string): Watch => { try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Watch : {}; } catch { return {}; } };
const writeWatch = (path: string, w: Watch): void => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(w, null, 2)}\n`);
  renameSync(tmp, path);
};

export type QueueResetTickRow =
  | { readonly seat: string; readonly action: 'quiet' | 'watching'; readonly unread: number }
  | { readonly seat: string; readonly action: 'reset'; readonly unread: number; readonly after: number; readonly kept: number; readonly incidentId: number }
  | { readonly seat: string; readonly action: 'outcome'; readonly ok: boolean; readonly seatMailAfter: number | null; readonly kept: number };

/** One steward tick over the recipients. Writes only when a reset is due (the reset itself · one incident · the watch file). */
export function stewardQueueResetTick(store: MsgStore, input: {
  readonly policy: StewardMailPolicy; readonly now: Date; readonly watchPath: string; readonly instanceRoot: string;
  readonly emit?: (event: string, data: Record<string, unknown>) => void;
}): QueueResetTickRow[] {
  const { policy, now } = input;
  const q = policy.queueReset;
  const watch = readWatch(input.watchPath);
  const keep = parseKeepClasses(q.keep.join(','));
  const rows: QueueResetTickRow[] = [];
  const emit = input.emit ?? (() => {});
  for (const seat of policy.recipients) {
    const row: WatchRow = watch[seat] ?? { overSince: null, lastResetAt: null, pending: null };
    // OUTCOME of an earlier reset: the TUI's boundary report for that signal.
    if (row.pending) {
      const done = readQueueResetDone(input.instanceRoot, seat);
      const ageMs = now.getTime() - Date.parse(row.pending.signalAt);
      if (done && done.signalAt === row.pending.signalAt) {
        // ≤ kept ⊕ the reset's own card ⊕ its clear notice (both land in the same inbox).
        const ok = done.seatMailAfter <= row.pending.kept + 2;
        rows.push({ seat, action: 'outcome', ok, seatMailAfter: done.seatMailAfter, kept: row.pending.kept });
        emit('steward.queue-reset.outcome', { seat, ok, seatMailAfter: done.seatMailAfter, kept: row.pending.kept, before: done.before, after: done.after });
        row.pending = null;
      } else if (ageMs >= q.outcomeMs) {
        rows.push({ seat, action: 'outcome', ok: false, seatMailAfter: null, kept: row.pending.kept });
        store.post({ from: STEWARD_QUEUE_RESET_BY, to: policy.wakeConfirm.incidentTo, kind: 'incident', intent: 'alert',
          refs: ['case:queue-reset', `seat:${seat}`, 'queue-reset-outcome'],
          body: `[우편 집사 · 사건 OUTCOME] ${seat} 대기열 리셋 뒤 ${Math.round(ageMs / 60_000)}분 안에 TUI 경계 보고(.done.json)가 없다 — 턴이 안 끝나거나 감시가 멈춤. 확인: els ls · eln logs --event seat-queue-reset-applied`,
        });
        emit('steward.queue-reset.outcome', { seat, ok: false, reason: 'no-boundary-report', ageMs });
        row.pending = null;
      }
    }
    const plan = runSeatQueueReset(store, { seat, keep, by: STEWARD_QUEUE_RESET_BY, now, apply: false, instanceRoot: input.instanceRoot });
    if (plan.before <= q.unreadOver) { row.overSince = null; rows.push({ seat, action: 'quiet', unread: plan.before }); watch[seat] = row; continue; }
    row.overSince ??= now.toISOString();
    const sustained = now.getTime() - Date.parse(row.overSince) >= q.sustainMs;
    const cooled = row.lastResetAt === null || now.getTime() - Date.parse(row.lastResetAt) >= q.sustainMs;
    if (!sustained || !cooled || row.pending || plan.folded === 0) { rows.push({ seat, action: 'watching', unread: plan.before }); watch[seat] = row; continue; }
    const r = runSeatQueueReset(store, { seat, keep, by: STEWARD_QUEUE_RESET_BY, now, apply: true, instanceRoot: input.instanceRoot });
    const incident = store.post({ from: STEWARD_QUEUE_RESET_BY, to: policy.wakeConfirm.incidentTo, kind: 'incident', intent: 'alert',
      refs: ['case:queue-reset', `seat:${seat}`, ...(r.receiptPath ? [`msg-clear-receipt:${r.receiptPath}`] : [])],
      body: `[우편 집사 · 사건] ${seat} 미확인 ${r.before}통이 ${Math.round((now.getTime() - Date.parse(row.overSince)) / 60_000)}분 넘게 ${q.unreadOver} 초과 → 리셋: ${r.folded}통을 카드 #${r.receipt?.cardId ?? '-'} 한 장으로 접음 · 남김 ${r.kept.length}(${[...keep].join(',')}) · 되돌리기: eln msg clear --undo ${r.receiptPath ?? '-'} --by ${STEWARD_QUEUE_RESET_BY}. OUTCOME = 다음 경계 뒤 TUI 자리 우편 ≤ ${r.kept.length}`,
    });
    row.lastResetAt = now.toISOString();
    row.overSince = null;
    row.pending = { signalAt: now.toISOString(), kept: r.kept.length, receipt: r.receiptPath };
    rows.push({ seat, action: 'reset', unread: r.before, after: r.after, kept: r.kept.length, incidentId: incident.id });
    emit('steward.queue-reset', { seat, before: r.before, after: r.after, folded: r.folded, kept: r.kept.length, receipt: r.receiptPath, incidentId: incident.id });
    watch[seat] = row;
  }
  writeWatch(input.watchPath, watch);
  return rows;
}
