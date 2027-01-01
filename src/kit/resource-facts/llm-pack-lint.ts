// LLM-ROUTING-POLICY-PACK — lint · walk · show of graphs/policies/llm/ (대표 12-01 08:0x «구현»). Pure over the raw pack
// (kit/resource-facts/llm-pack.ts readLlmPackRaw); each view is checked by the parser its consumer already uses, so the lint and
// the consumers can never disagree.
//   lintLlmPack  every use's chain resolves to known steps and ends in on_exhausted · every mix sums to 100 · no GLM in review /
//                author · a use that pays credits names only payers whose credit accounts carry a daily budget and a floor ·
//                agy quota groups well formed · the four views parse · the runtime route agrees with dispatch.yaml
//   useSteps / walkUse   the expanded chain of a use and the first step not out (sims · show)
//   llmPolicyShowLines   the one table `eln llm policy show` prints (대표 report)
import { agyGroupOf } from './llm-agy-group.js';
export { agyGroupOf } from './llm-agy-group.js';
import { createHash } from 'node:crypto';
import { DEFAULT_LLM } from './defaults.js';
import { planSubscriptionFallback, subscriptionFallbackOrderOf } from '../../llm/acp-llm/subscription-fallback.js';
import { HAND_FALLBACK_STEPS, lintPack } from './llm-accounts.js';
import { composeAuthoring, composeClaudeHands, composeLlmAccounts, composeReviewMix, difficultyRulesOf, pausedKinds, runtimeRouteOf, type LlmPackRaw } from './llm-pack.js';
import { parseAuthoringPolicy } from '../authoring-llm/index.js';
import { parseClaudeHandsPolicy } from '../claude-hands/index.js';
import { parseReviewMixPolicy } from '../review-mix/index.js';
import { derivedHandTiers, derivedImplementFallback, derivedReview, lintRoles, modelForIn, PHASES, phasePolicyOf, roleShowLines, type PhaseNow, type SubscriptionPhase } from './llm-roles.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const errMsg = (e: unknown): string => String(e instanceof Error ? e.message : e).slice(0, 200);

export const LLM_USES = ['implement', 'review', 'author', 'judge', 'loop-voice', 'op-seat'] as const;
/** TERRA-OP-ONLY (대표 12-01 11:3x «eln OP 빼고는 terra 사용을 안 하도록»): the uses allowed to name terra — the eln OP seat and
 *  (대표 11:5x «루프 에이전트 지능은 오히려 높은 지능이어야») a loop agent's voice. */
export const TERRA_ONLY_USE = 'op-seat';
/** LOOP-VOICE grades: the pay conditions a step may carry (src/loop-agent/role-llm.ts VOICE_PAYS reads the same words). */
const VOICE_STEP_PAYS: readonly string[] = ['subscription_only', 'credits'];
export const TERRA_ALLOWED_USES: readonly string[] = [TERRA_ONLY_USE, 'loop-voice'];
export type LlmUse = typeof LLM_USES[number];
export const PAYS = ['subscription', 'credits', 'credits_first', 'credits_only'] as const;
export const ACP_BACKENDS = ['agy', 'claude'] as const;
const AGY_WINDOWS = ['five_hour', 'weekly'] as const;
const AGY_SOURCES = ['usage', 'error'] as const;

export interface UseStep {
  /** The step as the use names it (reviewer · acp:<backend>/<model> · route:<id> · codex · codex-credits · a hand step). */
  readonly id: string;
  /** Who pays: an accounts.yaml provider (openai-codex · zai · openrouter · grok) · claude · agy:<group> · hands (the hand table). */
  readonly payer: string;
  /** This step spends paid credits. */
  readonly credits: boolean;
}

const rawUseRow = (p: LlmPackRaw, use: string): Obj => (isObj(p.uses.uses) && isObj((p.uses.uses as Obj)[use]) ? (p.uses.uses as Obj)[use] as Obj : {});
/** A use row as the consumers see it: review mix ⊕ fallback and implement walk order derived for the phase (default = roles.yaml phase.default). */
const useRow = (p: LlmPackRaw, use: string, phase?: SubscriptionPhase): Obj => {
  const u = rawUseRow(p, use);
  const ph = phase ?? phasePolicyOf(p).default;
  if (use === 'review') {
    const d = derivedReview(p, ph);
    return d ? { ...u, mix: d.mix, fallback: d.fallback } : u;
  }
  if (use === 'implement') {
    const fb = derivedImplementFallback(p, ph);
    return fb ? { ...u, fallback: fb } : u;
  }
  return u;
};
const routeProviderToPayer: Readonly<Record<string, string>> = { codex: 'openai-codex' };

/** An agy group is out when a window's used share (0–1) is at or over its stop_at. null = usable. */
export function agyGroupBlocked(p: LlmPackRaw, group: string, used: Partial<Record<typeof AGY_WINDOWS[number], number>>): string | null {
  const g = isObj(p.accounts.agy) && isObj((p.accounts.agy as Obj).groups) ? ((p.accounts.agy as Obj).groups as Obj)[group] : undefined;
  const windows = isObj(g) && isObj(g.windows) ? g.windows : {};
  for (const w of AGY_WINDOWS) {
    const stop = isObj(windows[w]) ? (windows[w] as Obj).stop_at : undefined;
    const u = used[w];
    if (typeof stop === 'number' && typeof u === 'number' && u >= stop) return `agy ${group} ${w} ${Math.round(u * 100)}% ≥ ${Math.round(stop * 100)}%`;
  }
  return null;
}

