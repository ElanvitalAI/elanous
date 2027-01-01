// RESOURCE-FACTS defaults — the LAST resort. Every value here is used only when neither the world registry nor the
// policy file answers, and each use is logged («default used») so the guardian knows which fact it still has to own.
// This is the one place in src/ allowed to spell host / account / model names and expiry dates (resource-facts ratchet).
import type { Caps, HostFact, LlmRouting, ReviewPolicy } from './types.js';
import { catalogRouteModelId } from './llm-catalog.js';

/** Machine-wide clone admission book, shared by users of the same Mac. */
export const DEFAULT_CLONE_STORAGE = {
  places: '/Users/Shared/.elanous-clone-places/places.json',
};

type DefaultHost = Omit<HostFact, 'source' | 'note' | 'ncpu' | 'tags' | 'state' | 'guardian' | 'registryHealth'> & { ncpu?: number | null };

/** Host census 11-27 — the last-resort seed only (every use is logged «default used»). Office and cloud hosts alike are
 *  capacity hosts; whether one answers is the guardian's probe (host-availability.yaml), not this list (CLOUD-HQ-FORMAL). */
export const DEFAULT_HOSTS: readonly DefaultHost[] = [
  { host: 'minim5', roles: ['test', 'gate', 'review', 'hand'], paid: false, paidApproved: false, hq: false, health: 'unknown', priority: 1 },
  { host: 'msb1', roles: ['test', 'gate', 'review', 'hand'], paid: false, paidApproved: false, hq: false, health: 'unknown', priority: 3 },
  { host: 'minih', roles: ['test', 'gate', 'hand'], paid: false, paidApproved: false, hq: false, health: 'unknown', priority: 4 },
  // CLOUD-HQ-FORMAL (대표 12-03): no host is the HQ by default — the HQ is the lease holder ⊕ federation.yaml hq.authorityLocation
  // (src/hq/declaration.ts → resolveFacts hqHost). The old office HQ is a capacity host like the rest.
  { host: 'mshq', roles: ['hand'], paid: false, paidApproved: false, hq: false, health: 'unknown', priority: 9 },
  { host: 'aws1', roles: ['test', 'gate', 'burst'], paid: true, paidApproved: false, hq: false, health: 'unknown', priority: 10 },
  { host: 'aws2', roles: ['test', 'gate', 'burst'], paid: true, paidApproved: false, hq: false, health: 'unknown', priority: 11 },
  { host: 'gcp1', roles: ['test', 'gate', 'burst'], paid: true, paidApproved: false, hq: false, health: 'unknown', priority: 12 },
];

/** Measured warm worker limits; unlisted host/tier pairs have no capacity. */
export const DEFAULT_WARM_POOL_QUOTAS: Readonly<Record<string, Readonly<Partial<Record<'lite' | 'standard', number>>>>> = {
  'msb1': { standard: 16 }, 'minih': { standard: 4 }, 'elangram-wsl': { standard: 5 },
  'elanainuc-wsl': { standard: 5 }, 'gcp1': { standard: 2 }, 'aws1': { standard: 2 },
  'aws2': { standard: 2 },
};

/** CEO 11-11 16:4x: Terra first · grok after 2 overload failures on the same head · grok not at ≥70 % · never GLM.
 *  CEO 11-27 10:0x: Claude ACP when healthy · 11-27 (OP «unblock today»): grok at once when every Terra route is unavailable. */
export const DEFAULT_REVIEW: ReviewPolicy = {
  primary: 'terra', fallback: 'grok', fallbackAfterFailures: 2, fallbackMaxUsedPercent: 70, forbidden: ['glm'],
  also: ['claude', 'gemini'], fallbackWhenPrimaryUnavailable: true,
};

/** LLM-ROUTE-BY-GUARDIAN routes × uses (CEO 11-27 10:0x «정책 문제 · 고정값이 문제»). Review is derived from DEFAULT_REVIEW.
 *  Route order matters only for review (primary family routes in this order). */
