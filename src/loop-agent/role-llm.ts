import { tickTimeoutMs, TickBudgetExpired } from '../kit/tick-clock/index.js';
// kit/loop-shell · role-llm (PLATFORM-KITS-DUPLICATION-MAP-1127 §1-1): ONE role LLM for every loop agent voice.
// Before: judge-butler `configuredVoiceLlm` and loop-agent `configuredRoleLlm` were letter-for-letter copies that called
// `provider.chat` directly — outside streamLLM, so outside the usage records and the spend-policy junction. Now both (and the
// guardian, which imports the butler's) go through `streamLLM` with the resolved provider/model, a usage role and a usage site
// (`loop-agent:<id>`), so a loop voice turn is a recorded LLM call like any other. The spend gate decides for explicit
// providers by its own rule (streamLLM · liveSpendEligible) — this module does not keep a second copy of that rule.
// SUPERVISOR-CORRECTION-JOURNAL (CEO «기억·캐릭터가 있어서 대화 가능한 시점은?»): after the configured role, the voice walks the
// router-tier ladder of graphs/policies/loop-agent-journal.yaml `voice.fallback` (provider × tier → model via the tier map ·
// no fixed model). A candidate that throws or streams nothing is skipped for EXHAUSTED_COOLDOWN_MS (an exhausted provider);
// when every candidate fails the last error surfaces and the agent folds to its journal ⊕ memory.
import { debug } from '../debug/log.js';
import { refusedByHeadquarters } from '../oauth/headquarters-refusal.js';
import { paysCredits } from '../kit/resource-facts/paid-provider.js';
import { passedOverLine } from '../session-runtime/retry-policy.js';
import { withCodexAccountOverride } from '../oauth/codex-account-override.js';
import { liveVoiceSample, voiceStepSelect, type VoiceSample } from './role-voice-selection.js';
export { liveVoiceSample, voiceStepSelect, voiceStepSkip } from './role-voice-selection.js';
export type { VoiceCreditAccount, VoiceSample, VoiceStepSelection } from './role-voice-selection.js';
import {
  createClaudeAcpVoiceProvider,
  isClaudeAcpVoiceProvider,
  isClaudeAcpVoiceProviderName,
  runClaudeAcpVoiceTurn,
  type ClaudeAcpVoiceDeps,
} from './voice-claude-acp.js';

/** DSP-VOICE-REFUSAL-LOOP: `exclude` = `provider/model` ids not to ask this turn (the runtime's one retry after a refusal asks the
 *  next model of the chain, never the one that refused). Absent = every candidate. */
export interface VoiceCompleteOpts { readonly exclude?: readonly string[] }
export interface VoiceLlm { complete(system: string, user: string, opts?: VoiceCompleteOpts): Promise<{ text: string; model: string; trail?: readonly string[] }> }

export interface RoleLlmDeps {
  /** role → {provider, model} (user-config resolveRoleLlm) · null = no LLM configured for the role */
  resolve(role: string): { provider: string; model: string } | null;
  /** the provider object for that name/model (llm.ts getProviderForConfig) · null = unavailable */
  provider(name: string, model: string): unknown | null;
  /** streamLLM (llm.ts) */
  stream(messages: Array<{ role: 'system' | 'user'; content: string }>, opts: Record<string, unknown>): Promise<string>;
  /** Router-tier fallbacks after the role's own choice ({provider, model} resolved from the tier map) · omitted = none. */
  fallbacks?(role: string): ReadonlyArray<{ provider: string; model: string }>;
}

/** provider/model pairs that threw or streamed nothing — not asked again until their cooldown ends.
 *  ELAN-BRAIN-ROUTE-COOLDOWN (대표 12-03 «엘란이 매우 지능적이 되어야»): this was a process-lifetime Set — one transient failure
 *  (a timeout, an ACP spawn hiccup) at 09:1xZ pinned every Elan brain in the long-lived nexus to the 4th route (agy gemini) for
 *  the rest of the day although codex sat at 0–1%. A failure now parks the step for uses.yaml loop-voice
 *  `failed_step_cooldown_min`, then the grade's own order (sol → terra → claude → gemini → grok) is tried again. No value in the
 *  pack = parked for the process (the old behaviour · never invented). */