/** A route id's payer and whether it spends credits (resource-facts LLM routes · the defaults when no fact overrides). */
function routeStep(id: string, routes: Readonly<Record<string, { provider: string; model: string; cost: string }>>, p: LlmPackRaw): UseStep | null {
  const r = routes[id];
  if (!r) return null;
  const payer = r.provider === 'agy' ? `agy:${agyGroupOf(p, r.model) ?? '?'}` : routeProviderToPayer[r.provider] ?? r.provider;
  return { id: `route:${id}`, payer, credits: r.cost !== 'subscription' };
}

/** The expanded chain of a use: primary (a mix = its weighted members) · `<payer>-credits` right after a credit-paying primary when
 *  pays is credits_first · the fallback steps. Unknown steps are returned with payer `?` (lint names them). */
export function useSteps(p: LlmPackRaw, use: LlmUse, routes: Readonly<Record<string, { provider: string; model: string; cost: string }>> = DEFAULT_LLM.routes, phase?: SubscriptionPhase): UseStep[] {
  const u = useRow(p, use, phase);
  const pays = u.pays;
  const fb = Array.isArray(u.fallback) ? u.fallback : [];
  const reviewerStep = (r: string): UseStep => {
    const rv = isObj(u.reviewers) && isObj((u.reviewers as Obj)[r]) ? (u.reviewers as Obj)[r] as Obj : null;
    const engine = typeof rv?.engine === 'string' ? rv.engine : r;
    const route = routes[engine] ?? Object.values(routes).find(x => (x as { engine?: string }).engine === engine);
    const payer = !rv ? '?' : !route ? (engine === 'terra' ? 'openai-codex' : '?') : route.provider === 'agy' ? `agy:${agyGroupOf(p, route.model) ?? '?'}` : routeProviderToPayer[route.provider] ?? route.provider;
    return { id: r, payer, credits: false };
  };
  switch (use) {
    case 'implement':
      return [{ id: 'hands', payer: 'hands', credits: false }, ...strs(fb).map(s => ({ id: s, payer: (HAND_FALLBACK_STEPS as readonly string[]).includes(s) ? 'hands' : '?', credits: s === 'credits-by-balance' }))];
    case 'review': {
      const mix = isObj(u.mix) ? u.mix : {};
      const members = Object.entries(mix).filter(([, w]) => typeof w === 'number' && w > 0).map(([r]) => r);
      return [...members, ...strs(fb)].map(reviewerStep);
    }
    case 'author': {
      // AUTHORING-PAYS-CREDITS (대표 12-01 07:5x «저작에 쓰이는 codex 는 credit 을 쓰는 것으로»): credits_only = codex on paid credits only
      // (an account whose window is full) — never a subscription window — then the ACP fallbacks.
      // TERRA-OP-ONLY: primary acp = no codex call at all — the ACP fallbacks only.
      const out: UseStep[] = u.primary === 'acp' ? []
        : u.primary === 'codex' && pays === 'credits_only' ? [{ id: 'codex-credits', payer: 'openai-codex', credits: true }]
        : [{ id: String(u.primary ?? '?'), payer: u.primary === 'codex' ? 'openai-codex' : '?', credits: false }];
      for (const row of fb) {
        const o = isObj(row) ? row : {};
        const be = String(o.acp_backend ?? '?'); const model = String(o.model ?? '?');
        out.push({ id: `acp:${be}/${model}`, payer: be === 'agy' ? `agy:${agyGroupOf(p, model) ?? '?'}` : be === 'claude' ? 'claude' : '?', credits: false });
      }
      return out;
    }
    case 'judge': {
      const out: UseStep[] = [{ id: String(u.primary ?? '?'), payer: u.primary === 'codex' ? 'openai-codex' : '?', credits: false }];
      for (const s of strs(fb)) {
        if (s !== 'accounts') { out.push({ id: s, payer: '?', credits: false }); continue; }
        for (const a of strs(p.accounts.fallback)) out.push(a === 'codex-credits' ? { id: a, payer: 'openai-codex', credits: true } : { id: a, payer: a, credits: true });
      }
      return out;
    }
    case 'op-seat':
      // ROLE-MODEL-TIERS-MIX (대표 12-01 18:1x «최상이면 codex sol»): primary roles = the eln OP's roles.yaml tier, subscription
      // column then no-subscription column (sol on the subscription · then sol on codex credits — the one credit exception).
      // A ledger order (tiers.top.subscription.order) that leaves an alias out drops that alias and its credit twin.
      if (u.primary === 'roles') {
        const orderRaw = isObj(p.roles?.tiers) && isObj((p.roles.tiers as Obj).top) && isObj(((p.roles.tiers as Obj).top as Obj).subscription)
          ? (((p.roles.tiers as Obj).top as Obj).subscription as Obj).order : undefined;
        const kept = new Set(typeof orderRaw === 'string' ? orderRaw.split(',').map(s => s.trim()).filter(Boolean) : strs(orderRaw));
        const out: UseStep[] = [];
        for (const ph of PHASES) for (const m of [...(modelForIn(p, { use: 'op-seat' }, ph, { routes })?.order ?? []), ...(modelForIn(p, { use: 'op-seat' }, ph, { routes })?.fallback ?? [])]) {
          const base = m.alias.replace(/-credits$/, '');
          if (kept.size && !kept.has(m.alias) && !kept.has(base)) continue;
          if (!out.some(x => x.id === m.alias)) {
            const payer = m.provider === '?' ? '?' : m.provider === 'agy' ? `agy:${agyGroupOf(p, m.model) ?? '?'}` : routeProviderToPayer[m.provider] ?? m.provider;
            out.push({ id: m.alias, payer, credits: m.pays === 'credits' });
          }
        }
        return out.length ? out : [{ id: 'roles', payer: '?', credits: false }];
      }
      return [String(u.primary ?? '?'), ...strs(fb)].map(s => (s.startsWith('route:') ? routeStep(s.slice(6), routes, p) : null) ?? { id: s, payer: '?', credits: false });
    case 'loop-voice':
      return [String(u.primary ?? '?'), ...strs(fb)].map(s => (s.startsWith('route:') ? routeStep(s.slice(6), routes, p) : null) ?? { id: s, payer: '?', credits: false });
  }
}

