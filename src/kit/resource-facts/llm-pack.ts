// LLM-ROUTING-POLICY-PACK (대표 12-01 08:0x «이 모든 정책이 yaml 로 정리되나요? 구독, 구현, 저작 간 유로 정책, 구독 소진 정책,
// fallback, 구성 비율 등» → «구현»). The ONE reader of graphs/policies/llm/ (accounts.yaml · uses.yaml · hands.yaml).
//
// S: the LLM routing policy lived in five places — llm-accounts.yaml (caps · credits · budgets · floors · order · fallback ·
//    hand_models) · review-mix.yaml · authoring-llm.yaml · claude-hands.yaml · src/seat/model-by-difficulty.ts constants — and
//    the hand runtime allocation (대표 12-01: hard/medium P0 → Claude hands · medium/easy → agy · rest → GLM · codex hands paused)
//    existed only in DSP mail; the agy quota groups were nowhere.
// C: «what does review / authoring / a hard cell run, and what when its subscription is out» had no one answer.
// Q: how does every consumer read one pack without a second source and without each kit changing its parser?
// A: three files, composed here into the views the existing parsers already take (no new parser, no copied value):
//    llm-accounts view (kit/resource-facts/llm-accounts lintPack) · review-mix view (kit/review-mix) · authoring view
//    (kit/authoring-llm) · claude-hands view (kit/claude-hands) · difficulty rules (seat/model-by-difficulty) · runtime route
//    (kit/dispatch). The old file paths are thin aliases (`alias_of`) for one release — read through `readPolicyDoc`.
// 세 얼굴: 관측 = `eln llm policy show` (one table) · 판단 근거 = these three files (lint: llm-pack-lint.ts) · 수복과 인계 = an
//          unreadable / invalid pack names its file and key (errors), never a silent default.
import { isAbsolute, join, resolve } from 'node:path';
import { opsValuesSig } from '../ops-values/live.js';
import { currentSubscriptionPhase, derivedAuthor, derivedHandTiers, derivedImplementFallback, derivedReview, derivedVoiceAgents, loopAgentRegistry, phasePolicyOf, type SubscriptionPhase } from './llm-roles.js';
import { isObj, LLM_PACK_FILES, llmPackDir, llmPackFile, llmPackSig, loadLlmPack, readLlmPackRaw, readOne, type LlmPackRaw } from './llm-pack-reader.js';
import { activePoolOf, type ActivePoolPolicy } from './llm-active-pool.js';

export {
  LLM_PACK_FILES, LLM_PACK_ROLES_FILE, expandCatalogRoutes, llmPackDir, llmPackFile, llmPackMtime,
  llmPackSig, loadLlmPack, packCatalogFile, readLlmPackRaw, resetLlmPackCache, type LlmPackFile, type LlmPackRaw,
} from './llm-pack-reader.js';
export { activePoolOf, filterByActivePool, resolveHandModelAlias, type ActivePoolHandLike, type ActivePoolPolicy } from './llm-active-pool.js';

export type LlmPackView = 'llm-accounts' | 'review-mix' | 'authoring' | 'claude-hands';
type Obj = Record<string, unknown>;

/** The views' cache key: the files ⊕ the live phase (LLM-POLICY-PHASE-HAND-ORDER — a phase change is a new view on the next read,
 *  like a file edit). Consumers that cache a view by signature use this, not llmPackSig. */
export const llmPackViewSig = (dir = llmPackDir()): string => {
  const raw = loadLlmPack(dir).raw;
  return `${llmPackSig(dir)}|${opsValuesSig()}|${raw?.roles ? currentSubscriptionPhase(raw).phase : '-'}`;
};

// ── views (pure) ─────────────────────────────────────────────────────────────────────────────────────────────────────

const useRow = (p: LlmPackRaw, use: string): Obj => {
  const u = isObj(p.uses.uses) ? p.uses.uses : {};
  return isObj(u[use]) ? u[use] as Obj : {};
};
const defined = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** The llm-accounts view (the shape kit/resource-facts/llm-accounts lintPack reads): accounts.yaml without its claude / agy
 *  sections ⊕ hand_models = hands.yaml models · tiers · protect_subscription ⊕ uses.yaml implement.fallback. */