const exhaustedUntil = new Map<string, number>();
const cooldownMs = (policy?: LoopVoicePolicy): number => {
  const m = (policy ?? loopVoicePolicy()).failedStepCooldownMin;
  return typeof m === 'number' && m > 0 ? m * 60_000 : Number.POSITIVE_INFINITY;
};
/** A parked Codex step would let the next turn begin on the paid step behind it: after this refusal nothing is parked and no paid step is asked. */
const NOT_PAID_FOR = 'not asked: headquarters could not confirm itself, and that never starts a paid brain';
const exhausted = {
  has: (key: string, nowMs = Date.now()): boolean => {
    const until = exhaustedUntil.get(key);
    if (until === undefined) return false;
    if (nowMs < until) return true;
    exhaustedUntil.delete(key);
    return false;
  },
  add: (key: string, nowMs = Date.now(), policy?: LoopVoicePolicy): void => { exhaustedUntil.set(key, nowMs + cooldownMs(policy)); },
};
export const resetExhaustedVoiceProviders = (): void => exhaustedUntil.clear();
/** Observation: the steps parked now (key → ISO until) — `eln elan status` shows them. */
export const exhaustedVoiceProviders = (nowMs = Date.now()): Record<string, string> =>
  Object.fromEntries([...exhaustedUntil].filter(([, u]) => u > nowMs).map(([k, u]) => [k, Number.isFinite(u) ? new Date(u).toISOString() : 'process end']));

export function liveRoleLlmDeps(claudeAcpDeps?: ClaudeAcpVoiceDeps): RoleLlmDeps {
  return {
    resolve(role) {
      const uc = require('../user-config.js') as typeof import('../user-config.js');
      const r = uc.resolveRoleLlm(role as Parameters<typeof uc.resolveRoleLlm>[0], { config: uc.getUserConfig() });
      return r?.provider && r.model ? { provider: r.provider, model: r.model } : null;
    },
    provider(name, model) {
      if (isClaudeAcpVoiceProviderName(name)) return createClaudeAcpVoiceProvider(model, claudeAcpDeps);
      // ACP-PARITY-MODEL-REFS: provider `agy` (route `gemini-acp`) names the Antigravity subscription — the same ACP route as `agy:<model>`.
      if (name === 'agy') {
        const { acpLlmProviderForModel } = require('../llm/acp-llm/route.js') as typeof import('../llm/acp-llm/route.js');
        const p = acpLlmProviderForModel(model.startsWith('agy:') ? model : `agy:${model}`);
        return p && p.available() ? p : null;
      }
      const uc = require('../user-config.js') as typeof import('../user-config.js');
      const cfg = uc.getUserConfig();
      const { getProviderForConfig } = require('../llm.js') as typeof import('../llm.js');
      const { llmConfigFor } = require('../llm/provider-credentials.js') as typeof import('../llm/provider-credentials.js');
      const p = getProviderForConfig({ ...cfg, llm: llmConfigFor(cfg.llm, name, model) } as typeof cfg, model);
      return p.available() ? p : null;
    },
    async stream(messages, opts) {
      if (isClaudeAcpVoiceProvider(opts.provider)) {
        return runClaudeAcpVoiceTurn(messages, {
          model: typeof opts.model === 'string' && opts.model.trim() ? opts.model : opts.provider.model,
          ...(typeof opts.timeoutMs === 'number' ? { timeoutMs: opts.timeoutMs } : {}),
          ...(opts.signal instanceof AbortSignal ? { signal: opts.signal } : {}),
          ...(typeof opts.usageSite === 'string' ? { site: opts.usageSite } : {}),
          ...(opts.usageSite === 'grid:reader' ? { noTools: true } : {}),
          ...(typeof opts.onAnswer === 'function' ? { onAnswer: opts.onAnswer as (provider: string, model: string, sessionId: string) => void } : {}),
        }, claudeAcpDeps);
      }
      const { streamLLM } = require('../llm.js') as typeof import('../llm.js');
      return streamLLM(messages as Parameters<typeof streamLLM>[0], () => {}, opts as Parameters<typeof streamLLM>[2]);
    },
    fallbacks() {
      const { readJournalPolicy } = require('./journal.js') as typeof import('./journal.js');
      const { lookupLlmTierSpec } = require('../model-tier/llm-tier-map.js') as typeof import('../model-tier/llm-tier-map.js');
      return readJournalPolicy().voiceFallback.flatMap(f => {
        try { return [{ provider: f.provider, model: lookupLlmTierSpec(f.provider as Parameters<typeof lookupLlmTierSpec>[0], f.tier as Parameters<typeof lookupLlmTierSpec>[1]).model }]; } catch { return []; }
      });
    },
  };
}