export type AgySeatUsage = { peak: number; five_hour?: number; weekly?: number };

/** OP-SEAT-BRAIN-AUTO-SWITCH · the OP seat evaluates the ledger order at turn boundaries.
 *  used = each payer's used share of its tightest SUBSCRIPTION window (0–1 · `claude` · `agy:<group>` · `openai-codex` · absent =
 *  unmeasured = usable). A subscription step is out at used ≥ roles.yaml tiers.top.pace_out_at (a ledger value) or, for agy, its
 *  group's own stop line. A CREDIT step (sol-credits) is not judged by the subscription window — a spent subscription is exactly
 *  its turn — it is out only when its payer is in creditsOut (no credits left · the credit door's own signal). The order is the
 *  roles pack as read (ledger overlay included) — a ledger change reorders (or narrows) this pick with no PR. */
export function opSeatBrainPick(
  p: LlmPackRaw,
  usage: { readonly used: Readonly<Record<string, number | AgySeatUsage>>; readonly creditsOut?: readonly string[] },
  routes?: Readonly<Record<string, { provider: string; model: string; cost: string }>>,
) {
  const tiers = p.roles?.tiers;
  const top = isObj(tiers) && isObj(tiers.top) ? tiers.top : {};
  const outAt = typeof top.pace_out_at === 'number' && top.pace_out_at > 0 && top.pace_out_at <= 1 ? top.pace_out_at : 1;
  const out = (s: UseStep) => {
    if (s.credits) return (usage.creditsOut ?? []).includes(s.payer) ? `${s.payer} credits out` : null;
    const sample = usage.used[s.payer];
    if (sample === undefined) return null;
    const u = typeof sample === 'number' ? sample : sample.peak;
    if (s.payer.startsWith('agy:')) {
      const blocked = agyGroupBlocked(p, s.payer.slice(4), typeof sample === 'number' ? { five_hour: u, weekly: u } : sample);
      if (blocked) return blocked;
    }
    // Floor is inclusive: 95% used at pace_out_at 0.95 is out. A strict `>` would keep the spent step (mutation RED).
    return u >= outAt ? `${s.payer} ${Math.round(u * 100)}% ≥ ${Math.round(outAt * 100)}%` : null;
  };
  const result = walkUse(p, 'op-seat', out, routes);
  // A manual selection may be later than the winning step, outside the walk's short-circuited trail.
  return { ...result, out, effort: typeof top.effort === 'string' ? top.effort : null };
}

/** Walk a use's chain: the first step `out` does not refuse wins · every step out → the use's on_exhausted. */
export function walkUse(p: LlmPackRaw, use: LlmUse, out: (step: UseStep) => string | null, routes?: Readonly<Record<string, { provider: string; model: string; cost: string }>>): { picked: UseStep | null; exhausted: string | null; trail: string[] } {
  const trail: string[] = [];
  for (const s of useSteps(p, use, routes)) {
    const why = out(s);
    if (!why) return { picked: s, exhausted: null, trail };
    trail.push(`${s.id} out (${why})`);
  }
  return { picked: null, exhausted: String(useRow(p, use).on_exhausted ?? '?'), trail };
}

/** The pack's revision = sha256 of the canonical raw files (12 hex). */
export function llmPackRevision(p: LlmPackRaw): string {
  const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
  return createHash('sha256').update(JSON.stringify(canonical(p))).digest('hex').slice(0, 12);
}

export interface LlmPackLintInput {
  /** dispatch.yaml parse of this pack's runtimes (kit/dispatch) — errors · lintDispatch problems. Absent = not checked. */
  readonly dispatch?: { readonly errors: readonly string[]; readonly problems: readonly string[] };
  readonly routes?: Readonly<Record<string, { provider: string; model: string; cost: string }>>;
  /** Every actor to place in a roles.yaml tier (liaison map ⊕ loop-agent registry) — absent = the actor check is skipped. */
  readonly actors?: readonly { address: string; kind: string | null }[];
  /** roles.yaml must be there (the shipped pack) — a missing file is a problem. */
  readonly requireRoles?: boolean;
}

