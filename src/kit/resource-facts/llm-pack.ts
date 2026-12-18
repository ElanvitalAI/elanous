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
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { CatalogError, catalogDeprecatedAliases, catalogRoute, llmCatalogFile, loadLlmCatalog, type LlmCatalog } from './llm-catalog.js';
import { opsValuesSig, withOpsValues } from '../ops-values/live.js';
import { currentSubscriptionPhase, derivedAuthor, derivedHandTiers, derivedImplementFallback, derivedReview, derivedVoiceAgents, loopAgentRegistry, phasePolicyOf, type SubscriptionPhase } from './llm-roles.js';

export const LLM_PACK_FILES = ['accounts', 'uses', 'hands'] as const;
export type LlmPackFile = typeof LLM_PACK_FILES[number];
export type LlmPackView = 'llm-accounts' | 'review-mix' | 'authoring' | 'claude-hands';
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** roles = graphs/policies/llm/roles.yaml (ROLE-MODEL-TIERS-MIX · optional file: absent = the hand tiers and the review mix are
 *  read as written in hands.yaml / uses.yaml; present = they are derived from it for the phase). */
export interface LlmPackRaw { readonly accounts: Obj; readonly uses: Obj; readonly hands: Obj; readonly roles?: Obj }
/** The optional fourth file. */
export const LLM_PACK_ROLES_FILE = 'roles';
const REVIEW_POLICY_FILE = 'review.yaml';
// Only direct section leaves are allowed. The same set drives both cache invalidation and loading.
const reviewSections = ['reviewers', 'adaptive', 'independence'] as const;
const sectionFile = (key: string) => `review-${key}.yaml`;
const packPolicyFiles = [...LLM_PACK_FILES.map(f => `${f}.yaml`), `${LLM_PACK_ROLES_FILE}.yaml`, REVIEW_POLICY_FILE, ...reviewSections.map(sectionFile)];

const REPO = resolve(import.meta.dir, '../../..');
/** The pack directory. Env LLM_POLICY_PACK_DIR overrides it (tests and sims point it at a scratch copy). */
export const llmPackDir = (): string => process.env.LLM_POLICY_PACK_DIR?.trim() || join(REPO, 'graphs', 'policies', 'llm');
export const llmPackFile = (f: LlmPackFile, dir = llmPackDir()): string => join(dir, `${f}.yaml`);

function readOne(path: string): { present: boolean; raw: Obj | null; error: string | null } {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { present: false, raw: null, error: null } : { present: true, raw: null, error: `${path} unreadable (${code ?? String(e).slice(0, 60)})` };
  }
  try {
    const doc = parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length) return { present: true, raw: null, error: `${path}: ${doc.errors.map(x => x.message).join('; ').slice(0, 200)}` };
    const js = doc.toJS() ?? {};
    return isObj(js) ? { present: true, raw: js, error: null } : { present: true, raw: null, error: `${path}: not a mapping` };
  } catch (e) { return { present: true, raw: null, error: `${path}: ${String(e).slice(0, 200)}` }; }
}

function readReviewUse(uses: Obj, dir: string, errors: string[]): Obj {
  const rows = uses.uses;
  if (!isObj(rows) || !isObj(rows.review)) return uses;
  let review = rows.review;
  if ('policy_file' in rows.review) {
    const path = join(dir, REVIEW_POLICY_FILE);
    if (rows.review.policy_file !== REVIEW_POLICY_FILE || Object.keys(rows.review).length !== 1) {
      errors.push(`${llmPackFile('uses', dir)}: uses.review must reference only ${REVIEW_POLICY_FILE}`);
      return uses;
    }
    const file = readOne(path);
    if (file.raw?.version !== 1 || !isObj(file.raw.review)) {
      errors.push(file.error ?? (file.present ? `${path}: expected version 1 and a review mapping` : `${path} missing`));
      return uses;
    }
    review = file.raw.review;
  }
  for (const key of reviewSections) {
    const ref = review[key];
    if (!isObj(ref) || !('policy_file' in ref)) continue;
    if (ref.policy_file !== sectionFile(key) || Object.keys(ref).length !== 1) {
      errors.push(`review.${key} must reference only ${sectionFile(key)}`);
      continue;
    }
    const path = join(dir, ref.policy_file);
    const file = readOne(path);
    const section = file.raw?.[key];
    if (file.raw?.version !== 1 || !isObj(section) || 'policy_file' in section || Object.keys(file.raw).length !== 2) {
      errors.push(file.error ?? (file.present ? `${path}: expected version 1 and a ${key} mapping without references` : `${path} missing`));
      continue;
    }
    review[key] = section;
  }
  return { ...uses, uses: { ...rows, review } };
}

