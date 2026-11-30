/**
 * SEAT-QUEUE-PRIORITY-LANES ① (대표 11-30 05:3x · OP 7h: 20 of 37 seat mails steered into a running turn were delivered
 * AGAIN as a notice turn 62–437 s later — a crown directive among them).
 *
 * S: a seat mail that joins the running turn as a steer must leave the queue (`mid-turn-carried`), so the idle door does
 *    not open it a second time.
 * C: the queue keeps up to five seat mails in ONE physical slot (`items` = slot heads only · `logicalItems` = every mail).
 *    The old lookup read `items`, so a mail that was not its slot's head was never found, never cancelled, and left again
 *    at the next idle boundary. On a deep queue (OP: 41 waiting at turn end, p50) most mails are not heads.
 * A: match against every logical mail record. `cancel(id)` already resolves group members by id (queue.ts byId · leave).
 */
import type { NextTuiQueueItem } from './queue-contract.js';

export interface QueuedNoticeMatch {
  readonly source: string;
  readonly msgId?: number;
  readonly text?: string;
}

/** The waiting notices a match names — every logical mail record, not only the physical slot heads. Pure. */
export function queuedNoticesMatching(
  queue: { readonly items: readonly NextTuiQueueItem[]; readonly logicalItems?: readonly NextTuiQueueItem[] },
  match: QueuedNoticeMatch,
): NextTuiQueueItem[] {
  return (queue.logicalItems ?? queue.items).filter((item) =>
    item.kind === 'notice' && item.source === match.source && item.status === 'queued' &&
    (match.msgId !== undefined ? item.msgId === match.msgId : match.text !== undefined && item.text === match.text));
}

/**
 * SEAT-QUEUE-PRIORITY-LANES — a steward digest row still inside its window is not a boundary's business: it neither holds,
 * releases, nor counts toward a cap in finish-first (the queue keeps it until the window ripens it · queue.ts digestWaiting).
 */
export function digestRowWaiting(item: { readonly passive?: boolean; readonly digestWindowMs?: number; readonly enqueuedAt?: number; readonly occurredAt?: number }, now: number): boolean {
  if (item.passive !== true || item.digestWindowMs === undefined) return false;
  const at = item.enqueuedAt ?? item.occurredAt;
  return at !== undefined && now - at < item.digestWindowMs;
}
