// ACP-FALLBACK-SUBSCRIPTION (대표 12-03 13:2x approved · matrix row 14) — where a turn goes when its subscription brain is out.
//
// S: an `agy:`/`claude:` turn was pinned: its quota / login / crash error ended the turn (ACP-LLM-PR3-TUI-ROUTE), because
//    the only fallback the router knew was `llm.fallbackChain`, which may name paid metered APIs.
// C: 대표 wants the four subscription brains (claude ACP · agy ACP · codex subscription · grok subscription) rotated when one
//    runs out — but never a silent move to a paid API.
// A: one ordered list of LLM route ids in graphs/policies/llm/uses.yaml `subscription_fallback.order`. Every step must be a
//    route whose cost is `subscription` (lint · and checked again here, so a hand-edited policy cannot leak to credits).
//    An empty list = the old pinned behaviour. The router (llm.ts explainFallbackCandidates) walks these steps after an
//    ACP failure, skipping a step whose provider is not on a subscription login right now (codex / grok on an API key).
// ONE reader of `subscription_fallback`: this file (router · tool-less turns · onboarding brain pick).
import type { LlmRouteFact } from '../../kit/resource-facts/types.js';

/** The router's provider name for a step (`acp:claude` · `acp:agy` · `openai-codex` · `grok`). */
export type SubscriptionFallbackProviderName = 'acp:claude' | 'acp:agy' | 'openai-codex' | 'grok' | 'glm';

export interface SubscriptionFallbackStep {
  /** the LLM route id as written in the policy */
  readonly route: string;
  readonly provider: SubscriptionFallbackProviderName;
  /** the model the step asks for: an ACP model ref (`claude:opus`) for an ACP step, else the route's model id */
  readonly model: string;
}

export interface SubscriptionFallbackPlan {
  readonly steps: readonly SubscriptionFallbackStep[];
  /** policy steps that cannot be a subscription step, with why (shown by lint and by the router's skip log) */
  readonly rejected: ReadonlyArray<{ readonly route: string; readonly reason: 'unknown-route' | 'not-subscription' | 'unsupported-provider' }>;
}

const PROVIDER_OF_ROUTE: Readonly<Record<string, SubscriptionFallbackProviderName>> = {
  // 12-03 18:1x: the Z.ai GLM Coding Plan is the fifth subscription (after the four) — its plan key is not metered.
  claude: 'acp:claude', agy: 'acp:agy', codex: 'openai-codex', grok: 'grok', zai: 'glm',
};

/** Pure: the policy list ⊕ the LLM routes → the steps the router may take. */
/** The route facts this plan reads (resource-facts LlmRouteFact, or the lint input's looser shape). */
export type SubscriptionFallbackRoute = Pick<LlmRouteFact, 'provider' | 'model'> & { readonly cost: string };

export function planSubscriptionFallback(order: readonly unknown[], routes: Readonly<Record<string, SubscriptionFallbackRoute>>): SubscriptionFallbackPlan {
  const steps: SubscriptionFallbackStep[] = [];
  const rejected: Array<SubscriptionFallbackPlan['rejected'][number]> = [];
  const seen = new Set<string>();
  for (const raw of order) {
    const route = String(raw).replace(/^route:/, '');
    const fact = routes[route];
    if (!fact) { rejected.push({ route, reason: 'unknown-route' }); continue; }
    if (fact.cost !== 'subscription') { rejected.push({ route, reason: 'not-subscription' }); continue; }
    const provider = PROVIDER_OF_ROUTE[fact.provider];
    if (!provider) { rejected.push({ route, reason: 'unsupported-provider' }); continue; }
    if (seen.has(provider)) continue; // one step per provider: the router switches providers, not accounts
    seen.add(provider);
    const model = provider.startsWith('acp:') ? `${fact.provider}:${fact.model}` : fact.model;
    steps.push({ route, provider, model });
  }
  return { steps, rejected };
}

/** The `subscription_fallback.order` list of a parsed uses.yaml (absent / not a list = empty = pinned). */
export function subscriptionFallbackOrderOf(uses: Readonly<Record<string, unknown>> | null | undefined): readonly unknown[] {
  const row = uses?.subscription_fallback;
  if (!row || typeof row !== 'object') return [];
  const order = (row as Record<string, unknown>).order;
  return Array.isArray(order) ? order : [];
}

/** The live plan (policy pack ⊕ resource-facts routes). Unreadable policy = no steps (pinned) — said once in the log. */
export function liveSubscriptionFallback(): SubscriptionFallbackPlan {
  try {
    const { loadLlmPack } = require('../../kit/resource-facts/llm-pack.js') as typeof import('../../kit/resource-facts/llm-pack.js');
    const { resourceFacts } = require('../../kit/resource-facts/facts.js') as typeof import('../../kit/resource-facts/facts.js');
    const order = subscriptionFallbackOrderOf(loadLlmPack().raw?.uses);
    if (!order.length) return { steps: [], rejected: [] };
    return planSubscriptionFallback(order, resourceFacts().llm.routes);
  } catch (err) {
    const { debug } = require('../../debug/log.js') as typeof import('../../debug/log.js');
    debug.log('llm.router', 'subscription-fallback-unreadable', { message: err instanceof Error ? err.message : String(err) }, { level: 'warn' });
    return { steps: [], rejected: [] };
  }
}

// ACP-FALLBACK-TOOLLESS — onboarding reads the SAME list. `elanous llm detect --probe --apply` orders what it found by this
// ladder: signed-in subscriptions first in policy order (codex → claude → agy → grok as shipped), then everything else in
// its own order. A paid API key never ranks ahead of a signed-in subscription (대표 12-03).

/** A login the onboarding detector found (src/llm/provider-detect.ts DetectedProvider, the fields read here). */
export interface DetectedLoginRow {
  readonly provider: string;
  readonly auth: string;
  readonly agent?: { readonly method?: string | undefined } | undefined;
}

/** The ladder provider a detected login is a subscription of · null = not a subscription (an API key, local, unknown). */
export function subscriptionProviderOfLogin(row: DetectedLoginRow): SubscriptionFallbackProviderName | null {
  if (row.auth === 'agent-cli') {
    if (row.provider === 'claude-code') return row.agent?.method === 'api_key' ? null : 'acp:claude';
    if (row.provider === 'antigravity') return 'acp:agy';
    return null;
  }
  if (row.auth !== 'oauth') return null;
  if (row.provider === 'openai-codex') return 'openai-codex';
  if (row.provider === 'grok') return 'grok';
  return null;
}

/** Sort key: a subscription login = its ladder index (a subscription the policy does not list = right after the listed
 *  ones) · anything else = after every subscription. */
export function subscriptionLoginRank(row: DetectedLoginRow, plan: Pick<SubscriptionFallbackPlan, 'steps'>): number {
  const provider = subscriptionProviderOfLogin(row);
  if (!provider) return plan.steps.length + 1;
  const at = plan.steps.findIndex((s) => s.provider === provider);
  return at < 0 ? plan.steps.length : at;
}

/** Rows ordered subscription-first by the ladder; within a class the incoming order is kept. */
export function orderLoginsSubscriptionFirst<T extends DetectedLoginRow>(rows: readonly T[], plan: Pick<SubscriptionFallbackPlan, 'steps'>): T[] {
  return rows.map((row, i) => ({ row, i, k: subscriptionLoginRank(row, plan) }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.row);
}