/** phase: the codex subscription phase the derived rows are for (roles.yaml) — omitted = roles.yaml phase.default. */
const phaseOr = (p: LlmPackRaw, phase?: SubscriptionPhase): SubscriptionPhase => phase ?? phasePolicyOf(p).default;
export function composeLlmAccounts(p: LlmPackRaw, phase?: SubscriptionPhase): Obj {
  const { claude: _c, agy: _a, ...rest } = p.accounts;
  const h = p.hands;
  const ph = phaseOr(p, phase);
  const tiers = derivedHandTiers(p, ph) ?? h.tiers;
  const fallback = derivedImplementFallback(p, ph) ?? useRow(p, 'implement').fallback;
  const hm = h.models === undefined && tiers === undefined ? undefined
    : defined({ models: h.models, tiers, fallback, protect_subscription: h.protect_subscription });
  return defined({ ...rest, hand_models: hm, acp_windows: acpWindowCaps(p) });
}

/** ACP-PARITY-FUEL-LEDGER: the caps the guardian fuel ledger levels the ACP-brained subscriptions against — the stop lines the
 *  pack already states, as a used %: claude = hands.yaml claude_code.fuel.stop_at · agy = the strictest accounts.yaml
 *  agy.groups.*.windows.*.stop_at. No stop line = no row (the brain is then not levelled). */
function acpWindowCaps(p: LlmPackRaw): Obj | undefined {
  const share = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;
  const pctOf = (v: number) => Math.round(v * 1000) / 10;
  const out: Obj = {};
  const cc = isObj(p.hands.claude_code) && isObj(p.hands.claude_code.fuel) ? p.hands.claude_code.fuel.stop_at : undefined;
  if (share(cc)) out.claude = { subscription_cap_percent: pctOf(cc) };
  const groups = isObj(p.accounts.agy) && isObj(p.accounts.agy.groups) ? Object.values(p.accounts.agy.groups) : [];
  const stops = groups.flatMap(g => (isObj(g) && isObj(g.windows) ? Object.values(g.windows) : [])).map(w => (isObj(w) ? w.stop_at : undefined)).filter(share);
  if (stops.length) out.agy = { subscription_cap_percent: pctOf(Math.min(...stops)) };
  return Object.keys(out).length ? out : undefined;
}

/** The review-mix view (kit/review-mix parseReviewMixPolicy): uses.yaml review (mix → review_mix · fallback → when_blocked) ⊕
 *  the gemini block minutes from accounts.yaml agy.block_min ⊕ uses.yaml forbid. */
export function composeReviewMix(p: LlmPackRaw, phase?: SubscriptionPhase): Obj {
  const r = useRow(p, 'review');
  const d = derivedReview(p, phaseOr(p, phase));
  const { mix: rawMix, fallback: rawFallback, primary: _p, pays: _pays, on_exhausted: _x, blocked, ...rest } = r;
  const b = isObj(blocked) ? blocked : {};
  // REVIEW-NO-HARDCODED-REVIEWERS B2: a reviewer row `blocked.<r>.usage_limit_account: <account>` takes that account's block_min
  //   (accounts.yaml) as its usage_limit_block_min — the row names the account, no reviewer is named here.
  const composed = Object.fromEntries(Object.entries(b).map(([k, row]) => {
    if (!isObj(row) || typeof row.usage_limit_account !== 'string') return [k, row];
    const { usage_limit_account: acct, ...own } = row;
    const a = isObj(p.accounts[acct as string]) ? p.accounts[acct as string] as Obj : {};
    return [k, { usage_limit_block_min: a.block_min, ...own }];
  }));
  return defined({ version: 1, ...rest, review_mix: d?.mix ?? rawMix, when_blocked: d?.fallback ?? rawFallback, forbid: p.uses.forbid, blocked: composed });
}

/** The authoring view (kit/authoring-llm parseAuthoringPolicy): uses.yaml author (every key) ⊕ forbid. */
export function composeAuthoring(p: LlmPackRaw, phase?: SubscriptionPhase): Obj {
  const { on_exhausted: _x, ...authoring } = useRow(p, 'author');
  // ROLE-MODEL-TIERS-MIX (CEO 12-01 18:3x «저작은 codex 가 있으면 sol 로, 없으면 acp claude opus 로 · acp 채널»): the roles.yaml author
  // column decides the primary — a codex model first = the role path pinned to it (on the subscription) · else the ACP chain.
  const d = derivedAuthor(p, phaseOr(p, phase));
  if (d) return { version: 1, authoring: { ...authoring, primary: d.primary, ...(d.codexModel ? { codex_model: d.codexModel, pays: 'subscription' } : {}) }, forbid: p.uses.forbid };
  return { version: 1, authoring, forbid: p.uses.forbid };
}

