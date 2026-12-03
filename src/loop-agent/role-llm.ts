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
import { withCodexAccountOverride } from '../oauth/codex-account-override.js';
import {
  createClaudeAcpVoiceProvider,
  isClaudeAcpVoiceProvider,
  isClaudeAcpVoiceProviderName,
  runClaudeAcpVoiceTurn,
  type ClaudeAcpVoiceDeps,
} from './voice-claude-acp.js';

export interface VoiceLlm { complete(system: string, user: string): Promise<{ text: string; model: string; trail?: readonly string[] }> }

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
      const p = getProviderForConfig({ ...cfg, llm: { ...cfg.llm, provider: name, model } } as typeof cfg, model);
      return p.available() ? p : null;
    },
    async stream(messages, opts) {
      if (isClaudeAcpVoiceProvider(opts.provider)) {
        return runClaudeAcpVoiceTurn(messages, {
          model: typeof opts.model === 'string' && opts.model.trim() ? opts.model : opts.provider.model,
          ...(typeof opts.timeoutMs === 'number' ? { timeoutMs: opts.timeoutMs } : {}),
          ...(opts.signal instanceof AbortSignal ? { signal: opts.signal } : {}),
          ...(typeof opts.usageSite === 'string' ? { site: opts.usageSite } : {}),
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
    const live = ladder.flatMap(c => { try { const p = deps.provider(c.provider, c.model); return p ? [{ ...c, p }] : []; } catch { return []; } });
    if (!live.length) return null;
    return {
      async complete(system, user) {
        let last: unknown = null;
        const fresh = live.filter(c => !exhausted.has(`${c.provider}/${c.model}`));
        // VOICE-TURN-BUDGET: opts.timeoutMs is the WHOLE turn's budget, not per candidate — a stalled endpoint chain
        // can never burn candidates × 120s past a one-shot tick's recipe budget (MEMORY-STEWARD-NEVER-RAN: the 180s
        // trigger timeout killed every hourly tick while the voice ladder idled on unanswering endpoints, and the
        // recipes.yaml >/dev/null hid it). Each candidate gets the remaining time (10s floor); when the budget is spent
        // the ladder stops and surfaces the last error (fail-soft up the caller's catch). No opts.timeoutMs → the old
        // per-candidate 120s (interactive voices unchanged).
        const deadline = opts.timeoutMs ? Date.now() + opts.timeoutMs : null;
        for (const c of fresh.length ? fresh : live) {
          const remaining = deadline ? deadline - Date.now() : null;
          if (deadline && remaining !== null && remaining <= 1_000 && last !== null) break;
          try {
            const timeoutMs = deadline && remaining !== null ? Math.max(1_000, remaining) : 120_000;
            const text = await deps.stream([{ role: 'system', content: system }, { role: 'user', content: user }],
              { provider: c.p, model: c.model, maxTokens: opts.maxTokens ?? 900, timeoutMs, signal: AbortSignal.timeout(timeoutMs), usageRole: 'coordinator', usageSite: opts.site });
            if (!text.trim()) throw new Error(`${c.provider}/${c.model}: empty stream`);
            return { text, model: `${c.provider}/${c.model}` };
          } catch (e) { last = e; if (live.length > 1) exhausted.add(`${c.provider}/${c.model}`); }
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
type RouteTable = Readonly<Record<string, { provider: string; model: string; accounts?: readonly string[] }>>;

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

export interface VoiceCondition {
  /** a codex account at or above this guardian level = its subscription window is full (uses.yaml loop-voice.subscription_full_at). */
  readonly fullAt: string | null;
  /** a guardian sample older than this is not trusted to say «window open» (uses.yaml loop-voice.pay_sample_max_age_min). */
  readonly maxAgeMin: number | null;
}
export interface LoopVoicePolicy { readonly steps: readonly string[]; readonly grades: Readonly<Record<string, readonly string[]>>; readonly agents: Readonly<Record<string, string>>; readonly condition: VoiceCondition;
  /** uses.yaml loop-voice.failed_step_cooldown_min — a step that threw / streamed nothing is parked this long (absent = for the process). */
  readonly failedStepCooldownMin?: number | null }
const stepList = (v: unknown): string[] => (Array.isArray(v) ? v.map(voiceStepToken).filter((x): x is string => !!x) : []);
/** Pure: uses.yaml loop-voice row → the default steps, the grades, the agent → grade table and the pay condition. */
export function parseLoopVoice(row: unknown): LoopVoicePolicy {
  const r = (row && typeof row === 'object' ? row : {}) as { primary?: unknown; fallback?: unknown; grades?: unknown; agents?: unknown; subscription_full_at?: unknown; pay_sample_max_age_min?: unknown; failed_step_cooldown_min?: unknown };
  const grades = r.grades && typeof r.grades === 'object' ? Object.fromEntries(Object.entries(r.grades as Record<string, unknown>).map(([g, v]) => [g, stepList(v)])) : {};
  const agents = r.agents && typeof r.agents === 'object' ? Object.fromEntries(Object.entries(r.agents as Record<string, unknown>).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k.toLowerCase(), v as string])) : {};
  const condition = { fullAt: typeof r.subscription_full_at === 'string' ? r.subscription_full_at : null, maxAgeMin: typeof r.pay_sample_max_age_min === 'number' ? r.pay_sample_max_age_min : null };
  const failedStepCooldownMin = typeof r.failed_step_cooldown_min === 'number' && r.failed_step_cooldown_min > 0 ? r.failed_step_cooldown_min : null;
  return { steps: stepList([r.primary, ...(Array.isArray(r.fallback) ? r.fallback : [])]), grades, agents, condition, failedStepCooldownMin };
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

export interface AgentVoiceDeps {
  readonly sample?: () => VoiceSample;
  readonly now?: () => number;
  readonly levelOrder?: readonly string[];
  /** LLM-SUBSCRIPTION-PACING (mix.yaml loop-voice-<grade>): the effective weights (route id → %) for the grade — null = the grade's
   *  own order. Default: the live mix.yaml row when the turn runs on live samples (no `sample` seam). */
  readonly mix?: (grade: string) => Readonly<Record<string, number>> | null;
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
export function agentVoiceLlm(card: { readonly id: string; readonly voice: { readonly role: string; readonly model?: string | null; readonly timeoutS?: number } }, opts: { maxTokens?: number; site: string; timeoutMs?: number },
  deps: RoleLlmDeps = liveRoleLlmDeps(), policy: LoopVoicePolicy = loopVoicePolicy(), routes?: RouteTable, vdeps: AgentVoiceDeps = {}): { llm: VoiceLlm | null; chain: VoiceRoute[]; grade: string | null } {
  const table = routes ?? (require('../kit/resource-facts/defaults.js') as typeof import('../kit/resource-facts/defaults.js')).DEFAULT_LLM.routes as RouteTable;
  const worldModel = ((): string | null => {
    try {
      const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
      return readWorldVoiceOverlay(effectiveInstanceRoot(), card.id);
    } catch { return null; }
  })();
  const pick = agentVoiceSteps(card.id, card.voice.model, policy, worldModel);
  const chain = voiceRouteChain(null, pick.steps, table);
  if (!chain.length) return { llm: roleLlm(card.voice.role, opts, deps), chain, grade: pick.grade };
  const levelOrder = vdeps.levelOrder ?? (require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js')).LEVELS;
  const llm: VoiceLlm = {
    async complete(system, user) {
      const sample = (vdeps.sample ?? liveVoiceSample)();
      const nowMs = (vdeps.now ?? Date.now)();
      // VOICE-TURN-BUDGET (merge of MEMORY-STEWARD-NEVER-RAN onto the account-pinned ladder): same rule as roleLlm —
      // opts.timeoutMs caps the WHOLE ladder, not per candidate; each candidate gets the remaining time (1s floor); when
      // the budget is spent the ladder stops and surfaces the last error (fail-soft up the caller's catch). No
      // opts.timeoutMs → main's per-candidate 120s default is unchanged.
      const deadline = opts.timeoutMs ? nowMs + opts.timeoutMs : null;
      const candidates: ResolvedVoiceCandidate[] = [];
      const seen = new Set<string>();
      const pushCandidate = (provider: string, model: string, account: string | null, pay: VoicePay | null): void => {
        const key = `${provider}/${model}/${account ?? ''}/${pay ?? ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push({ provider, model, account, pay, key });
      };
      // LLM-SUBSCRIPTION-PACING: a grade's mix row draws the first route per turn (seed = agent · minute) — the grade's order follows.
      let turnChain: readonly VoiceRoute[] = chain;
      if (pick.grade && !pick.override) {
        let w: Readonly<Record<string, number>> | null = null;
        try {
          const mixMod = require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js');
          w = vdeps.mix ? vdeps.mix(pick.grade) : vdeps.sample ? null : mixMod.liveMixWeights(`loop-voice-${pick.grade}` as import('../kit/resource-facts/llm-mix.js').MixUse, nowMs);
          if (w) turnChain = mixMod.mixedOrder(chain, c => c.id, w, `${card.id}:${Math.floor(nowMs / 60_000)}`).order;
        } catch { turnChain = chain; }
      }
      // ELAN-BRAIN-ROUTE-COOLDOWN: why each step did not answer (skip · unavailable · parked · failure) — the receipt carries it.
      const trail: string[] = [];
      for (const c of turnChain) {
        const sel = voiceStepSelect(c, policy.condition, sample, nowMs, levelOrder);
        if (!sel.ok) { trail.push(`${c.provider}/${c.model}: skip ${sel.skip}`); continue; }
        pushCandidate(c.provider, c.model, sel.account, c.pay);
      }
      const role = deps.resolve(card.voice.role);
      if (role) pushCandidate(role.provider, role.model, null, null);
      for (const fb of deps.fallbacks?.(card.voice.role) ?? []) pushCandidate(fb.provider, fb.model, null, null);
      if (!candidates.length) throw new Error(`loop voice ${card.id}: every step skipped and no role LLM (${trail.join(' · ')})`);

      const inScope = <T>(c: ResolvedVoiceCandidate, fn: () => T): T =>
        c.provider === 'openai-codex' && c.account ? withCodexAccountOverride(c.account, fn) : fn();

      const live = candidates.flatMap(c => {
        try {
          const p = inScope(c, () => deps.provider(c.provider, c.model));
          if (!p) trail.push(`${c.provider}/${c.model}: provider unavailable`);
          return p ? [{ ...c, p }] : [];
        } catch (e) { trail.push(`${c.provider}/${c.model}: provider error ${String(e).slice(0, 80)}`); return []; }
      });
      if (!live.length) throw new Error(`loop voice ${card.id}: no usable provider (${trail.join(' · ')})`);

      let last: unknown = null;
      const fresh = live.filter(c => {
        const parked = exhausted.has(c.key, nowMs);
        if (parked) trail.push(`${c.provider}/${c.model}: parked after a failure (until ${exhaustedVoiceProviders(nowMs)[c.key] ?? '?'})`);
        return !parked;
      });
      for (const c of fresh.length ? fresh : live) {
        const remaining = deadline ? deadline - (vdeps.now ?? Date.now)() : null;
        if (deadline && remaining !== null && remaining <= 1_000 && last !== null) break;
        try {
          const timeoutMs = deadline && remaining !== null ? Math.max(1_000, remaining) : 120_000;
          const text = await inScope(c, () => deps.stream(
            [{ role: 'system', content: system }, { role: 'user', content: user }],
            { provider: c.p, model: c.model, maxTokens: opts.maxTokens ?? 900, timeoutMs, signal: AbortSignal.timeout(timeoutMs), usageRole: 'coordinator', usageSite: opts.site },
          ));
          if (!text.trim()) throw new Error(`${c.provider}/${c.model}: empty stream`);
          return { text, model: `${c.provider}/${c.model}`, ...(trail.length ? { trail } : {}) };
        } catch (e) {
          last = e;
          trail.push(`${c.provider}/${c.model}: failed ${String(e instanceof Error ? e.message : e).slice(0, 120)}`);
          if (live.length !== 1) exhausted.add(c.key, (vdeps.now ?? Date.now)(), policy);
        }
      }
      throw last instanceof Error ? last : new Error(String(last));
    },
  };
  return { llm, chain, grade: pick.grade };
}
