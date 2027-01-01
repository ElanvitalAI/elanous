// PAID-CAP-SEES-KEY-SPEND — the one place a request to OpenRouter asks «may we still spend today?».
// S: the daily limit turned «credits» off in the account decision, but only the routers read it: a call that named its paid model (a loop
//    agent's last step, a tab on a paid model) went out all the same.
// Q: how does a limit that was reached stop the next paid call, whoever makes it?
// A: the send boundary (session-runtime/llm-call-gateway.ts) asks here before the request leaves. Only the address counts: a subscription, a
//    class code's relay or any other provider is another address. Only a guardian's judgement counts: a customer's PC runs none, so its own
//    key is never held. «Could not measure» is not «off» while the guardian lives: it says so and this stops nothing. When its state is too
//    old or cannot be read, the limits are measured here from the spending record, and without one no new paid run begins
//    (PAID-HOLDS-WITHOUT-GUARDIAN · paid-by-record.ts). A run that paid before that goes on.
//    Faces: one `llm.call paid-stopped` row (who · which model · why) · why = the decision's own reason · it lifts by itself when the
//    guardian's next pass turns credits back on.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { debug } from '../../debug/log.js';
import type { RecordVerdict } from './paid-by-record.js';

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

/** Runs of this process that made a paid call while the limits could be measured. */
const begun = new Set<string>();
/** When the last guardian state this process read was written (ms). */
let lastStateAt = 0;
export function resetPaidStopMemo(): void { begun.clear(); lastStateAt = 0; }

/** null = the guardian's state is fresh (its decision stands), or no guardian ever judged here (a customer's PC). */
function withoutGuardian(provider: string, decision: import('./llm-decide.js').LlmAccountDecision, now: Date): RecordVerdict | null {
  const D = require('./llm-decide.js') as typeof import('./llm-decide.js');
  const read = D.readLlmPolicyEvents(now.getTime());
  const atHq = read.hqStateUnavailable !== undefined;   // this host asks HQ, and HQ's spending record is not here
  if (decision.stateAt !== null) {
    if (!decision.stateStale) { lastStateAt = Date.parse(decision.stateAt); return null; }
    const state = D.latestState(read.events);
    return atHq || !state ? { go: false, measured: false, why: `the guardian's state is ${decision.stateStale.ageMin ?? '?'} min old` }
      : (require('./paid-by-record.js') as typeof import('./paid-by-record.js')).judgePaidByRecord({ provider, events: read.events, state, now });
  }
  const unread = read.hqStateUnavailable === true || (!atHq && read.warning !== null && existsSync(join(elanousStateRoot(), 'loop-agents', 'guardian')));
  if (!unread) return null;
  // One missed answer is not yet an old state: what this process read last still holds for as long as a state may be old.
  const maxMin = (require('./llm-accounts.js') as typeof import('./llm-accounts.js')).loadLlmAccountPack().pack?.levels.stateMaxAgeMin;
  if (maxMin !== undefined && now.getTime() - lastStateAt <= maxMin * 60_000) return null;
  return { go: false, measured: false, why: "the guardian's state cannot be read" };
}

/** The stop for this address now, or null. A policy that cannot be read stops nothing. `run` = the session that makes the call. */
export function paidSpendStop(url: string | URL, caller: () => { readonly by: string; readonly model?: string; readonly run?: string | null }, now = new Date()): PaidSpendStoppedError | null {
  try {
    const provider = PAID_HOSTS[new URL(url).hostname];
    if (!provider) return null;
    const { llmAccountDecision } = require('./llm-decide.js') as typeof import('./llm-decide.js');
    const decision = llmAccountDecision('paid-send', now);
    const rows = decision.accounts.filter(a => a.provider === provider);
    if (!rows.length) return null;
    const { by, model, run } = caller();
    let why: string, rule: string;
    if (decision.stateAt !== null && !rows.some(a => a.credits.value)) {
      why = rows[0]!.credits.winner?.why ?? 'credits off in the account policy';
      rule = rows[0]!.credits.winner?.layer ?? 'pack';
    } else {
      const v = withoutGuardian(provider, decision, now);
      if (!v || v.go) { if (run && decision.stateAt !== null) begun.add(run); return null; }
      if (!v.measured && run && begun.has(run)) return null;
      why = v.measured ? v.why : `${v.why}, so no new paid run begins`;
      rule = v.measured ? 'spending record · guardian silent' : 'limits not measurable · guardian silent';
      if (decision.stateAt === null) (require('./llm-state-watch.js') as typeof import('./llm-state-watch.js')).reportStaleFromConsumer({ stale: true, ageMin: null, maxMin: 0, at: null }, now);
    }
    // Who · which model · which rule. The reason's text names accounts, so the row keeps only the rule's layer.
    tell({ provider, by, ...(model ? { model } : {}), why: `paid calls are off (${rule})` });
    return new PaidSpendStoppedError(provider, why);
  } catch { return null; }
}