/** The voice LLM of `role` for one loop agent (`site` = usage site, e.g. `loop-agent:judge-butler`) · null = none configured. */
export function roleLlm(role: string, opts: { maxTokens?: number; site: string; timeoutMs?: number }, deps: RoleLlmDeps = liveRoleLlmDeps()): VoiceLlm | null {
  try {
    const r = deps.resolve(role);
    if (!r) return null;
    const seen = new Set<string>();
    const ladder = [r, ...(deps.fallbacks?.(role) ?? [])].filter(c => { const k = `${c.provider}/${c.model}`; if (seen.has(k)) return false; seen.add(k); return true; });
    // With only a class code every step of the ladder is the same relay and model: it is asked once, so a refusal (credit used up) ends it.
    let relays = 0;
    const live = ladder.flatMap(c => { try { const p = deps.provider(c.provider, c.model); return p && !((p as { classRelay?: true }).classRelay && relays++) ? [{ ...c, p }] : []; } catch { return []; } });
    if (!live.length) return null;
    return {
      async complete(system, user, copts) {
        let last: unknown = null, noPay = false;
        const ex = new Set(copts?.exclude ?? []);
        const asked = live.filter(c => !ex.has(`${c.provider}/${c.model}`));
        if (!asked.length) throw new Error(`role ${role}: every candidate excluded (${[...ex].join(', ')})`);
        const fresh = asked.filter(c => !exhausted.has(`${c.provider}/${c.model}`));
        // VOICE-TURN-BUDGET: opts.timeoutMs is the WHOLE turn's budget, not per candidate — a stalled endpoint chain
        // can never burn candidates × 120s past a one-shot tick's recipe budget (MEMORY-STEWARD-NEVER-RAN: the 180s
        // trigger timeout killed every hourly tick while the voice ladder idled on unanswering endpoints, and the
        // recipes.yaml >/dev/null hid it). Each candidate gets the remaining time (10s floor); when the budget is spent
        // the ladder stops and surfaces the last error (fail-soft up the caller's catch). No opts.timeoutMs → the old
        // per-candidate 120s (interactive voices unchanged).
        const cap = tickTimeoutMs(opts.timeoutMs ?? Infinity);
        if (cap <= 0) throw new TickBudgetExpired();
        const deadline = Number.isFinite(cap) ? Date.now() + cap : null;
        const passed = asked.filter(c => !fresh.includes(c)).map(c => `${c.provider}/${c.model}: parked after a failure`);
        for (const c of fresh.length ? fresh : asked) {
          if (noPay && paysCredits(c.provider)) { passed.push(`${c.provider}/${c.model}: ${NOT_PAID_FOR}`); continue; }
          const remaining = deadline ? deadline - Date.now() : null;
          if (deadline && remaining !== null && remaining <= 1_000 && last !== null) break;
          try {
            const timeoutMs = tickTimeoutMs(deadline && remaining !== null ? Math.max(1_000, remaining) : 120_000);
          if (timeoutMs <= 0) throw new TickBudgetExpired();
            const text = await deps.stream([{ role: 'system', content: system }, { role: 'user', content: user }],
              { provider: c.p, model: c.model, maxTokens: opts.maxTokens ?? 900, timeoutMs, signal: AbortSignal.timeout(timeoutMs), usageRole: 'coordinator', usageSite: opts.site,
                ...(passed.length ? { llmCallPassedOver: passedOverLine(passed) } : {}) });
            if (!text.trim()) throw new Error(`${c.provider}/${c.model}: empty stream`);
            return { text, model: `${c.provider}/${c.model}` };
          } catch (e) { last = e; noPay ||= refusedByHeadquarters(e); passed.push(`${c.provider}/${c.model}: failed ${String(e instanceof Error ? e.message : e).slice(0, 120)}`); if (live.length > 1 && !refusedByHeadquarters(e)) exhausted.add(`${c.provider}/${c.model}`); }
        }
        throw last instanceof Error ? last : new Error(String(last));
      },
    };
  } catch { return null; }
}