/** Every problem of the pack (empty = clean). */
export function lintLlmPack(p: LlmPackRaw, input: LlmPackLintInput = {}): string[] {
  const out: string[] = [];
  const at = (file: string, key: string, msg: string) => out.push(`${file}.yaml ${key}: ${msg}`);
  // ① the four views parse with their consumers' own parsers (both phases when roles.yaml is present)
  const accErrors = new Set<string>();
  for (const ph of p.roles ? PHASES : [undefined]) {
    for (const e of lintPack(composeLlmAccounts(p, ph)).errors) accErrors.add(e);
  }
  for (const e of accErrors) at('accounts', 'llm-accounts view', e);
  for (const [name, fn] of [['review-mix', () => parseReviewMixPolicy(composeReviewMix(p))], ['authoring', () => parseAuthoringPolicy(composeAuthoring(p))],
    ['claude-hands', () => parseClaudeHandsPolicy(composeClaudeHands(p))], ['difficulty', () => difficultyRulesOf(p)], ['runtimes', () => runtimeRouteOf(p)]] as const) {
    try { fn(); } catch (e) { at(name === 'review-mix' || name === 'authoring' ? 'uses' : name === 'claude-hands' ? 'hands' : 'hands', `${name} view`, errMsg(e)); }
  }
  for (const e of input.dispatch?.errors ?? []) at('hands', 'runtimes (dispatch.yaml)', e);
  for (const e of input.dispatch?.problems ?? []) at('hands', 'runtimes (dispatch lint)', e);
  // ② every use: a row · pays · on_exhausted · a chain of known steps · no step twice
  const uses = isObj(p.uses.uses) ? p.uses.uses : {};
  for (const k of Object.keys(uses)) if (!(LLM_USES as readonly string[]).includes(k)) at('uses', `uses.${k}`, `unknown use (${LLM_USES.join(' · ')})`);
  const forbid = strs(p.uses.forbid).map(f => f.toLowerCase());
  if (!forbid.includes('glm')) at('uses', 'forbid', 'glm must stay forbidden (CEO 11-01)');
  const accProviders = isObj(p.accounts.providers) ? p.accounts.providers : {};
  for (const use of LLM_USES) {
    const u = useRow(p, use);
    if (!Object.keys(u).length) { at('uses', `uses.${use}`, 'missing'); continue; }
    if (typeof u.primary !== 'string' || !u.primary.trim()) at('uses', `uses.${use}.primary`, 'required');
    if (use === 'implement') {
      const rawImpl = rawUseRow(p, 'implement');
      if (rawImpl.fallback_by_phase !== undefined) {
        if (rawImpl.fallback !== undefined) at('uses', 'uses.implement.fallback', 'derived from fallback_by_phase — delete it here (one place)');
        if (!isObj(rawImpl.fallback_by_phase)) at('uses', 'uses.implement.fallback_by_phase', `mapping of ${PHASES.join(' | ')} → [fallback steps]`);
        else {
          for (const k of Object.keys(rawImpl.fallback_by_phase)) {
            if (!(PHASES as readonly string[]).includes(k)) at('uses', `uses.implement.fallback_by_phase.${k}`, `unknown phase (${PHASES.join(' | ')})`);
          }
          for (const ph of PHASES) {
            const list = rawImpl.fallback_by_phase[ph];
            if (!Array.isArray(list) || !list.length || !list.every(x => typeof x === 'string')) {
              at('uses', `uses.implement.fallback_by_phase.${ph}`, `non-empty list of ${HAND_FALLBACK_STEPS.join(' | ')}`);
            } else {
              for (const s of list) if (!(HAND_FALLBACK_STEPS as readonly string[]).includes(s)) at('uses', `uses.implement.fallback_by_phase.${ph}`, `unknown step ${s} (${HAND_FALLBACK_STEPS.join(' | ')})`);
              if (new Set(list).size !== list.length) at('uses', `uses.implement.fallback_by_phase.${ph}`, 'duplicate fallback step');
            }
          }
        }
      } else if (p.roles) {
        at('uses', 'uses.implement.fallback_by_phase', `required when roles.yaml is present (${PHASES.join(' | ')})`);
      } else if (!Array.isArray(u.fallback)) {
        at('uses', 'uses.implement.fallback', 'a list (may be empty)');
      }
    } else if (!Array.isArray(u.fallback)) at('uses', `uses.${use}.fallback`, 'a list (may be empty)');
    if (!(PAYS as readonly unknown[]).includes(u.pays)) at('uses', `uses.${use}.pays`, `one of ${PAYS.join(' | ')}`);
    if (typeof u.on_exhausted !== 'string' || !u.on_exhausted.trim()) at('uses', `uses.${use}.on_exhausted`, 'required — the chain must end somewhere (never a silent stall)');
    const steps = useSteps(p, use, input.routes);
    for (const s of steps) if (s.payer === '?' || s.payer.endsWith(':?')) at('uses', `uses.${use}`, `step ${s.id} does not resolve (unknown reviewer / backend / route / step or no agy group)`);
    const ids = steps.map(s => s.id);
    for (const id of new Set(ids)) if (ids.filter(x => x === id).length > 1) at('uses', `uses.${use}`, `step ${id} twice in the chain`);
    // ③ credits: a use that pays credits names only payers whose credit accounts carry a budget and a floor
    if (u.pays !== 'subscription') {
      const payers = new Set<string>();
      for (const s of steps) if (s.credits) payers.add(s.payer);
      if (use === 'implement') {
        const models = isObj(p.hands.models) ? p.hands.models : {};
        for (const m of Object.values(models)) if (isObj(m)) payers.add(String(m.accounts ?? m.provider));
      }
      for (const payer of payers) {
        if (payer === 'hands') continue;
        const pp = isObj(accProviders[payer]) ? accProviders[payer] as Obj : null;
        if (!pp) { if (steps.some(s => s.credits && s.payer === payer)) at('uses', `uses.${use}`, `pays credits through ${payer}, which has no accounts.yaml providers.${payer}`); continue; }
        for (const [name, a] of Object.entries(isObj(pp.accounts) ? pp.accounts : {})) {
          if (!isObj(a) || a.credits === false || a.credits === undefined) continue;
          if (typeof a.daily_credit_budget !== 'number' || typeof a.credit_floor !== 'number') at('accounts', `providers.${payer}.accounts.${name}`, `may spend credits for ${use} but has no daily_credit_budget and credit_floor`);
        }
      }
    }
  }
  // ④ mix sums to 100 · no GLM in review / author
  const review = useRow(p, 'review');
  if (isObj(review.mix)) {
    const sum = Object.values(review.mix).reduce<number>((a, w) => a + (typeof w === 'number' ? w : 0), 0);
    if (sum !== 100) at('uses', 'uses.review.mix', `weights must sum to 100 (got ${sum})`);
  } else if (review.primary === 'mix') at('uses', 'uses.review.mix', 'primary mix needs mix weights');
  // REVIEW-NO-HARDCODED-REVIEWERS B3a: «known» = a key of review.reviewers (no name list)
  const knownReviewers = isObj(review.reviewers) ? Object.keys(review.reviewers) : [];
  for (const r of strs(review.fallback)) if (!knownReviewers.includes(r)) at('uses', 'uses.review.fallback', `unknown reviewer ${r}`);
  const banned = (s: string) => forbid.some(f => s.toLowerCase().includes(f));
  const reviewText = [...Object.keys(isObj(review.mix) ? review.mix : {}), ...strs(review.fallback), JSON.stringify(review.reviewers ?? {}), String((isObj(review.claude_pool) ? review.claude_pool : {}).probe_model ?? '')];
  for (const s of reviewText) if (banned(s)) at('uses', 'uses.review', `GLM is never a reviewer (CEO 11-01) — ${s.slice(0, 60)}`);
  const author = useRow(p, 'author');
  for (const row of Array.isArray(author.fallback) ? author.fallback : []) {
    const o = isObj(row) ? row : {};
    if (!(ACP_BACKENDS as readonly unknown[]).includes(o.acp_backend)) at('uses', 'uses.author.fallback', `unknown acp_backend ${String(o.acp_backend)} (${ACP_BACKENDS.join(' | ')})`);
    if (banned(`${String(o.acp_backend)} ${String(o.model)}`)) at('uses', 'uses.author.fallback', 'GLM is never an author');
  }
  // ⑥ TERRA-OP-ONLY (대표 12-01 11:3x «eln OP 빼고는 terra 사용을 안 하도록»): terra (the model or a route/reviewer of it) appears in
  // no use but op-seat · in no hand tier.
  const routes = input.routes ?? DEFAULT_LLM.routes;
  const terraish = (s: string): boolean => /terra/i.test(s);
  // 대표 12-02 17:1x: the scope is a policy value (uses.yaml terra.allowed_uses · terra.hands_when) — absent = the 12-01 rule.
  const terraPol = isObj(p.uses.terra) ? p.uses.terra : {};
  const terraUses = Array.isArray(terraPol.allowed_uses) ? strs(terraPol.allowed_uses) : [...TERRA_ALLOWED_USES];
  const terraHandsWhen = terraPol.hands_when === 'subscription' ? 'subscription' : 'never';
  if (terraPol.hands_when !== undefined && terraPol.hands_when !== 'subscription' && terraPol.hands_when !== 'never') at('uses', 'terra.hands_when', 'subscription | never');
  for (const use of LLM_USES) {
    if (terraUses.includes(use)) continue;
    for (const s of useSteps(p, use, input.routes)) {
      const route = s.id.startsWith('route:') ? routes[s.id.slice(6)] : undefined;
      const rv = use === 'review' && isObj(review.reviewers) && isObj((review.reviewers as Obj)[s.id]) ? String(((review.reviewers as Obj)[s.id] as Obj).engine ?? '') : '';
      if (terraish(s.id) || terraish(route?.model ?? '') || terraish(rv)) at('uses', `uses.${use}`, `terra is the eln OP seat's only (uses.${TERRA_ONLY_USE}) — ${s.id}`);
    }
  }
  const handModels = isObj(p.hands.models) ? p.hands.models : {};
  // ROLE-MODEL-TIERS-MIX: with roles.yaml the hand tiers are derived per phase — terra stays out of the no-subscription tiers
  // (codex is out there) · the subscription column may name it (대표 12-01 18:0x table «손 hard = claude-hand·terra»).
  const noSubTiers = derivedHandTiers(p, 'no-subscription') ?? (isObj(p.hands.tiers) ? p.hands.tiers : {});
  for (const [t, ids] of Object.entries(noSubTiers)) {
    for (const id of strs(ids)) {
      const m = isObj(handModels[id]) ? String((handModels[id] as Obj).model ?? '') : '';
      if (terraish(id) || terraish(m)) at('hands', `tiers.${t}`, `terra is the eln OP seat's only (uses.${TERRA_ONLY_USE}) — ${id}`);
    }
  }
  // LOOP-VOICE-GRADES (CEO 12-01 11:5x): every grade step is a known route · an agent names a known grade. The first route of a
  // grade is a policy value a person sets — no model-family warning (CEO 12-01 23:1x «상을 grok 구독, 중을 glm 구독, 하를 luna 로»
  // replaced the 11:5x «super never starts with grok / glm» rule). GLM never for review / authoring stays (those lints are separate).
  const lv = useRow(p, 'loop-voice');
  const grades = isObj(lv.grades) ? lv.grades : {};
  const token = (s: unknown): string => (typeof s === 'string' ? s : isObj(s) && typeof s.route === 'string' ? `route:${s.route.replace(/^route:/, '')}${typeof s.pay === 'string' ? `@${s.pay}` : ''}` : '?');
  for (const [g, row] of Object.entries(grades)) {
    const steps = Array.isArray(row) ? row.map(token) : [];
    if (!steps.length) at('uses', `uses.loop-voice.grades.${g}`, 'a non-empty list of route:<id> or { route, pay }');
    for (const s of steps) {
      const [id, pay] = s.replace(/^route:/, '').split('@');
      if (!s.startsWith('route:') || !routes[id ?? '']) at('uses', `uses.loop-voice.grades.${g}`, `step ${s} does not resolve (route:<id> of the LLM routes)`);
      if (pay !== undefined && !VOICE_STEP_PAYS.includes(pay)) at('uses', `uses.loop-voice.grades.${g}`, `step ${s}: pay is one of ${VOICE_STEP_PAYS.join(' | ')}`);
    }
    if (steps.some(s => s.endsWith('@subscription_only')) && (typeof lv.subscription_full_at !== 'string' || typeof lv.pay_sample_max_age_min !== 'number'))
      at('uses', 'uses.loop-voice', 'a subscription_only step needs subscription_full_at (a level) and pay_sample_max_age_min (minutes)');
  }
  for (const [i, a] of (Array.isArray(lv.alerts) ? lv.alerts : []).entries()) {
    const o = isObj(a) ? a : {};
    if (typeof o.provider !== 'string' || !isObj(accProviders[o.provider]) || typeof o.balance_below !== 'number' || o.balance_below <= 0 || o.raise !== 'guardian-incident')
      at('uses', `uses.loop-voice.alerts[${i}]`, '{ provider: <accounts.yaml provider>, balance_below: <positive>, raise: guardian-incident }');
  }
  for (const [a, g] of Object.entries(isObj(lv.agents) ? lv.agents : {})) if (typeof g !== 'string' || !grades[g]) at('uses', `uses.loop-voice.agents.${a}`, `unknown grade ${String(g)} (${Object.keys(grades).join(' · ') || 'no grades'})`);
  // ACP-FALLBACK-SUBSCRIPTION (대표 12-03 13:2x «subscription → subscription only»): every subscription_fallback step is an LLM
  // route billed by a subscription (never credits / paid) on a provider the router can switch to.
  if (p.uses.subscription_fallback !== undefined) {
    const sf = isObj(p.uses.subscription_fallback) ? p.uses.subscription_fallback : {};
    if (!Array.isArray(sf.order)) at('uses', 'subscription_fallback.order', 'a list of route ids (may be empty = pinned)');
    else for (const r of planSubscriptionFallback(subscriptionFallbackOrderOf(p.uses), routes).rejected)
      at('uses', 'subscription_fallback.order', `step ${r.route}: ${r.reason === 'not-subscription' ? 'not a subscription route — a subscription brain never falls back to a paid API' : r.reason === 'unknown-route' ? 'does not resolve (route id of the LLM routes)' : 'provider is not claude · agy · codex · grok'}`);
  }
  // PAID-ROAD-BY-USE: every name in paid_road leads to a use of this table (a wrong one would quietly mean «never pays»).
  if (p.uses.paid_road !== undefined) {
    const road = isObj(p.uses.paid_road) ? p.uses.paid_road : {};
    for (const by of ['processes', 'roles', 'seats']) for (const [name, use] of Object.entries(isObj(road[by]) ? road[by] : {}))
      if (!(LLM_USES as readonly unknown[]).includes(use)) at('uses', `paid_road.${by}.${name}`, `unknown use ${String(use)} (${LLM_USES.join(' · ')})`);
  }
  // HAND-ACTIVE-POOL (대표 12-01 11:3x): the active eln hand-tab pool names tier models and its caps cover its size.
  if (p.hands.active_pool !== undefined) {
    const ap = isObj(p.hands.active_pool) ? p.hands.active_pool : {};
    const size = ap.size; const models = isObj(ap.models) ? ap.models : {};
    const sum = Object.values(models).reduce<number>((a, n) => a + (typeof n === 'number' ? n : 0), 0);
    // HANDS-POOL-DYNAMIC: size = max seats · models = per-brain caps (Σ ≥ size) — the live pool is GUARDIAN's state record
    if (typeof size !== 'number' || size <= 0 || (ap.paced !== true && sum < size)) at('hands', 'active_pool', `model caps must cover size (size ${String(size)} · caps ${sum})`);
    if (ap.paid !== undefined && ap.paid !== 'off' && ap.paid !== 'allow') at('hands', 'active_pool.paid', 'off | allow');
    const tierIds = new Set([...Object.values(isObj(p.hands.tiers) ? p.hands.tiers : {}), ...PHASES.flatMap(ph => Object.values(derivedHandTiers(p, ph) ?? {}))].flatMap(strs));
    if (ap.paced === true) {
      for (const id of [...Object.keys(isObj(p.hands.models) ? p.hands.models : {}), ...strs(ap.acp)]) tierIds.add(id);
    }
    for (const id of Object.keys(models)) {
      if (!tierIds.has(id)) at('hands', `active_pool.models.${id}`, 'not in any hands tier');
      if (terraish(id) && terraHandsWhen === 'never') at('hands', `active_pool.models.${id}`, `terra is the eln OP seat's only (uses.yaml terra.hands_when: never)`);
    }
  }
  // ⑦ ROLE-MODEL-TIERS-MIX: roles.yaml (every actor one tier · both phase columns · GLM never review/author · eln OP sol fixed)
  if (p.roles || input.requireRoles) out.push(...lintRoles(p, { ...(input.actors ? { actors: input.actors } : {}), ...(input.routes ? { routes: input.routes } : {}) }));
  // ⑤ agy quota groups
  const agy = isObj(p.accounts.agy) ? p.accounts.agy : null;
  if (!agy) at('accounts', 'agy', 'missing — the agy quota groups (gemini · claude · 5h/weekly)');
  else {
    if (typeof agy.block_min !== 'number' || agy.block_min <= 0) at('accounts', 'agy.block_min', 'a positive number of minutes');
    const groups = isObj(agy.groups) ? agy.groups : {};
    if (!Object.keys(groups).length) at('accounts', 'agy.groups', 'at least one group');
    for (const [g, row] of Object.entries(groups)) {
      const o = isObj(row) ? row : {};
      if (!strs(o.models).length) at('accounts', `agy.groups.${g}.models`, 'a non-empty list of model prefixes');
      const w = isObj(o.windows) ? o.windows : {};
      for (const k of AGY_WINDOWS) {
        const stop = isObj(w[k]) ? (w[k] as Obj).stop_at : undefined;
        if (typeof stop !== 'number' || stop <= 0 || stop > 1) at('accounts', `agy.groups.${g}.windows.${k}.stop_at`, 'a share in (0, 1]');
      }
      const src = strs(o.source);
      if (!src.length || src.some(s => !(AGY_SOURCES as readonly string[]).includes(s))) at('accounts', `agy.groups.${g}.source`, `a list of ${AGY_SOURCES.join(' | ')}`);
    }
  }
  return out;
}

