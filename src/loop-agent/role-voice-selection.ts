// Voice pay eligibility and live account facts; role-llm remains the public facade.
import type { VoiceCondition, VoiceRoute } from './role-llm.js';

/** Per-account credit eligibility facts (mirroring #41150 credits_first: window full, not denied, floor & daily budget). */
export interface VoiceCreditAccount {
  readonly level: string;
  readonly creditsDenied?: boolean;
  readonly creditFloor?: number | null;
  readonly creditBalance?: number | null;
  readonly dailyCreditBudget?: number | null;
  readonly creditSpentToday?: number | null;
  readonly expiry?: string | null;
}

/** The guardian's level sample: per codex account its level · when it was taken (null = no sample) · optional credit facts. */
export interface VoiceSample {
  readonly levels: Readonly<Record<string, string>>;
  readonly at: string | null;
  readonly credits?: Readonly<Record<string, VoiceCreditAccount>>;
  /** grok weekly window (readCachedGrokQuota · cut = resource-facts caps.grokWeeklyExhaustedPercent · CEO 12-01 23:2x «grok 은 80% 이상
   *  못씁니다»): 'exhausted' = a grok step is skipped this turn (the next step answers) · absent / unknown = not skipped. */
  readonly grokQuota?: 'usable' | 'exhausted' | 'unknown';
}

export type VoiceStepSelection =
  | { readonly ok: true; readonly account: string | null }
  | { readonly ok: false; readonly skip: string };

const creditDenyLayers = new Set(['CEO', 'safety', 'OP', 'RES', 'GUARDIAN']);

function sampleFresh(cond: VoiceCondition, sample: VoiceSample, nowMs: number): string | null {
  if (!cond.fullAt || cond.maxAgeMin === null) return 'no subscription condition in the policy';
  if (!sample.at) return 'no guardian level sample';
  const age = (nowMs - Date.parse(sample.at)) / 60_000;
  if (!(age <= cond.maxAgeMin)) return `guardian sample ${Number.isFinite(age) ? Math.round(age) : '?'} min old (> ${cond.maxAgeMin})`;
  return null;
}

/** Pure: evaluate a route's pay condition and select the concrete account to pin (or why the step is skipped).
 *  - subscription_only: needs a fresh sample with an account under `fullAt` → pins that open subscription account.
 *  - credits (#41150 credits_first): needs a fresh sample with an account AT/ABOVE `fullAt` (so the server bills credits,
 *    never a subscription window), not denied by safety/CEO/OP/RES/GUARDIAN, above creditFloor and under dailyCreditBudget;
 *    ordered by earliest grant expiry, then highest remaining balance, then route account order.
 *  - null (unconditional): usable; pins first route account when codex. */