// LOOP-VOICE-MODEL (CEO 12-01 11:4x «루프 에이전트들의 지능은 지정 가능한가» ⊕ 11:5x 등급 ⊕ 12:0x «codex 구독이 없을 때에만 · 다 정책으로
// YAML 로»): the voice's steps are policy — graphs/policies/llm/uses.yaml loop-voice (primary ⊕ fallback · grades · agents ·
// conditions) — and one agent may override them with agent.yaml `voice.model: <grade | route id>`. A step may carry a pay
// condition (`{ route, pay }`): subscription_only = only while the route's codex accounts are under the policy's full level on a
// fresh guardian sample (else the step is skipped) · credits = the same route on paid credits. Resolved here, once, for every loop
// agent (no per-agent TS · no model or condition constant in code).
export const VOICE_PAYS = ['subscription_only', 'credits'] as const;
export type VoicePay = typeof VOICE_PAYS[number];
export interface VoiceRoute { readonly id: string; readonly provider: string; readonly model: string; readonly pay: VoicePay | null; readonly accounts: readonly string[] }
type RouteTable = Readonly<Record<string, { provider: string; model: string; accounts?: readonly string[]; cost?: string }>>;

/** A step token: `route:<id>` or `route:<id>@<pay>` (the YAML object `{ route, pay }` normalised). */
export function voiceStepToken(step: unknown): string | null {
  if (typeof step === 'string') return step.trim() || null;
  if (step && typeof step === 'object') {
    const o = step as { route?: unknown; pay?: unknown };
    if (typeof o.route !== 'string' || !o.route.trim()) return null;
    const route = o.route.trim().startsWith('route:') ? o.route.trim() : `route:${o.route.trim()}`;
    return typeof o.pay === 'string' && o.pay.trim() ? `${route}@${o.pay.trim()}` : route;
  }
  return null;
}

/** Pure: the voice route chain — the agent's `voice.model` route first (when set), then the steps; unknown route ids and unknown
 *  pays are dropped, the same step (route ⊕ pay) kept once. */
export function voiceRouteChain(agentModel: string | null | undefined, steps: readonly string[], routes: RouteTable): VoiceRoute[] {
  const toks = [...(agentModel?.trim() ? [agentModel.trim()] : []), ...steps];
  const out: VoiceRoute[] = [];
  for (const t of toks) {
    const [rawId, rawPay] = t.replace(/^route:/, '').trim().split('@');
    const id = (rawId ?? '').trim(); const pay = rawPay?.trim() ? rawPay.trim() : null;
    const r = routes[id];
    if (!r || (pay !== null && !(VOICE_PAYS as readonly string[]).includes(pay))) continue;
    if (out.some(o => o.id === id && o.pay === pay)) continue;
    out.push({ id, provider: r.provider === 'codex' ? 'openai-codex' : r.provider, model: r.model, pay: pay as VoicePay | null, accounts: [...(r.accounts ?? [])] });
  }
  return out;
}

/** VOICES-ON-SUBSCRIPTION — the same steps without the paid ones; a codex step with no `pay` may only use its subscription window. */
export function subscriptionSteps(chain: readonly VoiceRoute[], routes: RouteTable): VoiceRoute[] {
  return chain.filter(v => v.pay !== 'credits' && routes[v.id]?.cost !== 'credits')
    .map(v => v.provider === 'openai-codex' ? { ...v, pay: 'subscription_only' as const } : v)
    .filter((v, i, all) => all.findIndex(o => o.id === v.id && o.pay === v.pay) === i);
}

/** BASE-VOICES-ASK-THE-OTHER-ACCOUNTS — a chain left with one codex step asks the same model on every subscription account, the one with the
 *  most room first (the live pace: lower = more room; none read = the declared account first). Longer chains keep their order. */
export function spreadAccounts(chain: readonly VoiceRoute[], routes: RouteTable, pace: Readonly<Record<string, { readonly pace: number | null }>>): readonly VoiceRoute[] {
  const [only] = chain;
  if (chain.length !== 1 || only?.provider !== 'openai-codex') return chain;
  const others = Object.entries(routes).filter(([id, r]) => id !== only.id && r.model === only.model && r.cost === 'subscription' && r.accounts?.length === 1 && !only.accounts.includes(r.accounts[0]!));
  const room = (v: VoiceRoute): number => pace[`${v.provider}:${v.accounts[0]}`]?.pace ?? Number.POSITIVE_INFINITY;
  return [only, ...voiceRouteChain(null, others.map(([id]) => `${id}@${only.pay}`), routes).filter(v => v.provider === only.provider)]
    .sort((a, b) => (room(a) === room(b) ? 0 : room(a) - room(b)));
}