/** Read the base files and resolve any referenced policy. present false = no pack at all (every file missing) · errors = a file missing, unreadable or not YAML. */
export function readLlmPackRaw(dir = llmPackDir()): { present: boolean; raw: LlmPackRaw | null; errors: string[] } {
  const got = LLM_PACK_FILES.map(f => [f, readOne(llmPackFile(f, dir))] as const);
  if (got.every(([, r]) => !r.present)) return { present: false, raw: null, errors: [`llm policy pack missing (${dir})`] };
  const errors: string[] = [];
  for (const [f, r] of got) {
    if (!r.present) errors.push(`${llmPackFile(f, dir)} missing`);
    else if (r.error) errors.push(r.error);
    else if (r.raw?.version !== 1) errors.push(`${llmPackFile(f, dir)}: version must be 1`);
  }
  const roles = readOne(join(dir, `${LLM_PACK_ROLES_FILE}.yaml`));
  if (roles.present && roles.error) errors.push(roles.error);
  else if (roles.present && roles.raw?.version !== 1) errors.push(`${join(dir, `${LLM_PACK_ROLES_FILE}.yaml`)}: version must be 1`);
  if (errors.length) return { present: true, raw: null, errors };
  const by = Object.fromEntries(got.map(([f, r]) => [f, r.raw!])) as Record<string, Obj>;
  const accounts = withOpsValues('llm/accounts.yaml', by.accounts!) as Obj;
  const uses = readReviewUse(by.uses!, dir, errors);
  // Review's grok ceiling is the same live account ceiling, not a second policy copy.
  const providers = accounts.providers as any;
  if (providers?.grok?.accounts?.default && typeof providers.grok.weekly_cap_percent === 'number') {
    providers.grok.accounts.default.subscription_cap_percent = providers.grok.weekly_cap_percent;
  }
  const review = (uses.uses as any)?.review;
  if (review?.blocked?.grok && typeof providers?.grok?.weekly_cap_percent === 'number') {
    review.blocked.grok.weekly_cap_percent = providers.grok.weekly_cap_percent;
  }
  // OPS-VALUES-LEDGER-DOORS: hands.yaml active_pool.size · models read the ledger overlay (`eln ops-value set llm/hands.yaml#…`).
  const handsDoc = withOpsValues('llm/hands.yaml', by.hands!) as Obj;   // never throws (no ledger = the YAML as written)
  const hands = expandCatalogRoutes(handsDoc, llmPackFile('hands', dir), () => loadLlmCatalog(packCatalogFile(dir)), errors);
  if (errors.length) return { present: true, raw: null, errors };
  return { present: true, raw: { accounts, uses, hands, ...(roles.raw ? { roles: roles.raw } : {}) }, errors: [] };
}

/** The catalog the pack resolves through: env LLM_CATALOG_FILE · else a catalog.yaml beside the pack (a scratch copy) · else the repo's. */
export const packCatalogFile = (dir = llmPackDir()): string | undefined => {
  if (process.env.LLM_CATALOG_FILE?.trim()) return undefined;
  const beside = join(dir, 'catalog.yaml');
  try { statSync(beside); return beside; } catch { return undefined; }
};

/** LLM-CATALOG-ONE (CEO 12-03 05:5x): a hands.yaml model row names a catalog route (`{ route: or-glm }`) — the provider and the model
 *  id come from graphs/policies/llm/catalog.yaml, never from a string in this pack. Rows still written as { provider, model } pass
 *  as they are. A row or tier keyed by a deprecated route alias (an old overlay) is renamed to the current route. Pure over `hands`. */