/** The claude-hands view (kit/claude-hands parseClaudeHandsPolicy): hands.yaml claude_code ⊕ accounts.yaml claude (home_rule ·
 *  accounts — the one Claude account table). */
export function composeClaudeHands(p: LlmPackRaw): Obj {
  const cc = isObj(p.hands.claude_code) ? p.hands.claude_code : {};
  const cl = isObj(p.accounts.claude) ? p.accounts.claude : {};
  return defined({ version: 1, ...cc, home_rule: cl.home_rule, accounts: cl.accounts });
}

/** uses.yaml loop-voice with its agents table derived from roles.yaml (voice tiers · keys = address and agent id, lower case). */
export function composeLoopVoice(p: LlmPackRaw, registry = loopAgentRegistry()): Obj {
  const row = useRow(p, 'loop-voice');
  const agents = derivedVoiceAgents(p, registry);
  return agents ? { ...row, agents } : row;
}

export function composeView(p: LlmPackRaw, view: LlmPackView, phase?: SubscriptionPhase): Obj {
  switch (view) {
    case 'llm-accounts': return composeLlmAccounts(p, phase);
    case 'review-mix': return composeReviewMix(p, phase);
    case 'claude-hands': return composeClaudeHands(p);
    case 'authoring': return composeAuthoring(p, phase);
  }
}

export interface DifficultyRules { readonly hardAt: number; readonly mediumAt: number; readonly wideChangeFiles: number; readonly hotFiles: readonly string[] }
/** hands.yaml difficulty. Invalid → throws naming the key. */
export function difficultyRulesOf(p: LlmPackRaw): DifficultyRules {
  const d = isObj(p.hands.difficulty) ? p.hands.difficulty : {};
  const bad = (k: string): never => { throw new Error(`llm pack hands.yaml: invalid difficulty.${k}`); };
  const int = (k: string): number => (typeof d[k] === 'number' && Number.isInteger(d[k]) && (d[k] as number) >= 1 ? d[k] as number : bad(k));
  const hot = Array.isArray(d.hot_files) && d.hot_files.every(x => typeof x === 'string' && x.trim()) ? (d.hot_files as string[]).map(x => x.trim()) : bad('hot_files');
  const rules = { hardAt: int('hard_at'), mediumAt: int('medium_at'), wideChangeFiles: int('wide_change_files'), hotFiles: hot };
  if (rules.mediumAt >= rules.hardAt) bad('medium_at (must be below hard_at)');
  return rules;
}

export interface RuntimePause { readonly kind: string; readonly untilMs: number; readonly until: string; readonly why: string }
export interface RuntimeRoute {
  readonly tiers: Readonly<Record<string, readonly string[]>>;
  /** P0 rows (strict order) — a tier absent here uses its tier row. */
  readonly p0: Readonly<Record<string, readonly string[]>>;
  readonly pause: readonly RuntimePause[];
}
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : []);
/** hands.yaml runtimes. Structure only (kind names are checked against dispatch.yaml by kit/dispatch). Invalid → throws. */
export function runtimeRouteOf(p: LlmPackRaw): RuntimeRoute {
  const r = isObj(p.hands.runtimes) ? p.hands.runtimes : {};
  const bad = (k: string): never => { throw new Error(`llm pack hands.yaml: invalid runtimes.${k}`); };
  if (!isObj(p.hands.runtimes)) bad('(missing — the hand runtime allocation)');
  const rows = (v: unknown, at: string, required: boolean): Record<string, string[]> => {
    if (v === undefined && !required) return {};
    if (!isObj(v) || (required && !Object.keys(v).length)) return bad(at);
    return Object.fromEntries(Object.entries(v).map(([t, row]) => [t,
      Array.isArray(row) && row.length && row.every(x => typeof x === 'string' && x.trim()) ? strs(row) : bad(`${at}.${t} (a non-empty list of worker kinds)`)]));
  };
  const pause = (Array.isArray(r.pause) ? r.pause : r.pause === undefined ? [] : bad('pause')).map((x, i) => {
    const o = isObj(x) ? x : bad(`pause[${i}]`);
    const kind = typeof o.kind === 'string' && o.kind.trim() ? o.kind.trim() : bad(`pause[${i}].kind`);
    const until = typeof o.until === 'string' ? o.until : bad(`pause[${i}].until`);
    const untilMs = Date.parse(until);
    if (!Number.isFinite(untilMs)) bad(`pause[${i}].until (a date with its zone)`);
    return { kind, until, untilMs, why: typeof o.why === 'string' ? o.why : '' };
  });
  return { tiers: rows(r.tiers, 'tiers', true), p0: rows(r.p0, 'p0', false), pause };
}
/** Kinds paused at `nowMs` (an expired row is ignored). */
export const pausedKinds = (route: RuntimeRoute, nowMs: number): string[] => route.pause.filter(x => x.untilMs > nowMs).map(x => x.kind);