export interface VoiceCondition {
  /** a codex account at or above this guardian level = its subscription window is full (uses.yaml loop-voice.subscription_full_at). */
  readonly fullAt: string | null;
  /** a guardian sample older than this is not trusted to say «window open» (uses.yaml loop-voice.pay_sample_max_age_min). */
  readonly maxAgeMin: number | null;
}
export interface LoopVoicePolicy { readonly steps: readonly string[]; readonly grades: Readonly<Record<string, readonly string[]>>; readonly agents: Readonly<Record<string, string>>; readonly condition: VoiceCondition;
  readonly brainGradeOverrides?: Readonly<Record<string, string>>;
  /** uses.yaml loop-voice.failed_step_cooldown_min — a step that threw / streamed nothing is parked this long (absent = for the process). */
  readonly failedStepCooldownMin?: number | null;
  /** uses.yaml loop-voice.declared_chain_only — agent ids whose voice asks only the subscription steps of its own grade. */
  readonly declaredChainOnly?: readonly string[] }
const stepList = (v: unknown): string[] => (Array.isArray(v) ? v.map(voiceStepToken).filter((x): x is string => !!x) : []);
/** Pure: uses.yaml loop-voice row → the default steps, the grades, the agent → grade table and the pay condition. */
export function parseLoopVoice(row: unknown): LoopVoicePolicy {
  const r = (row && typeof row === 'object' ? row : {}) as { primary?: unknown; fallback?: unknown; grades?: unknown; agents?: unknown; brain_grade_overrides?: unknown; subscription_full_at?: unknown; pay_sample_max_age_min?: unknown; failed_step_cooldown_min?: unknown; declared_chain_only?: unknown };
  const grades = r.grades && typeof r.grades === 'object' ? Object.fromEntries(Object.entries(r.grades as Record<string, unknown>).map(([g, v]) => [g, stepList(v)])) : {};
  const agents = r.agents && typeof r.agents === 'object' ? Object.fromEntries(Object.entries(r.agents as Record<string, unknown>).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k.toLowerCase(), v as string])) : {};
  const brainGradeOverrides = r.brain_grade_overrides && typeof r.brain_grade_overrides === 'object' ? Object.fromEntries(Object.entries(r.brain_grade_overrides as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {};
  const condition = { fullAt: typeof r.subscription_full_at === 'string' ? r.subscription_full_at : null, maxAgeMin: typeof r.pay_sample_max_age_min === 'number' ? r.pay_sample_max_age_min : null };
  const failedStepCooldownMin = typeof r.failed_step_cooldown_min === 'number' && r.failed_step_cooldown_min > 0 ? r.failed_step_cooldown_min : null;
  const declaredChainOnly = Array.isArray(r.declared_chain_only) ? r.declared_chain_only.filter((x): x is string => typeof x === 'string').map(x => x.toLowerCase()) : [];
  return { steps: stepList([r.primary, ...(Array.isArray(r.fallback) ? r.fallback : [])]), grades, agents, brainGradeOverrides, condition, failedStepCooldownMin, declaredChainOnly };
}
/** The live uses.yaml loop-voice policy (empty = no pack / no row). */
export function loopVoicePolicy(): LoopVoicePolicy {
  try {
    const { composeLoopVoice, loadLlmPack } = require('../kit/resource-facts/llm-pack.js') as typeof import('../kit/resource-facts/llm-pack.js');
    const raw = loadLlmPack().raw;
    // ROLE-MODEL-TIERS-MIX: the agent → grade table is derived from roles.yaml (voice tiers) — one place.
    return parseLoopVoice(raw ? composeLoopVoice(raw) : undefined);
  } catch { return { steps: [], grades: {}, agents: {}, condition: { fullAt: null, maxAgeMin: null } }; }
}
/** The live default steps of uses.yaml loop-voice ([] = no pack / no row). */
export function loopVoicePolicySteps(): string[] { return [...loopVoicePolicy().steps]; }

/** Pure: one agent's voice steps — agent.yaml voice.model (a grade name → that grade · a route id → it, then the default) ·
 *  else the policy's agents table grade · else the default steps. `grade` names the grade used (null = none). */
/** WORLD-DESIRED voice overlay — <stateRoot>/loop-agents/<id>/voice-model.json (RuntimeApplier 가 씀).
 *  없으면 null. 다음 틱의 voice.model 보다 앞선다(desired 가 선언보다 우선). */
export function readWorldVoiceOverlay(stateRoot: string, agentId: string): string | null {
  try {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const j = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', agentId.toLowerCase(), 'voice-model.json'), 'utf8')) as { model?: string };
    const model = j.model?.trim();
    return model ? model : null;
  } catch { return null; }
}

export function agentVoiceSteps(agentId: string, voiceModel: string | null | undefined, policy: LoopVoicePolicy, worldModel?: string | null): { grade: string | null; override: string | null; steps: string[] } {
  const m = worldModel?.trim() || voiceModel?.trim() || null;
  if (m && policy.grades[m]) return { grade: m, override: m, steps: [...policy.grades[m]!] };
  const g = policy.agents[agentId.toLowerCase()];
  // A route override is asked first; the agent's own grade follows (CEO 12-01 23:3x «상도 grok 과 luna openrouter 를 섞어서» — a
  // super agent on luna-openrouter falls back along the super grade, never the terra default chain) · no grade = the default steps.
  if (m) { const rest = g && policy.grades[g] ? policy.grades[g]! : policy.steps; return { grade: null, override: m, steps: [m, ...rest.filter(s => s.replace(/^route:/, '').split('@')[0] !== m.replace(/^route:/, ''))] }; }
  if (g && policy.grades[g]) return { grade: g, override: null, steps: [...policy.grades[g]!] };
  return { grade: null, override: null, steps: [...policy.steps] };
}

export interface AgentVoiceDeps {
  readonly sample?: () => VoiceSample;
  readonly now?: () => number;
  readonly levelOrder?: readonly string[];
  /** LLM-SUBSCRIPTION-PACING (mix.yaml loop-voice-<grade>): the effective weights (route id → %) for the grade — null = the grade's
   *  own order. Default: the live mix.yaml row when the turn runs on live samples (no `sample` seam). */
  readonly mix?: (grade: string) => Readonly<Record<string, number>> | null;
  /** BASE-VOICES-ASK-THE-OTHER-ACCOUNTS: pace per account id. Default: the live one when the turn runs on live samples. */
  readonly pace?: () => Readonly<Record<string, { readonly pace: number | null }>>;
}

interface ResolvedVoiceCandidate {
  readonly provider: string;
  readonly model: string;
  readonly account: string | null;
  readonly pay: VoicePay | null;
  readonly key: string;
}

/** The voice LLM of one loop agent: its steps (agentVoiceSteps) as routes, each turn filtered by the pay condition and pinned
 *  to its resolved codex account (subscription or credits) via withCodexAccountOverride, then the role's configured LLM and
 *  the journal ladder as the last resort · `chain` = the routes in order · `grade` = the grade used (status line). */
export function agentVoiceLlm(card: { readonly id: string; readonly voice: { readonly role: string; readonly model?: string | null; readonly timeoutS?: number } }, opts: { maxTokens?: number; site: string; timeoutMs?: number; declaredModelOnly?: boolean; purpose?: 'brain' },
  deps: RoleLlmDeps = liveRoleLlmDeps(), policy: LoopVoicePolicy = loopVoicePolicy(), routes?: RouteTable, vdeps: AgentVoiceDeps = {}): { llm: VoiceLlm | null; chain: VoiceRoute[]; grade: string | null } {
  const table = routes ?? (require('../kit/resource-facts/defaults.js') as typeof import('../kit/resource-facts/defaults.js')).DEFAULT_LLM.routes as RouteTable;
  // A judge's explicit brain declaration is independent of the conversational voice overlay.
  const worldModel = opts.declaredModelOnly ? null : ((): string | null => {
    try {
      const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
      return readWorldVoiceOverlay(effectiveInstanceRoot(), card.id);
    } catch { return null; }
  })();
  const declaredModel = card.voice.model;
  const model = opts.purpose === 'brain' && declaredModel ? policy.brainGradeOverrides?.[declaredModel] ?? declaredModel : declaredModel;
  const pick = agentVoiceSteps(card.id, model, policy, worldModel);
  const onSubscription = (policy.declaredChainOnly ?? []).includes(card.id.toLowerCase());
  const named = voiceRouteChain(null, pick.steps, table);
  const chain = onSubscription ? subscriptionSteps(named, table) : named;
  // A decision brain must never escape its declared grade through the conversational role.
  const declaredOnly = opts.purpose === 'brain' || onSubscription;
  if (!chain.length) return { llm: declaredOnly ? null : roleLlm(card.voice.role, opts, deps), chain, grade: pick.grade };
  const levelOrder = vdeps.levelOrder ?? (require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js')).LEVELS;
  const llm: VoiceLlm = {
    async complete(system, user, copts) {
      const sample = (vdeps.sample ?? liveVoiceSample)();
      const excluded = new Set(copts?.exclude ?? []);
      const now = vdeps.now ?? Date.now;
      const nowMs = now();
      const stepTag = (entry: string): string => {
        const sep = entry.indexOf(': ');
        if (sep < 0) return entry;
        const id = entry.slice(0, sep);
        const rest = entry.slice(sep + 2);
        const tag = rest.startsWith('skip') ? 'skip'
          : rest.startsWith('excluded') ? 'excluded'
          : rest.startsWith('parked') ? 'parked'
          : rest.startsWith('provider ') ? 'unavailable'
          : rest.startsWith('failed') ? 'fail'
          : rest === 'ok' ? 'ok'
          : (rest.split(' ')[0] ?? rest);
        return `${id}:${tag}`;
      };
      const logTurn = (outcome: 'ok' | 'failed', model: string | null, steps: readonly string[]): void => {
        try {
          debug.log('loop-voice', 'turn', {
            site: opts.site,
            grade: pick.grade,
            ms: Math.max(0, now() - nowMs),
            steps: steps.map(stepTag).join(' -> '),
            outcome,
            model,
            trail: steps,
          });
        } catch { /* logging never blocks */ }
      };
      // VOICE-TURN-BUDGET (merge of MEMORY-STEWARD-NEVER-RAN onto the account-pinned ladder): same rule as roleLlm —
      // opts.timeoutMs caps the WHOLE ladder, not per candidate; each candidate gets the remaining time (1s floor); when
      // the budget is spent the ladder stops and surfaces the last error (fail-soft up the caller's catch). No
      // opts.timeoutMs → main's per-candidate 120s default is unchanged.
      const cap = tickTimeoutMs(opts.timeoutMs ?? Infinity);
      if (cap <= 0) throw new TickBudgetExpired();
      const deadline = Number.isFinite(cap) ? nowMs + cap : null;
      const candidates: ResolvedVoiceCandidate[] = [];
      const seen = new Set<string>();
      const pushCandidate = (provider: string, model: string, account: string | null, pay: VoicePay | null): void => {
        const key = `${provider}/${model}/${account ?? ''}/${pay ?? ''}`;
        if (seen.has(key)) return;
        if (excluded.has(`${provider}/${model}`)) { seen.add(key); trail.push(`${provider}/${model}: excluded (refused this turn)`); return; }
        seen.add(key);
        candidates.push({ provider, model, account, pay, key });
      };
      // LLM-SUBSCRIPTION-PACING: a grade's mix row draws the first route per turn (seed = agent · minute) — the grade's order follows.
      let turnChain: readonly VoiceRoute[] = chain;
      if (opts.purpose !== 'brain' && pick.grade && !pick.override) {
        let w: Readonly<Record<string, number>> | null = null;
        try {
          const mixMod = require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js');
          w = vdeps.mix ? vdeps.mix(pick.grade) : vdeps.sample ? null : mixMod.liveMixWeights(`loop-voice-${pick.grade}` as import('../kit/resource-facts/llm-mix.js').MixUse, nowMs);
          if (w) turnChain = mixMod.mixedOrder(chain, c => c.id, w, `${card.id}:${Math.floor(nowMs / 60_000)}`).order;
        } catch { turnChain = chain; }
      }
      if (onSubscription) {
        let pace: Readonly<Record<string, { readonly pace: number | null }>> = {};
        try { pace = vdeps.pace?.() ?? (vdeps.sample ? {} : (require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js')).livePaceById(nowMs)); }
        catch (e) { debug.log('loop-voice', 'pace-unread', { site: opts.site, error: String(e).slice(0, 120) }); }
        turnChain = spreadAccounts(turnChain, table, pace);
      }
      // ELAN-BRAIN-ROUTE-COOLDOWN: why each step did not answer (skip · unavailable · parked · failure) — the receipt carries it.
      const trail: string[] = [];
      for (const c of turnChain) {
        const sel = voiceStepSelect(c, policy.condition, sample, nowMs, levelOrder);
        if (!sel.ok) { trail.push(`${c.provider}/${c.model}: skip ${sel.skip}`); continue; }
        pushCandidate(c.provider, c.model, sel.account, c.pay);
      }
      if (!declaredOnly) {
        const role = deps.resolve(card.voice.role);
        if (role) pushCandidate(role.provider, role.model, null, null);
        for (const fb of deps.fallbacks?.(card.voice.role) ?? []) pushCandidate(fb.provider, fb.model, null, null);
      }
      if (!candidates.length) {
        logTurn('failed', null, trail);
        throw new Error(`loop voice ${card.id}: every step skipped and no role LLM (${trail.join(' · ')})`);
      }

      const inScope = <T>(c: ResolvedVoiceCandidate, fn: () => T): T =>
        c.provider === 'openai-codex' && c.account ? withCodexAccountOverride(c.account, fn) : fn();

      const live = candidates.flatMap(c => {
        try {
          const p = inScope(c, () => deps.provider(c.provider, c.model));
          if (!p) trail.push(`${c.provider}/${c.model}: provider unavailable`);
          return p ? [{ ...c, p }] : [];
        } catch (e) { trail.push(`${c.provider}/${c.model}: provider error ${String(e).slice(0, 80)}`); return []; }
      });
      if (!live.length) {
        logTurn('failed', null, trail);
        throw new Error(`loop voice ${card.id}: no usable provider (${trail.join(' · ')})`);
      }

      let last: unknown = null, noPay = false;
      const fresh = live.filter(c => {
        const parked = exhausted.has(c.key, nowMs);
        if (parked) trail.push(`${c.provider}/${c.model}: parked after a failure (until ${exhaustedVoiceProviders(nowMs)[c.key] ?? '?'})`);
        return !parked;
      });
      for (const c of fresh.length ? fresh : live) {
        if (noPay && paysCredits(c.provider)) { trail.push(`${c.provider}/${c.model}: ${NOT_PAID_FOR}`); continue; }
        const remaining = deadline ? deadline - (vdeps.now ?? Date.now)() : null;
        if (deadline && remaining !== null && remaining <= 1_000 && last !== null) break;
        try {
          const timeoutMs = tickTimeoutMs(deadline && remaining !== null ? Math.max(1_000, remaining) : 120_000);
          if (timeoutMs <= 0) throw new TickBudgetExpired();
          const streamed = inScope(c, () => deps.stream(
            [{ role: 'system', content: system }, { role: 'user', content: user }],
            { provider: c.p, model: c.model, maxTokens: opts.maxTokens ?? 900, timeoutMs, signal: AbortSignal.timeout(timeoutMs), usageRole: 'coordinator', usageSite: opts.site,
              ...(trail.length ? { llmCallPassedOver: passedOverLine(trail) } : {}) },
          ));
          // BD-BRAIN-BUDGET (OP 12-10 12:3x): an ACP turn (agy) that ignores its abort signal held the bottleneck doctor's brain past
          // the whole ladder budget. With a budget, the candidate loses the race at its timeout and the ladder moves on / fails soft.
          let timer: ReturnType<typeof setTimeout> | undefined;
          const text = deadline ? await Promise.race([streamed, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${c.provider}/${c.model}: no answer within ${timeoutMs} ms (budget)`)), timeoutMs);
          })]).finally(() => clearTimeout(timer)) : await streamed;
          if (!text.trim()) throw new Error(`${c.provider}/${c.model}: empty stream`);
          logTurn('ok', `${c.provider}/${c.model}`, [...trail, `${c.provider}/${c.model}: ok`]);
          return { text, model: `${c.provider}/${c.model}`, ...(trail.length ? { trail } : {}) };
        } catch (e) {
          last = e; noPay ||= refusedByHeadquarters(e);
          trail.push(`${c.provider}/${c.model}: failed ${String(e instanceof Error ? e.message : e).slice(0, 120)}`);
          if (live.length !== 1 && !refusedByHeadquarters(e)) exhausted.add(c.key, (vdeps.now ?? Date.now)(), policy);
        }
      }
      logTurn('failed', null, trail);
      throw last instanceof Error ? last : new Error(String(last));
    },
  };
  return { llm, chain, grade: pick.grade };
}