export const DEFAULT_LLM: LlmRouting = {
  alarmTo: 'OP',
  routes: {
    'terra-third': { provider: 'codex', accounts: ['third'], engine: 'terra', model: 'gpt-6.1-terra', cost: 'subscription', env: { ELANOUS_CODEX_ACCOUNT: 'third' }, owner: 'GUARDIAN' },
    'terra-team': { provider: 'codex', accounts: ['team'], engine: 'terra', model: 'gpt-6.1-terra', cost: 'subscription', env: { ELANOUS_CODEX_ACCOUNT: 'team' }, owner: 'GUARDIAN' },
    'terra-default': { provider: 'codex', accounts: ['default'], engine: 'terra', model: 'gpt-6.1-terra', cost: 'subscription', owner: 'GUARDIAN' },
    // BRAIN-GRADES (대표 12-03 «sol 이 더 높은 지능»): the apex judge grade's first step (uses.yaml loop-voice.grades.apex) — codex sol (tier best)
    'sol-default': { provider: 'codex', accounts: ['default'], engine: 'sol', model: 'gpt-6.1-sol', cost: 'subscription', owner: 'GUARDIAN' },
    'luna-default': { provider: 'codex', accounts: ['default'], engine: 'luna', model: 'gpt-6-luna', cost: 'subscription', owner: 'GUARDIAN' },
    'luna-team': { provider: 'codex', accounts: ['team'], engine: 'luna', model: 'gpt-6-luna', cost: 'subscription', env: { ELANOUS_CODEX_ACCOUNT: 'team' }, owner: 'GUARDIAN' },
    'luna-third': { provider: 'codex', accounts: ['third'], engine: 'luna', model: 'gpt-6-luna', cost: 'subscription', env: { ELANOUS_CODEX_ACCOUNT: 'third' }, owner: 'GUARDIAN' },
    'claude-acp': { provider: 'claude', accounts: ['default'], engine: 'claude-acp', model: 'opus', cost: 'subscription', owner: 'OP' },
    // Gemini over agy acp (Antigravity CLI · personal login · the GEMINI quota group) — the ACP model is always explicit.
    // NEON-TO-HYDROGEN (대표 12-02 09:4x «모두 hydrogen 으로 · neon 이 토큰을 너무 많이 씀»): agy review / hand model = hydrogen.
    'gemini-acp': { provider: 'agy', accounts: ['default'], engine: 'gemini-acp', model: 'gemini-4-hydrogen-high', cost: 'subscription', owner: 'OP' },
    // REVIEW-AGY-NEON (대표 12-10 08:5x «리뷰는 neon medium · 구현은 hydrogen medium»): the review mix's agy reviewer (uses.yaml
    // review.reviewers.gemini-acp.engine) — hands and loop voices keep gemini-acp (hydrogen).
    // The model id lives only in graphs/policies/llm/catalog.yaml (route gemini-neon-acp) — read lazily (LLM-CATALOG-ONE).
    'gemini-neon-acp': { provider: 'agy', accounts: ['default'], engine: 'gemini-neon-acp', get model() { return catalogRouteModelId('gemini-neon-acp'); }, cost: 'subscription', owner: 'OP' },
    // REVIEW-AGY-CLAUDE (대표 12-17 02:2x «agy 안에서도 neon 과 claude 둘 다 허용»): the review mix's agy-claude reviewer — the agy login's
    // CLAUDE quota group (catalog slot review.agy-claude · the model id lives only in catalog.yaml).
    'agy-claude-acp': { provider: 'agy', accounts: ['default'], engine: 'agy-claude-acp', get model() { return catalogRouteModelId('review.agy-claude'); }, cost: 'subscription', owner: 'OP' },
    'grok': { provider: 'grok', accounts: ['default'], engine: 'grok', model: 'grok-4.7', cost: 'subscription', owner: 'GUARDIAN' },
    'glm-plan': { provider: 'zai', accounts: ['plan-5h', 'plan-week'], engine: 'glm', get model() { return catalogRouteModelId('glm-plan'); }, cost: 'subscription', owner: 'GUARDIAN' },
    'glm-openrouter': { provider: 'openrouter', accounts: ['default'], engine: 'glm', get model() { return catalogRouteModelId('glm-openrouter'); }, cost: 'credits', owner: 'GUARDIAN' },
    // LOOP-VOICE-GRADES (대표 12-01 11:5x): the top loop-voice grade's third step — OpenRouter credits ($3/$15 per M · checked by OP).
    'gemini-openrouter': { provider: 'openrouter', accounts: ['default'], engine: 'gemini', model: 'google/gemini-4-hydrogen', cost: 'credits', owner: 'GUARDIAN' },
    // LLM-COST-DOWN (CEO 12-01 23:1x «glm 구독과 grok 구독 그리고 luna openrouter 로 분산»): the base loop-voice grade's first step.
    'luna-openrouter': { provider: 'openrouter', accounts: ['default'], engine: 'luna', model: 'openai/gpt-6-luna', cost: 'credits', owner: 'GUARDIAN' },
  },
  uses: {
    'compaction': { order: ['glm-plan', 'glm-openrouter', 'luna-default', 'luna-team', 'luna-third', 'terra-default'], pick: 'cheapest' },
    'capsule': { order: ['luna-default', 'luna-team', 'luna-third', 'glm-plan', 'glm-openrouter', 'terra-default'] },
    'hand-hard': { order: ['terra-default', 'terra-team', 'terra-third', 'luna-default', 'glm-plan', 'glm-openrouter'] },
    'hand-medium': { order: ['luna-default', 'luna-team', 'luna-third', 'glm-plan', 'glm-openrouter', 'terra-default'] },
    'hand-easy': { order: ['glm-plan', 'glm-openrouter', 'luna-default', 'luna-team', 'luna-third'] },
    'voice': { order: ['luna-default', 'luna-team', 'glm-plan', 'glm-openrouter'] },
    'ta': { order: ['terra-default', 'terra-team', 'terra-third', 'luna-default', 'glm-plan', 'glm-openrouter'] },
  },
};
export const DEFAULT_CAPS: Caps = {
  accountCap: 0.95,
  fuelLow: 0.9,
  grokWeeklyExhaustedPercent: 80, // CEO 12-01 23:2x «grok 은 80% 이상 못씁니다» (accounts.yaml grok weekly_cap_percent 80)
  claudeSwitchPercent: 85,
  codexDefaultCapPercent: 95,
};