export interface ShowInput {
  readonly dir: string;
  readonly lint: readonly string[];
  /** dispatch.yaml mix weights (kit/dispatch) per tier — shown next to the runtime rows. */
  readonly mixWeights?: Readonly<Record<string, Readonly<Record<string, number>>>> | null;
  readonly nowMs: number;
  readonly routes?: Readonly<Record<string, { provider: string; model: string; cost: string }>>;
  /** ROLE-MODEL-TIERS-MIX: the live phase and the actors for the role table (absent = policy default · uses only). */
  readonly phase?: PhaseNow | null;
  readonly actors?: readonly { address: string; kind: string | null }[];
}

/** The one table (대표 report): uses · hand allocation · difficulty · accounts · agy groups. English (product text). */
export function llmPolicyShowLines(p: LlmPackRaw, i: ShowInput): string[] {
  const L: string[] = [];
  const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s.padEnd(n));
  L.push(`LLM policy pack rev ${llmPackRevision(p)} · ${i.dir} (accounts · uses · hands · roles) · lint ${i.lint.length ? `${i.lint.length} problem(s)` : 'clean'}`);
  L.push('');
  L.push(`${pad('use', 11)}${pad('primary', 18)}${pad('fallback chain', 52)}${pad('mix', 34)}${pad('pays', 14)}when all out`);
  for (const use of LLM_USES) {
    const u = useRow(p, use, i.phase?.phase);
    const steps = useSteps(p, use, i.routes, i.phase?.phase);
    const primaryCount = use === 'review' && isObj(u.mix) ? Object.values(u.mix).filter(w => typeof w === 'number' && w > 0).length : 1;
    const chain = steps.slice(primaryCount).map(s => s.id).join(' → ') || '-';
    const mix = isObj(u.mix) ? Object.entries(u.mix).map(([k, w]) => `${k} ${String(w)}`).join(' · ') : '-';
    const primary = use === 'implement' ? 'hands table' : use === 'review' ? 'mix' : steps[0]?.id ?? String(u.primary ?? '-');
    L.push(`${pad(use, 11)}${pad(primary, 18)}${pad(chain, 52)}${pad(mix, 34)}${pad(String(u.pays ?? '-'), 14)}${String(u.on_exhausted ?? '-')}`);
  }
  L.push('');
  L.push(...roleShowLines(p, { phase: i.phase ?? null, actors: i.actors ?? [], ...(i.routes ? { routes: i.routes } : {}) }));
  L.push('');
  L.push('hands: difficulty → worker kind (runtime) → model');
  let route: ReturnType<typeof runtimeRouteOf> | null = null;
  try { route = runtimeRouteOf(p); } catch { route = null; }
  const tiers: Obj = derivedHandTiers(p, i.phase?.phase ?? phasePolicyOf(p).default) ?? (isObj(p.hands.tiers) ? p.hands.tiers : {});
  const models = isObj(p.hands.models) ? p.hands.models : {};
  const cc = isObj(p.hands.claude_code) ? p.hands.claude_code : {};
  const ccModel = isObj(cc.launch) ? String((cc.launch as Obj).model ?? '?') : '?';
  const paused = route ? pausedKinds(route, i.nowMs) : [];
  const kindLabel = (k: string, tier: string): string => {
    const tag = paused.includes(k) ? ' [paused]' : '';
    if (k === 'claude-hand') return `claude-hand(claude/${ccModel})${tag}`;
    if (k === 'agy-hand') return `agy-hand(gemini)${tag}`;
    if (k === 'hand-tab' || k === 'remote-hand') return `${k}(${strs(tiers[tier]).map(id => (isObj(models[id]) ? String((models[id] as Obj).model) : id)).join('>')})${tag}`;
    return `${k}${tag}`;
  };
  for (const [t, row] of Object.entries(route?.tiers ?? {})) {
    const w = i.mixWeights?.[t];
    L.push(`  ${pad(t, 10)}${row.map(k => kindLabel(k, t)).join(' → ')}${w ? `   mix ${Object.entries(w).map(([k, v]) => `${k} ${v}`).join(' · ')}` : ''}`);
  }
  for (const [t, row] of Object.entries(route?.p0 ?? {})) L.push(`  ${pad(`P0 ${t}`, 10)}${row.map(k => kindLabel(k, t)).join(' → ')}   (strict order)`);
  for (const x of route?.pause ?? []) L.push(`  pause     ${x.kind} until ${x.until} (${x.untilMs > i.nowMs ? 'active' : 'expired'}) — ${x.why}`);
  try {
    const d = difficultyRulesOf(p);
    L.push(`  difficulty hard ≥ ${d.hardAt} · medium ≥ ${d.mediumAt} · wide > ${d.wideChangeFiles} files · ${d.hotFiles.length} hot files`);
  } catch (e) { L.push(`  difficulty ⚠ ${errMsg(e)}`); }
  L.push('');
  L.push('accounts');
  const providers = isObj(p.accounts.providers) ? p.accounts.providers : {};
  for (const [prov, pp] of Object.entries(providers)) {
    if (!isObj(pp)) continue;
    const accs = isObj(pp.accounts) ? pp.accounts : {};
    const order = strs(pp.order).length ? strs(pp.order) : Object.keys(accs);
    const cells = order.map(name => {
      const a = isObj(accs[name]) ? accs[name] as Obj : {};
      const cap = a.subscription_cap_percent === null ? 'prepaid' : `cap ${String(a.subscription_cap_percent)}%`;
      const credits = a.credits === false ? '' : ` credits ${String(a.credits)} (budget ${String(a.daily_credit_budget ?? '-')} · floor ${String(a.credit_floor ?? '-')})`;
      const never = isObj(a.uses) ? Object.entries(a.uses).filter(([, v]) => v === false).map(([k]) => k) : [];
      return `${name} ${cap}${credits}${never.length ? ` · never ${never.join(',')}` : ''}`;
    });
    L.push(`  ${pad(prov, 13)}${cells.join(' | ')}${typeof pp.weekly_cap_percent === 'number' ? ` · weekly cap ${pp.weekly_cap_percent}%` : ''}`);
  }
  L.push(`  ${pad('fallback', 13)}${strs(p.accounts.fallback).join(' → ') || '-'}`);
  const claude = isObj(p.accounts.claude) && isObj((p.accounts.claude as Obj).accounts) ? (p.accounts.claude as Obj).accounts as Obj : {};
  const fuel = isObj(cc.fuel) ? cc.fuel : {};
  L.push(`  ${pad('claude', 13)}${Object.entries(claude).map(([n, a]) => `${n}(${isObj(a) ? [a.hands ? 'hands' : '', a.review ? 'review' : ''].filter(Boolean).join('+') || '-' : '-'})`).join(' | ')} · stop at ${String(fuel.stop_at ?? '-')} · never overage ${String(fuel.never_overage ?? '-')}`);
  const agy = isObj(p.accounts.agy) ? p.accounts.agy : {};
  const groups = isObj(agy.groups) ? agy.groups : {};
  L.push(`  ${pad('agy', 13)}${Object.entries(groups).map(([g, o]) => {
    const w = isObj(o) && isObj(o.windows) ? o.windows : {};
    return `${g} 5h stop ${String(isObj(w.five_hour) ? (w.five_hour as Obj).stop_at : '-')} · weekly stop ${String(isObj(w.weekly) ? (w.weekly as Obj).stop_at : '-')}`;
  }).join(' | ')} · source ${strs(isObj(groups.gemini) ? (groups.gemini as Obj).source : []).join('→') || '-'} · block ${String(agy.block_min ?? '-')}m`);
  L.push(`  ${pad('forbid', 13)}${strs(p.uses.forbid).join(' · ')} (review · author)`);
  if (i.lint.length) { L.push(''); for (const e of i.lint) L.push(`⚠ ${e}`); }
  return L;
}
