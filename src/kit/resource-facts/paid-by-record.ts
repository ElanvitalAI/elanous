// PAID-HOLDS-WITHOUT-GUARDIAN — may a paid call go while nobody judges?
// S: the hourly stop is a phase in the guardian's state, and a state older than `levels.state_max_age_min` is not applied.
// C: a guardian that stood still took the hourly stop with it, and froze the day's count at its last reading.
// Q: who holds the limits then?  A: the spending record, by the same rules the guardian uses (`planFuelPhase` over the usage snapshot, which
//    status lines refresh without it) and the same limits. No record either → no new paid run. This only ever stops more: what the last
//    state already stopped stays stopped.
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import type { LlmPolicyLedgerEvent, LlmStateEvent } from '../../resource-ledger/llm-policy-events.js';
import type { UsageAccount } from '../../guardian-agent/fuel.js';
import { keySpendToday } from './key-spend.js';

export type RecordVerdict = { readonly go: true } | { readonly go: false; readonly measured: boolean; readonly why: string };
const unmeasured = (why: string): RecordVerdict => ({ go: false, measured: false, why });

/** Pure: today's first sample of an account for the pace, when the guardian took none today: its last reading, or for a key whose own day began
 *  since, that day's zero. null = nothing to measure from. */
export function paceAnchor(last: LlmStateEvent, cid: string, row: UsageAccount, day: string, at: Date): LlmStateEvent | null {
  const before = last.credits?.[cid], usd = row.status === 'ok' && typeof row.leftUsd === 'number' ? null : keySpendToday(row);
  if (usd === null) return before && !before.key ? { ...last, credits: { [cid]: { ...before, day } } } : null;
  const utcDay = at.toISOString().slice(0, 10);
  const goesOn = !!before?.key && before.key.utcDay === utcDay && usd >= before.key.usd;
  return { ...last, at: goesOn ? last.at : `${utcDay}T00:00:00.000Z`,
    credits: { [cid]: { day, startBalance: 0, balance: 0, spent: 0, key: { utcDay, usd: 0, sinceMidnight: 0 } } } };
}

/** The limits of a prepaid provider judged from the usage snapshot, for a caller that found the guardian's state too old. */
export function judgePaidByRecord(t: { readonly provider: string; readonly events: readonly LlmPolicyLedgerEvent[]; readonly state: LlmStateEvent; readonly now: Date }): RecordVerdict {
  try {
    const A = require('./llm-accounts.js') as typeof import('./llm-accounts.js');
    const D = require('./llm-decide.js') as typeof import('./llm-decide.js');
    const U = require('../../statusline/sources/llm-usage.js') as typeof import('../../statusline/sources/llm-usage.js');
    const J = require('../../loop-agent/journal.js') as typeof import('../../loop-agent/journal.js');
    const F = require('../../guardian-agent/fuel-phase.js') as typeof import('../../guardian-agent/fuel-phase.js');
    const { gp } = require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js');
    const loaded = A.loadLlmAccountPack(), pack = loaded.pack, snap = U.readLlmUsageSnapshot(U.llmUsageCachePath(elanousStateRoot()));
    if (!pack) return unmeasured('the account policy cannot be read');
    if (!snap || D.staleOf({ at: new Date(snap.ts).toISOString() }, pack.levels.stateMaxAgeMin!, t.now) || snap.ts > t.now.getTime() + 60_000) return unmeasured("today's spending has no fresh reading");
    // Judged at the time of the reading: a later clock would spread the same money over more hours.
    const at = new Date(snap.ts), day = J.dayKey(at, J.readJournalPolicy().tz);
    const usage = snap.accounts as readonly UsageAccount[];
    const states = t.events.filter((e): e is LlmStateEvent => e.event === 'llm-state').slice(-gp('fuel_pace_history_rows'));
    const anchors: LlmStateEvent[] = [];
    for (const [account, rule] of Object.entries(pack.providers[t.provider]?.accounts ?? {})) {
      if (rule.credits === false || rule.dailyCreditBudget === null) continue;
      const cid = `${t.provider}:${account}:credits`, row = usage.find(u => u.provider === t.provider && u.account === account);
      if (!row) return unmeasured(`the spending record has no row for ${t.provider}`);
      const byKey = !(row.status === 'ok' && typeof row.leftUsd === 'number');
      if (byKey && keySpendToday(row) === null) return unmeasured(`today's spending of ${t.provider} could not be read`);
      if (states.some(s => s.credits?.[cid]?.day === day && !!s.credits[cid]!.key === byKey)) continue;
      const anchor = paceAnchor(t.state, cid, row, day, at);
      if (!anchor) return unmeasured(`today's spending of ${t.provider} has only one reading`);
      anchors.push(anchor);
    }
    const ceoApproved = D.foldOverrides(t.events, t.state, t.now).active.filter(o => o.by === 'CEO' && o.action.startsWith('mode:')).map(o => o.action.slice('mode:'.length));
    const plan = F.planFuelPhase({ pack, revision: loaded.revision, prev: t.state, usage, credits: F.prepaidBalances(usage), maintenance: t.state.maintenance === true, ceoApproved, now: at, day, history: [...anchors, ...states] });
    const rows = D.decideLlmAccounts({ loaded, state: plan.state, events: t.events, now: t.now }).accounts.filter(a => a.provider === t.provider);
    if (!rows.length || rows.some(a => a.credits.value)) return { go: true };
    return { go: false, measured: true, why: `${rows[0]!.credits.winner?.why ?? 'credits off in the account policy'} (measured from the spending record: the guardian stands still)` };
  } catch (e) { return unmeasured(`the limits could not be measured (${String(e).slice(0, 120)})`); }
}
