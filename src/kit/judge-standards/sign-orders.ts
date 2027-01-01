import type { JudgeStandardsPolicy } from './index.js';
import { canonicalMessageAddress } from '../../msg/msg-address.js';
import { judgeOrderCell } from '../../msg/msg-validation.js';
import type { MsgStore } from '../../msg/msg-store.js';

export interface RefusalState {
  version: string | null;
  refusalWindows?: Record<string, { times: number[]; sample: string }>;
}

type Policy = JudgeStandardsPolicy['signRefusal'];
export const refusalCode = (policy: Policy, why: string) =>
  policy?.codes.find(([, pattern]) => pattern.test(why))?.[0] ?? 'other';

// Only newly appended cases count. A carried refusal can answer any number of orders.
export function countRefusal(state: RefusalState, policy: Policy, code: string, cell: string, now: number) {
  if (!policy) return;
  const windows: NonNullable<RefusalState['refusalWindows']> = state.refusalWindows ??= {};
  windows[code] = { times: [...(windows[code]?.times ?? []), now].filter(t => t >= now - policy.windowMs), sample: cell };
}

/** The reasons that refused again and again in the window, with their number and the last cell. The judge's round tells them; no machine makes a cell of them. */
export function repeatedRefusals(state: RefusalState, policy: Policy, now: number): Record<string, { count: number; cell: string }> {
  return Object.fromEntries(Object.entries(state.refusalWindows ?? {}).flatMap(([code, row]) => {
    const count = policy ? row.times.filter(t => t >= now - policy.windowMs).length : 0;
    return policy && count >= policy.threshold ? [[code, { count, cell: row.sample }]] : [];
  }));
}

// Share the predicate with the voice inbox so a receipt never generates a second reply.
export const signOrderSql = `m.kind = 'request' AND json_valid(m.refs_json) AND EXISTS (
  SELECT 1 FROM json_each(m.refs_json) WHERE value = 'act:judge-sign')`;

export function signOrders(store: MsgStore, seat: string) {
  const recipient = canonicalMessageAddress(seat);
  return {
    pending() {
      const rows = store.db.query(`SELECT m.id, m.refs_json, m.body FROM msg_messages m
        WHERE m.recipient = ? AND ${signOrderSql}
        AND NOT EXISTS (SELECT 1 FROM msg_receipts r WHERE r.message_id = m.id AND r.recipient = m.recipient
          AND r.state IN ('rejected','done','expired'))
        AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.sender = m.recipient AND r.reply_to = m.id)
        ORDER BY m.id`).all(recipient) as Array<{ id: number; refs_json: string; body: string }>;
      return rows.map(({ id, refs_json, body }) => {
        const refs: string[] = JSON.parse(refs_json);
        const cell = judgeOrderCell(refs, body);
        return { id, cell: cell ?? 'unknown' };
      });
    },
    settle(id: number, cell: string, code: string | null, head?: string | null, completedStatus?: 'done' | 'green') {
      store.recordReceipt({ messageId: id, recipient, source: 'loop-agent',
        ...(code === null ? { state: 'done' as const, reason: completedStatus ? 'cell already done' : undefined,
          evidence: `cell:${cell} ${completedStatus ?? 'green'}` }
          : { state: 'rejected' as const, ...(head ? { evidence: `head:${head}` } : {}), reason: `code:${code || 'other'} ${cell}` }) });
    },
  };
}