export function voiceStepSelect(step: VoiceRoute, cond: VoiceCondition, sample: VoiceSample, nowMs: number, levelOrder: readonly string[]): VoiceStepSelection {
  if (step.provider === 'grok' && sample.grokQuota === 'exhausted') return { ok: false, skip: 'grok weekly window at its cap' };
  if (step.pay === null) {
    return { ok: true, account: step.provider === 'openai-codex' ? (step.accounts[0] ?? null) : null };
  }
  const stale = sampleFresh(cond, sample, nowMs);
  if (stale) return { ok: false, skip: stale };
  const full = levelOrder.indexOf(cond.fullAt!);
  if (step.pay === 'subscription_only') {
    const open = step.accounts.filter(a => {
      const l = sample.levels[a];
      const idx = l !== undefined ? levelOrder.indexOf(l) : -1;
      return idx !== -1 && idx < full;
    });
    return open.length
      ? { ok: true, account: open[0]! }
      : { ok: false, skip: `subscription window full (${step.accounts.map(a => `${a} ${sample.levels[a] ?? '?'}`).join(' · ')})` };
  }
  // pay === 'credits': real credits_first eligibility (fail-closed: never spend a reopened subscription window or violate budget/floor).
  const skipped: string[] = [];
  const ok: Array<{ readonly account: string; readonly i: number; readonly expiry: string | null; readonly balance: number | null }> = [];
  step.accounts.forEach((account, i) => {
    const fact = sample.credits?.[account];
    const level = fact?.level ?? sample.levels[account];
    const idx = level !== undefined ? levelOrder.indexOf(level) : -1;
    if (idx === -1 || idx < full) {
      skipped.push(`${account}: window not full (${level ?? '?'})`);
      return;
    }
    if (fact) {
      if (fact.creditsDenied) { skipped.push(`${account}: credits denied`); return; }
      if (fact.creditFloor != null) {
        if (fact.creditBalance == null) { skipped.push(`${account}: no credit balance sample`); return; }
        if (fact.creditBalance <= fact.creditFloor) { skipped.push(`${account}: balance ${fact.creditBalance} <= floor ${fact.creditFloor}`); return; }
      }
      if (fact.dailyCreditBudget != null) {
        if (fact.creditSpentToday == null) { skipped.push(`${account}: no spent-today sample`); return; }
        if (fact.creditSpentToday >= fact.dailyCreditBudget) { skipped.push(`${account}: spent ${fact.creditSpentToday} >= daily budget ${fact.dailyCreditBudget}`); return; }
      }
      ok.push({ account, i, expiry: fact.expiry ?? null, balance: fact.creditBalance ?? null });
    } else {
      ok.push({ account, i, expiry: null, balance: null });
    }
  });
  if (!ok.length) return { ok: false, skip: `credits unavailable (${skipped.join(' · ') || 'no accounts'})` };
  ok.sort((x, y) => {
    const ex = x.expiry ?? '9999-99-99';
    const ey = y.expiry ?? '9999-99-99';
    if (ex !== ey) return ex < ey ? -1 : 1;
    const bx = x.balance ?? -1;
    const by = y.balance ?? -1;
    if (bx !== by) return by - bx;
    return x.i - y.i;
  });
  return { ok: true, account: ok[0]!.account };
}

/** Pure: why a step is skipped now (null = usable). subscription_only needs a fresh sample with at least one of the route's
 *  accounts under the full level; credits needs a fresh full-window account passing credit safety; no condition = fail closed. */
export function voiceStepSkip(step: VoiceRoute, cond: VoiceCondition, sample: VoiceSample, nowMs: number, levelOrder: readonly string[]): string | null {
  const sel = voiceStepSelect(step, cond, sample, nowMs, levelOrder);
  return sel.ok ? null : sel.skip;
}

/** Live guardian sample (llm-accounts decision · openai-codex accounts + credit eligibility & grant expiries). Never throws. */
export function liveVoiceSample(): VoiceSample {
  try {
    const { llmAccountDecision } = require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js');
    const d = llmAccountDecision('loop-voice');
    let expiries: Record<string, string> = {};
    try {
      const { loadLlmPolicy } = require('../policy/llm-policy.js') as typeof import('../policy/llm-policy.js');
      const { operatorDay } = require('../kit/authoring-llm/pay-ledger.js') as typeof import('../kit/authoring-llm/pay-ledger.js');
      const today = operatorDay(Date.now());
      for (const g of loadLlmPolicy().policy.credits.grants) {
        if (g.expires >= today && (!expiries[g.account] || g.expires < expiries[g.account]!)) expiries = { ...expiries, [g.account]: g.expires };
      }
    } catch { /* no grant dates — balance/pack order */ }
    const codexRows = d.accounts.filter(a => a.provider === 'openai-codex');
    const levels = Object.fromEntries(codexRows.map(a => [a.account, a.level]));
    const credits = Object.fromEntries(codexRows.map(a => [a.account, {
      level: a.level,
      creditsDenied: a.credits.claims.some(c => c.value === false && creditDenyLayers.has(c.layer)),
      creditFloor: a.creditFloor,
      creditBalance: a.creditBalance,
      dailyCreditBudget: a.dailyCreditBudget,
      creditSpentToday: a.creditSpentToday,
      expiry: expiries[a.account] ?? null,
    } satisfies VoiceCreditAccount]));
    let grokQuota: VoiceSample['grokQuota'] = 'unknown';
    try { grokQuota = (require('../oauth/codex-account-store.js') as typeof import('../oauth/codex-account-store.js')).readCachedGrokQuota(); } catch { /* unknown */ }
    return { levels, at: d.stateAt, credits, grokQuota };
  } catch { return { levels: {}, at: null }; }
}
