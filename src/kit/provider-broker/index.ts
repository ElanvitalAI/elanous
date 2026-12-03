/**
 * Shared provider-selection policy for configured execution rounds.
 *
 * Every TA round (implement · rework · recovery · review · repair) asks this one function which provider to use:
 * the round's allowed list ∩ usable now (credential · subscription use under its cap · not a credits-forbidden account ·
 * not rate-limited). Today each round decides alone, and the Pod review/recovery list is hardcoded to codex — at 100 %
 * codex the recovery round had zero providers (TA-LIVE-ISSUES ELN :14 · TA2 :25). Pure: callers pass the usage facts.
 */

export const TA_ROUNDS = ['implement', 'rework', 'recovery', 'review', 'repair'] as const;
export type TaRound = string;

/** What the caller measured about one provider, right now. */
export interface ProviderUsageFact {
  readonly provider: string;
  readonly credential: boolean;
  /** Subscription use in % (window or week); null = not measured. */
  readonly usedPct: number | null;
  /** Refuse at or above this %. */
  readonly capPct: number;
  /** Using it would spend paid credits on an account where that is forbidden (ELN :18). */
  readonly creditsForbidden?: boolean;
  /** 429 / exhausted until this time (ms); past it the provider is usable again. */
  readonly limitedUntil?: number;
}

export type BrokerSkipWhy =
  | 'not-allowed'
  | 'no-fact'
  | 'no-credential'
  | 'credits-forbidden'
  | 'rate-limited'
  | 'quota-threshold'
  | 'quota-unmeasured';

export interface BrokerSkip {
  readonly provider: string;
  readonly why: BrokerSkipWhy;
  readonly until?: number;
}

export interface BrokerInput {
  readonly round: TaRound;
  /** Preference order for this round (config `taskAgent.roundProviders.<round>`). */
  readonly allowed: readonly string[];
  readonly facts: readonly ProviderUsageFact[];
  readonly now: number;
  /** Unmeasured use: 'usable' (rework today · rework-child-provider.ts:20) or 'skip' (review today). Default 'skip'. */
  readonly unmeasured?: 'usable' | 'skip';
}

export type BrokerDecision =
  | { readonly kind: 'use'; readonly provider: string; readonly skipped: readonly BrokerSkip[] }
  /** Every allowed provider is only waiting out a known limit: retry once at `at`, never poll. */
  | { readonly kind: 'wait-reset'; readonly at: number; readonly skipped: readonly BrokerSkip[] }
  /** The card goes `blocked` with this exact reason — never left as `launched`. */
  | { readonly kind: 'none'; readonly reason: `no-usable-provider:${TaRound}`; readonly skipped: readonly BrokerSkip[] };

function skipOf(fact: ProviderUsageFact | undefined, provider: string, input: BrokerInput): BrokerSkip | null {
  if (!fact) return { provider, why: 'no-fact' };
  if (!fact.credential) return { provider, why: 'no-credential' };
  if (fact.creditsForbidden === true) return { provider, why: 'credits-forbidden' };
  if (fact.limitedUntil !== undefined && fact.limitedUntil > input.now) return { provider, why: 'rate-limited', until: fact.limitedUntil };
  if (fact.usedPct === null) return (input.unmeasured ?? 'skip') === 'usable' ? null : { provider, why: 'quota-unmeasured' };
  if (fact.usedPct >= fact.capPct) return { provider, why: 'quota-threshold' };
  return null;
}

export function brokerProvider(input: BrokerInput): BrokerDecision {
  const skipped: BrokerSkip[] = [];
  const allowed = [...new Set(input.allowed)];
  const allowedSet = new Set(allowed);
  for (const fact of input.facts) {
    if (!allowedSet.has(fact.provider)) skipped.push({ provider: fact.provider, why: 'not-allowed' });
  }
  for (const provider of allowed) {
    const skip = skipOf(input.facts.find((fact) => fact.provider === provider), provider, input);
    if (!skip) return { kind: 'use', provider, skipped };
    skipped.push(skip);
  }
  const allowedSkips = skipped.filter((skip) => allowedSet.has(skip.provider));
  if (allowedSkips.length > 0 && allowedSkips.every((skip) => skip.why === 'rate-limited')) {
    return { kind: 'wait-reset', at: Math.min(...allowedSkips.map((skip) => skip.until!)), skipped };
  }
  return { kind: 'none', reason: `no-usable-provider:${input.round}`, skipped };
}

/** One line for the card and the log: `recovery: codex=quota-threshold grok=quota-threshold openrouter=not-allowed`. */
export function brokerSkipLine(round: TaRound, skipped: readonly BrokerSkip[]): string {
  return `${round}: ${skipped.map((skip) => `${skip.provider}=${skip.why}`).join(' ') || 'none-skipped'}`;
}
