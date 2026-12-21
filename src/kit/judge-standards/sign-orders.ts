import type { JudgeStandardsPolicy } from './index.js';
import { canonicalMessageAddress } from '../../msg/msg-address.js';
import { judgeOrderCell } from '../../msg/msg-validation.js';
import type { MsgStore } from '../../msg/msg-store.js';
import { addItem, listChecklist } from '../../release-loop/checklist.js';

export interface RefusalState {
  version: string | null;
  // These writes survive both window expiry and the per-release window reset.
  pendingRegistrations?: Array<{ version: string; code: string; sample: string; error?: string }>;
  refusalWindows?: Record<string, { times: number[]; sample: string; registered?: string; error?: string }>;
}

type Policy = JudgeStandardsPolicy['signRefusal'];
export const refusalCode = (policy: Policy, why: string) =>
  policy?.codes.find(([, pattern]) => pattern.test(why))?.[0] ?? 'other';

// Only newly appended cases count. A carried refusal can answer any number of orders.
export function countRefusal(state: RefusalState, policy: Policy, code: string, cell: string, now: number) {
  if (!policy) return;
  const windows: NonNullable<RefusalState['refusalWindows']> = state.refusalWindows ??= {};
  const previous = windows[code];
  const times = [...(previous?.times ?? []), now].filter(t => t >= now - policy.windowMs);
  windows[code] = { ...previous, times: times.slice(-policy.threshold), sample: cell };
}

export function registerUpstream(state: RefusalState, policy: Policy, now: number, add: typeof addUpstream) {
  const pending = state.pendingRegistrations ??= [];
  const version = state.version;
  if (policy && version) {
    for (const [code, row] of Object.entries(state.refusalWindows ?? {})) {
      if (row.registered || pending.some(p => p.version === version && p.code === code)) continue;
      // A saved write error from before the queue existed also proves the threshold was met.
      if (!row.error && row.times.filter(t => t >= now - policy.windowMs).length < policy.threshold) continue;
      pending.push({ version, code, sample: row.sample });
    }
  }
  state.pendingRegistrations = pending.filter(job => {
    const row = job.version === version ? state.refusalWindows?.[job.code] : undefined;
    try {
      const id = add(job.version, job.code, job.sample);
      if (row) {
        row.registered = id;
        delete row.error;
      }
      return false;
    } catch (e) {
      job.error = String(e);
      if (row) row.error = job.error;
      return true;
    }
  });
}

function addUpstream(version: string, code: string, sample: string): string {
  const id = `JUDGE-UP-${code.toUpperCase()}-${version.replace(/[^a-z0-9]/gi, '-')}`;
  const exists = () => listChecklist(version).items.some(item => item.id === id);
  if (!exists()) {
    try {
      addItem(version, {
        id, title: `Prevent repeated judge refusals for ${code}`, dispatchKind: 'code',
        body: `Trace code:${code} from src/judge-butler/body.ts to the evidence producer for cell:${sample}. Repair the producer and retain the sign check.`,
        security4: 'unknown',
        source: `JUDGE-BUTLER code:${code} cell:${sample}`,
        doneCriterion: `Reproduce ${code} on ${sample} and verify the upstream fix prevents recurrence.`,
        origin: { by: 'generator', generator: 'judge-butler', purpose: 'work' },
      });
    } catch (e) { if (!exists()) throw e; }
  }
  return id;
}

// Share the predicate with the voice inbox so a receipt never generates a second reply.
export const signOrderSql = `m.kind = 'request' AND json_valid(m.refs_json) AND EXISTS (
  SELECT 1 FROM json_each(m.refs_json) WHERE value = 'act:judge-sign')`;

export function signOrders(store: MsgStore, seat: string) {
  const recipient = canonicalMessageAddress(seat);
  return {
    addUpstream,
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
