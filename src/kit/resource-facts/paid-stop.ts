// PAID-CAP-SEES-KEY-SPEND — the one place a request to OpenRouter asks «may we still spend today?».
// S: the daily limit turned «credits» off in the account decision, but only the routers read it: a call that named its paid model (a loop
//    agent's last step, a tab on a paid model) went out all the same.
// Q: how does a limit that was reached stop the next paid call, whoever makes it?
// A: the send boundary (session-runtime/llm-call-gateway.ts) asks here before the request leaves. Only the address counts: a subscription, a
//    class code's relay or any other provider is another address. Only a guardian's judgement counts: a customer's PC runs none, so its own
//    key is never held. «Could not measure» is not «off» — the guardian then says so and this stops nothing.
//    Faces: one `llm.call paid-stopped` row (who · which model · why) · why = the decision's own reason · it lifts by itself when the
//    guardian's next pass turns credits back on.
import { debug } from '../../debug/log.js';

const PAID_HOSTS: Readonly<Record<string, string>> = { 'openrouter.ai': 'openrouter' };

/** Status 402, as the provider itself answers when there is no money: every caller already treats that as «out», never as «try again». */
export class PaidSpendStoppedError extends Error {
  readonly status = 402;
  readonly code = '402';
  constructor(readonly provider: string, readonly why: string) {
    super(`${provider}: paid calls are off — ${why}`);
    this.name = 'PaidSpendStoppedError';
  }
}

/** Straight to the log store: a loop agent's own process arms no sink, and debug.log alone would lose the row there. */
function tell(data: Record<string, unknown>): void {
  debug.log('llm.call', 'paid-stopped-trace', data, { level: 'warn' });
  if (process.env.NODE_ENV === 'test') return;
  try {
    const { getDefaultLogStore } = require('../../mss/logging/log-store.js') as typeof import('../../mss/logging/log-store.js');
    getDefaultLogStore()?.insertBatch([{ rec: { ts: new Date().toISOString(), category: 'llm.call', event: 'paid-stopped', data }, surface: 'llm' }]);
  } catch { /* the row must not change the stop */ }
}

/** The stop for this address now, or null. A policy or ledger that cannot be read stops nothing. */
export function paidSpendStop(url: string | URL, caller: () => { readonly by: string; readonly model?: string }): PaidSpendStoppedError | null {
  try {
    const provider = PAID_HOSTS[new URL(url).hostname];
    if (!provider) return null;
    const { llmAccountDecision } = require('./llm-decide.js') as typeof import('./llm-decide.js');
    const decision = llmAccountDecision('paid-send');
    const rows = decision.accounts.filter(a => a.provider === provider);
    if (decision.stateAt === null || !rows.length || rows.some(a => a.credits.value)) return null;
    const stop = new PaidSpendStoppedError(provider, rows[0]!.credits.winner?.why ?? 'credits off in the account policy');
    // Who · which model · which rule. The reason's text names accounts, so the row keeps only the rule's layer.
    const { by, model } = caller();
    tell({ provider, by, ...(model ? { model } : {}), why: `paid calls are off (${rows[0]!.credits.winner?.layer ?? 'pack'})` });
    return stop;
  } catch { return null; }
}