export function expandCatalogRoutes(hands: Obj, file: string, catalog: () => LlmCatalog, errors: string[]): Obj {
  if (!isObj(hands.models)) return hands;
  let cat: LlmCatalog;
  try { cat = catalog(); } catch (e) {
    const needs = Object.values(hands.models).some(r => isObj(r) && r.route !== undefined);
    if (needs) errors.push(e instanceof CatalogError ? e.message : `${file}: catalog unreadable (${String(e).slice(0, 160)})`);
    return hands;
  }
  const renamed = catalogDeprecatedAliases(cat);
  const name = (id: string): string => renamed[id] ?? id;
  const models: Obj = {};
  for (const [id, row] of Object.entries(hands.models)) {
    if (!isObj(row) || row.route === undefined) { models[name(id)] = row; continue; }
    const { route, ...rest } = row;
    try {
      const r = catalogRoute(String(route), cat);
      models[name(id)] = { provider: r.provider, model: r.modelId, ...rest };
    } catch (e) { errors.push(`${file} models.${id}.route: ${e instanceof CatalogError ? e.problems.join('; ') : String(e).slice(0, 160)}`); }
  }
  const renameList = (v: unknown): unknown => (Array.isArray(v) ? v.map(x => (typeof x === 'string' ? name(x) : x)) : v);
  const tiers = isObj(hands.tiers) ? Object.fromEntries(Object.entries(hands.tiers).map(([t, v]) => [t, renameList(v)])) : hands.tiers;
  return { ...hands, models, ...(tiers !== undefined ? { tiers } : {}) };
}