export const DEFAULT_ACCOUNT_NAMES: Readonly<Record<string, readonly string[]>> = {
  'openai-codex': ['team', 'third', 'fourth', 'default'],
};

/** CODEX-CLI-BODY-ACCOUNT-HOME (P0 12-13): the CODEX_HOME a host's own login of each named codex account lives in, used only
 *  when llm/accounts.yaml ⊕ this host's overlay (<state>/resource-facts/llm-accounts.yaml `homes`) declare none (logged
 *  «default used»). default = the CLI's own ~/.codex. Each host logs in itself — never a copied token. */
export const DEFAULT_CODEX_ACCOUNT_HOMES: Readonly<Record<string, readonly string[]>> = {
  team: ['~/.codex-new'],
  third: ['~/.codex-third'],
};

/** Named expiries. `review-auto-chain` = the OP review auto-chain window (was END=2026-11-21 in the script). */
export const DEFAULT_EXPIRIES: Readonly<Record<string, string>> = {
  'review-auto-chain': '2026-11-21T23:59:59+09:00',
  'harness-legacy-idle-event-wake': '2026-12-10',
  'harness-legacy-progress-frame': '2026-12-10',
  'failure-inbox-leaving-tests': '2027-01-08T00:00:00+09:00',
};

/** Release docs build host (`deploy-pages --remote <h>`) when release.graph.pagesHost is unset — the seed, not a consumer literal. */
export const DEFAULT_RELEASE_PAGES_HOST = 'minim5';

/** tsc-timeout re-run order (land.graph.retryHosts default). Empty = derive from hostsFor('tsc'). */
export const DEFAULT_RETRY_HOSTS: readonly string[] = [];

/** Seat loop `harness say --pod-pool` default (loops.seat.podPool absent) — registry seed, not a consumer literal. */
export const DEFAULT_SEAT_POD_POOL = 'pool-msb1@msb1:8';

/** The ops seat-state folder under the home directory (moved crontab lines' `{seatState}` · `$ELANOUS_SEAT_STATE` overrides). */
export const DEFAULT_SEAT_STATE_SEGMENTS: readonly string[] = ['elanous-hq', 'seat-state'];

/** A host's HQ bare repository under its home (the `eln hq seat` layout · src/hq/seats.ts) — the fleet checkout is a worktree of it. */
export const DEFAULT_HQ_REPO_SEGMENTS: readonly string[] = [DEFAULT_SEAT_STATE_SEGMENTS[0]!, 'repo.git'];

/** Last-resort protected-host lease fallback (relocated from src/guardian/host-lease-policy.ts into resource-facts defaults). */
export function defaultHostLeaseFallback(): {
  readonly alternatives: readonly ['mshq', 'minih', 'aws1'];
  readonly rules: ReadonlyArray<{
    readonly host: string;
    readonly matchKey: 'consumer' | 'purpose';
    readonly matchValue: string;
    readonly denyReason: 'exclusive-lease-conflict' | 'host-purpose-restricted';
  }>;
} {
  return {
    alternatives: ['mshq', 'minih', 'aws1'] as const,
    rules: [
      { host: 'gcp1', matchKey: 'consumer', matchValue: 'TSC-DIET', denyReason: 'exclusive-lease-conflict' },
      { host: 'msb1', matchKey: 'purpose', matchValue: 'release-cut-gate', denyReason: 'host-purpose-restricted' },
    ],
  };
}

/** Percent of a subscription that must be left when the doors open for an evening with guests (`eln guests check`). About 60 guests with three wishes each
 *  are some 500 short questions; how many percent that is depends on the plan and was not measured on 12-31, so this is a careful line. */
export const GUEST_EVENING_NEEDS = { session: 40, weekly: 10, monthly: 10 } as const;