/** Live `hands.yaml active_pool` reader (returns null if unreadable or absent). */
export function llmActivePool(dir = llmPackDir()): ActivePoolPolicy | null {
  const { raw } = loadLlmPack(dir);
  if (!raw) return null;
  try {
    return activePoolOf(raw);
  } catch {
    return null;
  }
}

/** A composed view of the pack now. No usable pack → throws with the reasons (each consumer already handles its parse error). */
export function llmPackView(view: LlmPackView, dir = llmPackDir()): Obj {
  const { raw, errors } = loadLlmPack(dir);
  if (!raw) throw new Error(`llm policy pack: ${errors.join(' · ') || 'unreadable'}`);
  // LLM-POLICY-PHASE-HAND-ORDER: the live codex subscription phase picks the roles.yaml column (no roles.yaml = as written).
  return composeView(raw, view, raw.roles ? currentSubscriptionPhase(raw).phase : undefined);
}
export const llmDifficultyRules = (dir = llmPackDir()): DifficultyRules => {
  const { raw, errors } = loadLlmPack(dir);
  if (!raw) throw new Error(`llm policy pack: ${errors.join(' · ') || 'unreadable'}`);
  return difficultyRulesOf(raw);
};
export const llmRuntimeRoute = (dir = llmPackDir()): RuntimeRoute => {
  const { raw, errors } = loadLlmPack(dir);
  if (!raw) throw new Error(`llm policy pack: ${errors.join(' · ') || 'unreadable'}`);
  return runtimeRouteOf(raw);
};

/** Read a policy document at `path`; an alias file (`alias_of: llm/…` — the old graphs/policies/*.yaml paths for one release)
 *  resolves to the pack view. A plain file (a test fixture, an old copy) is returned as written. Throws on unreadable YAML. */
export function readPolicyDoc(path: string, view: LlmPackView): unknown {
  const r = readOne(path);
  if (!r.present) throw new Error(`${path} missing`);
  if (r.error || !r.raw) throw new Error(r.error ?? `${path}: not a mapping`);
  // a file of the pack itself (graphs/policies/llm/uses.yaml …) = the pack view, never the raw file
  const dirOf = resolve(path, '..');
  const useRows = r.raw.uses;
  const splitUses = isObj(useRows) && isObj(useRows.review) && 'policy_file' in useRows.review;
  if (LLM_PACK_FILES.some(f => resolve(llmPackFile(f, dirOf)) === resolve(path)) &&
      (splitUses || readLlmPackRaw(dirOf).raw)) return llmPackView(view, dirOf);
  if (typeof r.raw.alias_of !== 'string') return r.raw;
  const target = r.raw.alias_of.trim();
  const dir = resolve(isAbsolute(target) ? target : join(path, '..', target), '..');
  return llmPackView(view, dir);
}

/** The llm-accounts view as YAML text — tests and sims that pin LLM_ACCOUNT_POLICY_PACK to one scratch file write this. */
export function llmAccountsViewYaml(dir = llmPackDir()): string {
  const { stringify } = require('yaml') as typeof import('yaml');
  return stringify(llmPackView('llm-accounts', dir));
}