const statSig = (p: string): string => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}:${s.ino}`; } catch { return '-'; } };
/** The stat signature of the pack's files (a cache key: an edit is seen on the next read). */
export const llmPackSig = (dir = llmPackDir()): string => [...packPolicyFiles.map(f => join(dir, f)),
  packCatalogFile(dir) ?? llmCatalogFile()].map(statSig).join('|');   // the catalog the hands rows resolve through (LLM-CATALOG-ONE)
/** The views' cache key: the files ⊕ the live phase (LLM-POLICY-PHASE-HAND-ORDER — a phase change is a new view on the next read,
 *  like a file edit). Consumers that cache a view by signature use this, not llmPackSig. */
export const llmPackViewSig = (dir = llmPackDir()): string => {
  const raw = loadLlmPack(dir).raw;
  return `${llmPackSig(dir)}|${opsValuesSig()}|${raw?.roles ? currentSubscriptionPhase(raw).phase : '-'}`;
};
/** Latest mtime of the pack's files (0 = none). */
export const llmPackMtime = (dir = llmPackDir()): number => Math.max(0, ...packPolicyFiles.map(f => { try { return statSync(join(dir, f)).mtimeMs; } catch { return 0; } }));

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

/** HANDS-ACTIVE-POOL-WIRE (0.4.3 P1): `hands.yaml active_pool` parsed for DSP hand assignment. */
export interface ActivePoolPolicy {
  readonly size: number;
  readonly models: Readonly<Record<string, number>>;
  readonly spread: 'per-host' | 'any';
  readonly others: 'no-new-cell' | 'allow';
  /** HANDS-POOL-DYNAMIC: may a credits-billed brain hold live seats (`paid: allow`)? default off */
  readonly paid?: 'off' | 'allow';
  readonly modelSpecs: Readonly<Record<string, { readonly provider: string; readonly model: string }>>;
}

/** Parse `hands.yaml active_pool` + `models` table · null when `active_pool` is absent. */
export function activePoolOf(p: LlmPackRaw): ActivePoolPolicy | null {
  if (p.hands.active_pool === undefined) return null;
  const ap = isObj(p.hands.active_pool) ? p.hands.active_pool : null;
  if (!ap) throw new Error('llm pack hands.yaml: invalid active_pool');
  const size = ap.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
    throw new Error('llm pack hands.yaml: invalid active_pool.size');
  }
  const rawModels = isObj(ap.models) ? ap.models : null;
  if (!rawModels) throw new Error('llm pack hands.yaml: invalid active_pool.models');
  const models: Record<string, number> = {};
  let sum = 0;
  for (const [alias, count] of Object.entries(rawModels)) {
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new Error(`llm pack hands.yaml: invalid active_pool.models.${alias}`);
    }
    models[alias.trim().toLowerCase()] = count;
    sum += count;
  }
  // HANDS-POOL-DYNAMIC: models are per-brain caps — Σ ≥ size (an exhausted brain's seats shift to the others).
  if (sum < size) {
    throw new Error(`llm pack hands.yaml: active_pool.models caps (${sum}) < size (${size})`);
  }
  const spread = ap.spread === 'per-host' ? 'per-host' : 'any';
  const others = ap.others === 'allow' ? 'allow' : 'no-new-cell';
  const paid = ap.paid === 'allow' ? 'allow' : 'off';
  const modelSpecs: Record<string, { readonly provider: string; readonly model: string }> = {};
  if (isObj(p.hands.models)) {
    for (const [alias, spec] of Object.entries(p.hands.models)) {
      if (isObj(spec) && typeof spec.provider === 'string' && typeof spec.model === 'string') {
        modelSpecs[alias.trim().toLowerCase()] = {
          provider: spec.provider.trim().toLowerCase(),
          model: spec.model.trim().toLowerCase(),
        };
      }
    }
  }
  return { size, models, spread, others, paid, modelSpecs };
}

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

export interface ActivePoolHandLike {
  readonly seat: string;
  readonly state: 'idle' | 'working' | 'no-pane';
  readonly since?: number;
  readonly judge?: boolean;
  readonly cell?: string;
  readonly runtime?: string;
  readonly model?: string;
  readonly host?: string;
  /** WORKER-UNIFY-V2 profile (§19 · graphs/policies/worker-fleet.yaml profile.brains): how the OBSERVED brain is paced —
   *  own-window = its own subscription window (ACP claude:/agy: hands on any host · any seat name) · active-pool = the eln tab cap. */
  readonly pacedBy?: 'own-window' | 'active-pool';
}

/** Resolve a hand's model string to an alias declared in `hands.yaml models:` (or lowercase token). */
export function resolveHandModelAlias(hand: Pick<ActivePoolHandLike, 'model' | 'runtime'>, pool: ActivePoolPolicy): string | null {
  const raw = (hand.model ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (Object.hasOwn(pool.models, raw) || Object.hasOwn(pool.modelSpecs, raw)) return raw;
  // Pass 1: exact match on model or provider/model (prevents `z-ai/glm-5.3` matching suffix `/glm-5.3` of `glm` before `or-glm`).
  for (const [alias, spec] of Object.entries(pool.modelSpecs)) {
    if (raw === spec.model || raw === `${spec.provider}/${spec.model}`) return alias;
  }
  // Pass 2: suffix match, preferring aliases declared in active_pool.models.
  for (const [alias, spec] of Object.entries(pool.modelSpecs)) {
    if (Object.hasOwn(pool.models, alias) && raw.endsWith(`/${spec.model}`)) return alias;
  }
  for (const [alias, spec] of Object.entries(pool.modelSpecs)) {
    if (raw.endsWith(`/${spec.model}`)) return alias;
  }
  return raw;
}

const isMainSubscriptionHand = (h: Pick<ActivePoolHandLike, 'seat' | 'runtime' | 'pacedBy'>): boolean => {
  const rt = (h.runtime ?? '').trim().toLowerCase();
  if (rt === 'claude-code' || rt === 'claude-hand' || rt === 'agy' || rt === 'agy-hand') return true;
  // the observed brain decides before the seat name (12-03: ACP hands HAND-17/24 on gcp3 read as grok tabs and were capped).
  if (h.pacedBy) return h.pacedBy === 'own-window';
  if (!rt && /^HAND-(?:CC|AGY)(?:$|-)/u.test(h.seat.trim().toUpperCase())) return true;
  return false;
};

const isTerraOrCodexHand = (h: Pick<ActivePoolHandLike, 'runtime' | 'model'>, alias: string | null): boolean => {
  const rt = (h.runtime ?? '').trim().toLowerCase();
  if (rt === 'codex' || rt === 'codex-hand') return true;
  const raw = (h.model ?? '').trim().toLowerCase();
  return alias === 'terra' || raw.includes('terra');
};

/**
 * HANDS-ACTIVE-POOL-WIRE (0.4.3 P1 · DSP):
 * Filters IDLE hands against `hands.yaml active_pool`:
 *   - Claude Code / agy main hands bypass the eln tab cap (paced by their own fuel).
 *   - codex CLI hands receive 0 new cells even when IDLE · an eln terra tab only when `models` names terra (12-02 17:1x).
 *   - eln hand tabs are bounded to `active_pool.size` total and `active_pool.models[alias]` per model
 *     (e.g. grok: 2 + or-glm: 2 = 4), preferring `per-host` spread when configured.
 */
export function filterByActivePool<T extends ActivePoolHandLike>(
  hands: readonly T[],
  hints: Readonly<Record<string, { readonly seat: string }>>,
  pool: ActivePoolPolicy | null,
): { eligible: T[]; excluded: Array<{ seat: string; reason: string }> } {
  if (!pool) return { eligible: [...hands], excluded: [] };
  const hintedSeats = new Set(Object.values(hints).map((h) => h.seat.toUpperCase()));
  const usedByModel: Record<string, number> = {};
  const hostsByModel: Record<string, Set<string>> = {};
  let usedTotal = 0;

  for (const h of hands) {
    if (h.judge || h.state === 'no-pane' || isMainSubscriptionHand(h)) continue;
    const active = h.state === 'working' || Boolean(h.cell) || hintedSeats.has(h.seat.toUpperCase());
    if (!active) continue;
    const alias = resolveHandModelAlias(h, pool);
    if (alias && Object.hasOwn(pool.models, alias)) {
      usedByModel[alias] = (usedByModel[alias] ?? 0) + 1;
      usedTotal += 1;
      if (h.host) (hostsByModel[alias] ??= new Set()).add(h.host.toLowerCase());
    }
  }

  const eligible: T[] = [];
  const excluded: Array<{ seat: string; reason: string }> = [];
  const idleElnCandidates: Array<{ hand: T; alias: string }> = [];

  for (const h of hands) {
    if (h.judge || h.state !== 'idle' || h.cell || hintedSeats.has(h.seat.toUpperCase())) {
      eligible.push(h);
      continue;
    }
    if (isMainSubscriptionHand(h)) {
      eligible.push(h);
      continue;
    }
    const alias = resolveHandModelAlias(h, pool);
    // 대표 12-02 17:1x «codex 테라 모델로 손탭들 세트»: an eln tab on terra takes cells when the pool names terra (uses.yaml
    // terra.hands_when: subscription — lint) · a codex CLI hand stays out (hands.yaml runtimes.pause codex-hand).
    const rtCodex = ['codex', 'codex-hand'].includes((h.runtime ?? '').trim().toLowerCase());
    if (isTerraOrCodexHand(h, alias) && (rtCodex || !(alias && Object.hasOwn(pool.models, alias)))) {
      excluded.push({ seat: h.seat, reason: `active_pool: ${alias ?? h.runtime ?? 'terra'} excluded (no-new-cell)` });
      continue;
    }
    if (!alias || !Object.hasOwn(pool.models, alias) || (pool.models[alias] ?? 0) <= 0) {
      if (pool.others === 'no-new-cell') {
        excluded.push({ seat: h.seat, reason: `active_pool: model ${alias ?? 'unknown'} not in active_pool (${Object.keys(pool.models).join('·')})` });
        continue;
      }
      eligible.push(h);
      continue;
    }
    idleElnCandidates.push({ hand: h, alias });
  }

  const remaining = [...idleElnCandidates];
  while (remaining.length > 0) {
    remaining.sort((a, b) => {
      if (pool.spread === 'per-host') {
        const aNewHost = a.hand.host && !(hostsByModel[a.alias]?.has(a.hand.host.toLowerCase())) ? 0 : 1;
        const bNewHost = b.hand.host && !(hostsByModel[b.alias]?.has(b.hand.host.toLowerCase())) ? 0 : 1;
        if (aNewHost !== bNewHost) return aNewHost - bNewHost;
      }
      return (a.hand.since ?? Number.MAX_SAFE_INTEGER) - (b.hand.since ?? Number.MAX_SAFE_INTEGER)
        || a.hand.seat.localeCompare(b.hand.seat);
    });
    const next = remaining.shift()!;
    const cap = pool.models[next.alias] ?? 0;
    const used = usedByModel[next.alias] ?? 0;
    if (usedTotal >= pool.size || used >= cap) {
      excluded.push({ seat: next.hand.seat, reason: `active_pool: ${next.alias} cap reached (${used}/${cap} · total ${usedTotal}/${pool.size})` });
      continue;
    }
    usedByModel[next.alias] = used + 1;
    usedTotal += 1;
    if (next.hand.host) (hostsByModel[next.alias] ??= new Set()).add(next.hand.host.toLowerCase());
    eligible.push(next.hand);
  }

  return { eligible, excluded };
}

// ── the cached pack ─────────────────────────────────────────────────────────────────────────────────────────────────

let cache: { key: string; raw: LlmPackRaw | null; errors: string[] } | null = null;
/** The pack now (cached by the files' stat signature — an edit is seen on the next read). Never throws. */
export function loadLlmPack(dir = llmPackDir()): { raw: LlmPackRaw | null; errors: string[]; dir: string } {
  const key = `${dir}|${llmPackSig(dir)}|${opsValuesSig()}`;
  if (cache?.key !== key) { const r = readLlmPackRaw(dir); cache = { key, raw: r.raw, errors: r.errors }; }
  return { raw: cache.raw, errors: cache.errors, dir };
}
export function resetLlmPackCache(): void { cache = null; }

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
