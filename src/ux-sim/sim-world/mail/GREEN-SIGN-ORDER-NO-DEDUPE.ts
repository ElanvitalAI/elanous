import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { signOrders } from '../../../kit/judge-standards/sign-orders.js';
import { canonicalMessageAddress, openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-SIGN-ORDER-NO-DEDUPE',
  title: 'A refused sign order folds exact retries regardless of sender choice',
  async run(ctx) {
    const failures: string[] = [];
    for (const part of ['C1', 'E1', 'U1'] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, `sign-choice-${part}-`));
      const store = openMsgStore(join(root, 'mail.sqlite'));
      try {
        const cell = `SIGN-${part}`;
        const order = { from: 'OP', to: canonicalMessageAddress('JUDGE-BUTLER'), kind: 'request' as const,
          body: `Sign ${cell}`, refs: ['act:judge-sign', `cell:${cell}`, 'code:no-scene'] };
        const first = store.post(order, { dedupe: false });
        signOrders(store, 'JUDGE-BUTLER').settle(first.id, cell, 'no-scene');
        // A changed body must remain a distinct order even when sender dedupe is enabled.
        const retry = part === 'E1'
          ? store.post({ ...order, body: `Retry ${cell}` }, { dedupe: true })
          : store.post(order, { dedupe: false });
        const rows = store.db.query('SELECT id FROM msg_messages WHERE recipient = ? ORDER BY id').all(order.to) as { id: number }[];
        const refusal = store.db.query("SELECT state, reason FROM msg_receipts WHERE message_id = ? AND state = 'rejected'").get(first.id) as { state: string; reason: string } | null;
        const expectedRows = part === 'E1' ? 2 : 1;
        const ok = refusal?.reason === `code:no-scene ${cell}` && rows.length === expectedRows
          && (part === 'E1' ? retry.id !== first.id && retry.deduped !== true && rows.some(row => row.id === retry.id)
            : retry.id === first.id && retry.deduped === true && retry.repeatReason === `code:no-scene ${cell}`);
        if (!ok) failures.push(`${part}: expected rejected order and ${expectedRows} row(s) with ${part === 'E1' ? 'new retry' : 'folded original'}, observed ${JSON.stringify({ first: first.id, retry: retry.id, deduped: retry.deduped, repeatReason: retry.repeatReason, rows, refusal })}`);
      } catch (error) {
        failures.push(`${part}: expected a refused order and successful retry, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
      } finally { store.close(); }
    }
    return failures.length ? { ok: false, reason: 'sign-order-folding-choice', diff: failures.join('\u2028') } : { ok: true };
  },
}];
