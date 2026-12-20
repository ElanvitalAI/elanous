import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot, prodInstanceRoot } from '../../instance/resolve.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import type { MessageEnvelope, MsgStore } from '../../msg/msg-store.js';
import { cellWriterLeasePath, fileLeaseStore, releaseLease } from '../../nexus/cell-writer-lease.js';
import { acknowledgeDecisionWake, clearStaleDecisionWait, decisionWake, listChecklist, ownerMatches, ownershipRevision, swapOwnerIf, unassignItem } from '../../release-loop/checklist.js';
import { workingBoardVersion } from '../../release-loop/working-version.js';
import { claimedCellOf } from '../../seat/hand-tab-title.js';
import { liveSeatRoles, seatRuleOf } from '../seat-area/index.js';
import { liveCellBoard, liveScheduledVersions } from '../work-pull/board-walk-live.js';
import { readHandStuckPolicy } from './index.js';

const prefix = 'decision-order:';
const reasons = new Set(['reason:HUMAN_DECISION', 'reason:DEPENDENCY_WAIT', 'reason:APPROVAL_PENDING']);

// Stamp only the original raise. A later claim (even by the same seat) is a different ownership revision.
export function stampDecisionOrder(input: MessageEnvelope, now: number): MessageEnvelope {
  const refs = (input.refs ?? []).filter(ref => !ref.startsWith(prefix));
  const mail = { ...input, refs };
  if (mail.replyTo || !refs.some(ref => ref.startsWith('block:')) || !refs.some(ref => reasons.has(ref))
    || refs.some(ref => /^(hand-of|hand-escalated-from|hand-escalation):/.test(ref))) return mail;
  try {
    if ((process.env.NODE_ENV === 'test' || process.env.BUN_TEST) && effectiveInstanceRoot() === prodInstanceRoot()) return mail;
    if (seatRuleOf(mail.from, liveSeatRoles().policy).rule.kind !== 'hand') return mail;
    const ask = refs.find(ref => ref.startsWith('hand-ask:'))?.split(':')[2];
    const named = refs.find(ref => ref.startsWith('cell:'))?.slice(5) ?? (ask === '*' ? undefined : ask);
    const version = named ? liveCellBoard(named).version : workingBoardVersion();
    const board = listChecklist(version);
    const cell = named ?? claimedCellOf(mail.from, board.items);
    const item = board.items.find(i => i.id === cell);
    if (!item || item.status !== 'yellow' || !ownerMatches(item.owner, mail.from) || (item.writer && item.writer.seat !== mail.from)) return mail;
    const wait = readHandStuckPolicy().decision.decisionWaitMin;
    return { ...mail, kind: 'request', needsAck: true, deadlineAt: new Date(now + wait * 60_000).toISOString(),
      refs: [...refs, `${prefix}${version}:${ownershipRevision(board.history, item.id)}:${item.id}`] };
  } catch (error) {
    debug.log('hand-stuck', 'decision-order-unavailable', { error: String(error) });
    return mail;
  }
}

function nudge(seat: string, cell: string, line: string): number | null {
  return spawnElanousSync(['seat', 'attention', seat, '--source', 'steward-wake', '--cell', cell, '--line', line], { encoding: 'utf8' }).status;
}

export function answered(store: MsgStore, id: number): boolean {
  return !!store.db.query(`SELECT 1 FROM msg_receipts WHERE message_id = ? AND state IN ('accepted','rejected','done')
    UNION ALL SELECT 1 FROM msg_messages WHERE reply_to = ? LIMIT 1`).get(id, id);
}

// The claim history is the durable once-only guard. Record outcomes in the board steward's existing mail audit.
export function sweepDecisionOrders(store: MsgStore, hands: readonly { seat: string; idle: boolean }[], now: number, wake = nudge, readAnswer = answered) {
  const rows = store.db.query(`SELECT id, sender, refs_json FROM msg_messages
    WHERE deadline_at <= ? AND kind = 'request' AND needs_ack = 1 AND refs_json LIKE '%"decision-order:%'
    ORDER BY id DESC`).all(new Date(now).toISOString()) as { id: number; sender: string; refs_json: string }[];
  const boards = new Map<string, ReturnType<typeof listChecklist>>();
  const events: { id: number; action: string; wake?: number | null; error?: string }[] = [];
  for (const { id, sender: seat, refs_json } of rows) {
    try {
      const ref = (JSON.parse(refs_json) as string[]).find(r => r.startsWith(prefix));
      const parts = ref?.match(/^decision-order:([^:]+):(\d+):(.+)$/);
      if (!parts) continue;
      const version = parts[1]!, revision = Number(parts[2]), cell = parts[3]!;
      let board = boards.get(version) ?? listChecklist(version);
      boards.set(version, board);
      const item = board.items.find(i => i.id === cell);
      if (!item) continue;
      const current = ownershipRevision(board.history, cell);
      const waiting = item.evidence?.split('\n').includes(`waiting-order:msg#${id}`);
      if (waiting && current > revision + 1) {
        boards.set(version, clearStaleDecisionWait(version, cell, id, revision + 1, seat));
        events.push({ id, action: 'superseded' });
        continue;
      }
      if (item.status !== 'yellow') continue;
      const reason = `Decision order msg#${id}`;
      const deliver = (action: 'released' | 'reclaimed' | 'reoffered') => {
        const line = action === 'released' ? 'is pending. Run eln work next.'
          : action === 'reoffered' ? `answered. ${cell} is back in supply. Run eln work next.`
          : `answered. Resume ${cell} with eln work next.`;
        const status = wake(seat, cell, `${reason} ${line}`);
        events.push({ id, action, wake: status });
        if (status === 0) boards.set(version, acknowledgeDecisionWake(version, cell, id, seat, action));
      };
      // A busy hand's P0 offer has already consumed the waiting marker.
      if (decisionWake(board, cell, id) === 'reoffered') {
        deliver('reoffered');
        continue;
      }
      if (ownerMatches(item.owner, seat) && current === revision + 2 && decisionWake(board, cell, id) === 'reclaimed') {
        deliver('reclaimed');
        continue;
      }
      if (ownerMatches(item.owner, seat) && current === revision) {
        if (readAnswer(store, id)) continue;
        const result = unassignItem(version, cell, { actor: seat, reason,
          decisionOrder: { id, revision, seat, unanswered: () => !readAnswer(store, id) } });
        if (result.outcome !== 'unassigned') continue;
        board = result.checklist;
        boards.set(version, board);
        try { releaseLease(fileLeaseStore(cellWriterLeasePath(effectiveInstanceRoot())), { version, cell, seat, nowMs: now }); }
        catch (error) { events.push({ id, action: 'lease-error', error: String(error) }); }
      } else if (item.owner || !waiting || current !== revision + 1) continue;

      // A reply can commit in the other database during release or while attention is sent.
      if (!readAnswer(store, id)) {
        if (decisionWake(board, cell, id) !== 'released') continue;
        deliver('released');
        if (!readAnswer(store, id)) continue;
      }
      const offer = (to: string | null) => swapOwnerIf(version, cell, { actor: seat, reason, expectedOwner: null, to,
        answeredOrder: { id, revision: revision + 1 }, ...(to ? { wipGuard: { versions: liveScheduledVersions() } } : {}) });
      boards.delete(version);
      if (hands.some(h => h.seat === seat && h.idle) && offer(seat).outcome === 'swapped') {
        deliver('reclaimed');
      } else if (offer(null).outcome === 'swapped') events.push({ id, action: 'priority' });
    } catch (error) { events.push({ id, action: 'error', error: String(error) }); }
  }
  return events;
}
