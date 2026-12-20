// MODEL-BY-DIFFICULTY (CEO 11-27 07:3x · 12 of 19 hands on glm-5.3, 7 on terra, whatever the cell) — the model follows
// the cell: a deterministic difficulty score from facts → hard / medium / easy → terra / luna / glm, written as the
// seat's model directive when the cell is assigned or claimed. The hand's TUI applies it at its next turn start as an
// in-session provider switch (the same selection `/provider use` sets) — the same tab, no relaunch.
//
// 세 얼굴: 관측 = the directive file (seat-model/<SEAT>.json: tier · model · reasons · note) ⊕ the assignment mail line
//          «model: <tier> → <provider>/<model> (<reasons>)» ⊕ `seat.model-directive` / `seat.model-applied` log rows ·
//          인지 = facts only — target paths (hot files · count · security-4), cell id tokens (RED · TSC), prior attempts,
//          a stale base — never the title prose ·
//          수복과 인계 = an account over its cap → one tier down with a note, never a stall; glm is the floor.
import { catalogRoute } from '../kit/resource-facts/llm-catalog.js';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { security4Hits } from '../judge-butler/done-when.js';
import { capOf } from '../kit/resource-facts/index.js';
import { llmDifficultyRules, type DifficultyRules } from '../kit/resource-facts/llm-pack.js';
import { isSeatCoordinator, liveSeatUse, seatUseOf, type SeatRolesPolicy } from '../kit/seat-area/index.js';

export type DifficultyTier = 'hard' | 'medium' | 'easy';

// LLM-ROUTING-POLICY-PACK (CEO 12-01 08:0x): the thresholds and the hot-file list are graphs/policies/llm/hands.yaml `difficulty`
// (were the code constants DIFFICULTY_HARD_AT 5 · DIFFICULTY_MEDIUM_AT 2 · WIDE_CHANGE_FILES 5 · HOT_FILES — source: the
// MODEL-BY-DIFFICULTY brief, coordinator 11-27 07:4x · CEO 11-27 hot list). Read through kit/resource-facts/llm-pack (cached by
// the files' stat signature). `rules` lets a test or a sim pass its own.
export type { DifficultyRules } from '../kit/resource-facts/llm-pack.js';
export const difficultyRules = (): DifficultyRules => llmDifficultyRules();

export interface DifficultyFacts {
  readonly cellId: string;
  readonly paths: readonly string[];
  /** Earlier assignments of this cell that did not finish it (re-assignments). */
  readonly priorAttempts?: number;
  /** The cell's PR is behind main and needs a rebase. */
  readonly staleBase?: boolean;
}

export interface Difficulty { readonly score: number; readonly tier: DifficultyTier; readonly reasons: readonly string[] }

const isHot = (p: string, hot: readonly string[]) => hot.some(h => (h.endsWith('/') ? p.includes(h) : p === h || p.endsWith(`/${h}`)));
const isEasyPath = (p: string) => p.startsWith('docs/') || p.endsWith('.md') || /\.test\.tsx?$/u.test(p) || p.startsWith('test/');

/** The difficulty of a cell from facts. Docs/tests-only cells with no other risk are easy. */
export function cellDifficulty(f: DifficultyFacts, rules: DifficultyRules = difficultyRules()): Difficulty {
  const reasons: string[] = []; let score = 0;
  const hot = f.paths.filter(p => isHot(p, rules.hotFiles));
  if (hot.length) { score += rules.hardAt + Math.min(2, hot.length - 1); reasons.push(`hot ${hot.slice(0, 3).join(',')}`); }
  const sec = security4Hits(f.paths);
  if (sec.length) { score += 3; reasons.push(`security-4 ${sec[0]}`); }
  if (f.paths.length > rules.wideChangeFiles) { score += 2; reasons.push(`${f.paths.length} files`); }
  else if (f.paths.length > 2) { score += 1; reasons.push(`${f.paths.length} files`); }
  const tokens = f.cellId.toUpperCase().split(/[-_]/u);
  if (tokens.includes('RED') || tokens.includes('TSC')) { score += 3; reasons.push('RED/tsc fix'); }
  if (f.staleBase) { score += 1; reasons.push('stale base'); }
  if ((f.priorAttempts ?? 0) > 0) { score += 2 * Math.min(2, f.priorAttempts!); reasons.push(`${f.priorAttempts} prior attempt(s)`); }
  const easyOnly = f.paths.length > 0 && f.paths.every(isEasyPath);
  const tier: DifficultyTier = score >= rules.hardAt ? 'hard' : score >= rules.mediumAt && !(easyOnly && score < 3) ? 'medium' : 'easy';
  if (!reasons.length) reasons.push(easyOnly ? 'docs/tests only' : f.paths.length ? 'small change' : 'no target paths');
  return { score, tier, reasons };
}

export interface HandModel { readonly tier: DifficultyTier; readonly provider: string; readonly model: string }

// LLM-CATALOG-ONE (CEO 12-03 05:5x «LLM 하드코딩 제거»): the code default's rows come from catalog.yaml (defaults hand.* → a route's
// provider ⊕ model id) — no model string here.
const handRoute = (slot: string): { readonly provider: string; readonly model: string } => { const r = catalogRoute(slot); return { provider: r.provider, model: r.modelId }; };
const TERRA = handRoute('hand.terra');
const LUNA = handRoute('hand.luna');
// GLM-NAME (11-27 · verified from the live hands): the glm hands run provider `glm` (Z.ai Coding Plan direct · model
// `glm-5.3` — `models.context-window family-fallback {provider: glm, modelId: glm-5.3}` · hand titles «… · glm»).
const GLM = handRoute('hand.glm');
// GLM-QUOTA (11-27 · status line «glm 5h 0% · week 100% ⚠»): past the Z.ai plan's cap the same model through OpenRouter
// (prepaid credits · auto top-up) — ZAI_OPENROUTER_FALLBACK_MODEL; OpenRouter out too → step UP to luna, never a stall.
const OR_GLM = handRoute('hand.or-glm');

/** Tier → the models to try — the code default used only when the pack has no `hand_models` (the pre-11-30 plan). The live
 *  order is graphs/policies/llm/hands.yaml `tiers` (HAND-MODEL-MIX CEO 11-30: flash · glm before codex). */
export const TIER_CHAIN: Readonly<Record<DifficultyTier, readonly { provider: string; model: string }[]>> = {
  hard: [TERRA, LUNA, GLM, OR_GLM],
  medium: [LUNA, GLM, OR_GLM, TERRA],
  easy: [GLM, OR_GLM, LUNA],
};
/** The first choice of each tier (the plan without budget pressure). */
export const TIER_MODEL: Readonly<Record<DifficultyTier, HandModel>> = {
  hard: { tier: 'hard', ...TERRA }, medium: { tier: 'medium', ...LUNA }, easy: { tier: 'easy', ...GLM },
};
// 출처: CEO 11-27 «codex team/third ~95%» — an account at or above this share used is not given new cells.
// RESOURCE-FACTS-FROM-LEDGER: the cap is a resource fact (policy file `caps.accountCap` · default in kit/resource-facts).
export const accountCap = (): number => capOf('accountCap');

// FALLBACK-SUBSCRIPTION-FIRST (0.3.39 P0 · CEO 11-28 12:3x «구독 여유 → 유료 크레딧»): 11-27 21:59 HAND-ELN-TA went to paid
// openrouter/z-ai/glm-5.3 when the zai week hit 100 % while codex team (11 %) and third (3 %) had headroom — the chain was one
// list walked once, so the paid entry right after glm won. Now the list is walked once per policy step: every subscription
// with headroom first, then paid credits — the steps, lists and payers are the pack's `hand_models` (YAML), this is the default.
export type HandUse = 'implementation' | 'review' | 'judge' | 'chat';
export type HandFallbackStep = 'subscription-headroom' | 'credits-by-balance';
export interface HandPlanModel { readonly provider: string; readonly model: string; readonly accounts: string; readonly uses: Readonly<Record<HandUse, boolean>>; /** hands.yaml models key (the mix.yaml member name) */ readonly id?: string }
export interface HandPlan {
  readonly tiers: Readonly<Record<DifficultyTier, readonly HandPlanModel[]>>; readonly fallback: readonly HandFallbackStep[]; readonly source: 'pack' | 'code';
  /** codex 보호 (pack hand_models.protect_subscription): in `tiers`, the models `payers` bill come after every other model's steps. */
  readonly protect?: { readonly payers: readonly string[]; readonly tiers: readonly DifficultyTier[]; readonly unlessPaceBelow?: number } | null;
}
const ALL_USES = { implementation: true, review: true, judge: true, chat: true, authoring: true } as const;
const NO_REVIEW = { ...ALL_USES, review: false } as const;
const payerOf = (m: { provider: string }) => (m.provider === GLM.provider ? 'zai' : m.provider);
const codeModel = (m: { provider: string; model: string }): HandPlanModel => ({ ...m, accounts: payerOf(m), uses: m.model.includes('glm') ? NO_REVIEW : ALL_USES });
export const CODE_HAND_PLAN: HandPlan = {
  tiers: { hard: TIER_CHAIN.hard.map(codeModel), medium: TIER_CHAIN.medium.map(codeModel), easy: TIER_CHAIN.easy.map(codeModel) },
  fallback: ['subscription-headroom', 'credits-by-balance'], source: 'code',
};

/** The hand plan now: the pack's `hand_models` (repo pack ⊕ live overlay) when stated, else the code default. */
export function handPlan(): HandPlan {
  try {
    const { loadLlmAccountPack } = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
    const hm = loadLlmAccountPack().pack?.handModels;
    if (!hm) return CODE_HAND_PLAN;
    const list = (t: DifficultyTier) => hm.tiers[t].map(id => ({ id, m: hm.models[id]! })).map(({ id, m }) => ({ provider: m.provider, model: m.model, accounts: m.accounts, uses: m.uses, id }));
    return { tiers: { hard: list('hard'), medium: list('medium'), easy: list('easy') }, fallback: hm.fallback, source: 'pack', protect: hm.protectSubscription };
  } catch { return CODE_HAND_PLAN; }
}

/** Does `payer` (a pack provider) bill through a subscription window? From the pack (any account with a cap); no pack → every
 *  payer but OpenRouter (prepaid only). */
function livePaysBySubscription(payer: string): boolean {
  try {
    const { loadLlmAccountPack } = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
    const pp = loadLlmAccountPack().pack?.providers[payer];
    if (pp) return Object.values(pp.accounts).some(a => a.capPercent !== null);
  } catch { /* code default below */ }
  return payer !== 'openrouter';
}
/** May `payer` spend credits now? The llm-accounts decision (credits knob · routable — safety stops included); no pack → only
 *  a prepaid-only payer (OpenRouter), the pre-pack behavior. */
function liveCreditsAllowed(payer: string): boolean {
  try {
    const { decidedCreditAccounts } = require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js');
    const accs = decidedCreditAccounts(payer, 'model-by-difficulty');
    if (accs) return accs.length > 0;
  } catch { /* code default below */ }
  return payer === 'openrouter';
}

export interface PickHandOptions {
  /** what the seat serves (default implementation) — a model whose `uses` say no is never picked (review → never GLM) */
  readonly use?: HandUse;
  readonly plan?: HandPlan;
  /** does this payer bill through a subscription window? (default: the pack) */
  readonly paysBySubscription?: (payer: string) => boolean;
  /** may this payer spend credits now? (default: the llm-accounts decision) */
  readonly creditsAllowed?: (payer: string) => boolean;
  /** LLM-SUBSCRIPTION-PACING (mix.yaml): the draw seed (the cell id) — with it the tier's mix row (base × pace × phase) picks
   *  which model goes first; the rest keep the plan order. Absent = the plan order as written. */
  readonly seed?: string;
  /** The effective weights (member → %) instead of the live mix.yaml row — null = no mix (tests and sims pass literals). */
  readonly mix?: Readonly<Record<string, number>> | null;
  /** A payer's subscription pace (mix.yaml · best account) — protect_subscription.unless_pace_below reads it. Default: live for the
   *  live plan · null (unknown → protected as before) for an injected plan. */
  readonly paceOf?: (payer: string) => number | null;
}

/** Policy-driven tier lookup for a model (never hardcoded to legacy model names). Returns the highest tier listing it, or null. */
export function tierOfPolicyModel(m: { readonly provider: string; readonly model: string }, plan: HandPlan = handPlan()): DifficultyTier | null {
  for (const tier of ['hard', 'medium', 'easy'] as const) {
    if (plan.tiers[tier].some(entry => entry.provider === m.provider && entry.model === m.model)) return tier;
  }
  return null;
}

/**
 * The model for a tier under the account budgets: `usedShare(provider)` = the provider's used share (0..1; 1 = out of
 * credit), null = unknown (allowed, explicitly noted). The tier's list is walked once per fallback step (subscription with
 * headroom → paid credits); the first model a step accepts wins and the step is noted. Nothing accepted → explicit `none`
 * (no paid bypass · no directive).
 */
/** No acceptable model (Terra #40656 r1 ④⑤): every candidate refused or forbidden for the use — never a paid bypass, never a
 *  forbidden model. The caller writes no directive (the hand keeps its current model) and logs the note. */
export interface NoHandModel { readonly none: true; readonly tier: DifficultyTier; readonly note: string; readonly provider?: undefined; readonly model?: undefined; readonly via?: undefined }
export type HandPick = (HandModel & { readonly note?: string; readonly via?: HandFallbackStep; readonly none?: undefined }) | NoHandModel;

export function pickHandModel(tier: DifficultyTier, usedShare: (provider: string) => number | null, opts: PickHandOptions = {}): HandPick {
  const plan = opts.plan ?? handPlan();
  const use = opts.use ?? 'implementation';
  const subscription = opts.paysBySubscription ?? livePaysBySubscription;
  const creditsOk = opts.creditsAllowed ?? liveCreditsAllowed;
  const cap = accountCap();
  const skipped: string[] = [];
  const say = (line: string) => { if (!skipped.includes(line)) skipped.push(line); };
  let chain = plan.tiers[tier].filter(m => { if (m.uses[use] === false) { say(`${m.provider}/${m.model} never for ${use}`); return false; } return true; });
  // LLM-SUBSCRIPTION-PACING: the tier's mix row (mix.yaml hand-<tier> · base × pace × eln phase) draws the first model per cell;
  // the plan's own order follows (a zero-weight member — its window at cap — goes last). No seed / no row = the plan order.
  let mixW: Readonly<Record<string, number>> | null = null;
  if (opts.seed) {
    if (opts.mix !== undefined) mixW = opts.mix;
    else if (!opts.plan) { try { mixW = (require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js')).liveMixWeights(`hand-${tier}`); } catch { mixW = null; } }
    if (mixW) chain = (require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js')).mixedOrder(chain, m => m.id ?? m.model, mixW, opts.seed).order;
  }
  // Terra #40656 r1 ⑤: no model may serve this use → none — a forbidden model is never returned
  if (!chain.length) return { none: true, tier, note: `budget: no model of ${tier} may serve ${use} (${skipped.join(' · ')}) — no directive` };
  // LLM-ACCOUNT-POLICY-YAML: a level/override `tier_down` on every routable account of the tier's first provider steps one model
  // down (the list's next entry) before any budget check — in every step.
  let start = 0;
  if (chain.length > 1) {
    let down: string | null = null;
    try { down = (require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js')).decidedProviderTierDown(chain[0]!.provider); } catch { down = null; }
    if (down) { say(`${chain[0]!.provider}/${chain[0]!.model} tier_down (${down.slice(0, 120)})`); start = 1; }
  }
  const shareOf = (p: string): number | null => { try { return usedShare(p); } catch { return null; } };
  // unknown usage is allowed (pre-pack rule) but said as unknown — never claimed as headroom (Terra #40656 r1 should-fix)
  const headroom = (m: HandPlanModel): 'yes' | 'unknown' | 'no' => {
    const used = shareOf(m.provider);
    if (used === null) return 'unknown';
    // LLM-CURVE-BYPASS-PATHS: under the account cap but turned off by the usage curve = no headroom.
    const curve = (require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js')).curveFactorFor(m.provider, used * 100);
    if (used < cap && curve > 0) return 'yes';
    if (used < cap) { say(`${m.provider} at ${Math.round(used * 100)}% — usage curve ×0`); return 'no'; }
    say(`${m.provider} at ${Math.round(used * 100)}% (cap ${Math.round(cap * 100)}%)`);
    return 'no';
  };
  // HAND-MODEL-MIX codex 보호 (OP 11-30): in a protected tier the protected payers' models are a second pass — every other model
  // of the tier gets both steps first (OpenRouter credits before codex headroom); the general fallback order is untouched.
  const rest = chain.slice(start);
  // A live mix row replaces codex 보호: the pace (mix.yaml) is what keeps a subscription from running out early. Without one, a
  // protected payer burning slower than protect_subscription.unless_pace_below is not put last (대표 12-02 17:2x — protect never
  // fights the pace rule: an under-used codex window is used, not saved).
  const paceOf = opts.paceOf ?? (opts.plan ? () => null : (p: string) => { try { return (require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js')).livePayerPace(p); } catch { return null; } });
  const below = plan.protect?.unlessPaceBelow;
  const guarded = !mixW && plan.protect && plan.protect.tiers.includes(tier)
    // HAND-BRAIN-KEEP-SUB (대표 12-03 17:5x «codex 사용량을 거의 안 썼다»): an UNKNOWN pace (a host whose codex usage read fails —
    // mbp · minih) is not «burning fast»: unknown → subscription first, the same rule as a stale guardian sample.
    ? plan.protect.payers.filter(p => { if (!rest.some(m => m.accounts === p)) return false; if (below === undefined) return true; const pc = paceOf(p); if (pc === null) { say(`${p} pace unknown — not protected`); return false; } if (pc < below) { say(`${p} pace ${pc} < ${below} — not protected`); return false; } return true; })
    : [];
  const kept = rest.filter(m => guarded.includes(m.accounts));
  const passes = kept.length ? [rest.filter(m => !guarded.includes(m.accounts)), kept] : [rest];
  const keptPayers = [...new Set(kept.map(m => m.accounts))].join(',');
  const roomOf = (step: HandFallbackStep, m: HandPlanModel): 'yes' | 'unknown' | 'no' => {
    const bySub = subscription(m.accounts);
    return step === 'subscription-headroom' ? (bySub ? headroom(m) : 'no')
      // credits: a prepaid-only payer needs its balance (usedShare 1 = gone) · a subscription payer needs the decision's credit route
      : !creditsOk(m.accounts) ? 'no' : bySub ? 'yes' : headroom(m);
  };
  // HAND-BRAIN-KEEP-SUB (d): protection orders a payer after the OTHER SUBSCRIPTIONS of the tier, never after paid credits — the
  // step is the outer loop (every pass tries subscription headroom before any pass tries credits). Was: pass outer → the
  // protected codex subscription came after OpenRouter credits (paid GLM while codex had headroom).
  for (const step of plan.fallback) {
    for (const [pass, models] of passes.entries()) {
      for (const m of models) {
        const room = roomOf(step, m);
        if (room === 'no') continue;
        // HAND-MODEL-MIX: the tier is the cell's difficulty (the plan row walked), never guessed from the model name — a medium cell
        // on glm stays «medium» in the directive · mail line · fingerprint.
        const picked = { tier, provider: m.provider, model: m.model };
        const guard = kept.length && pass === 0 ? `${keptPayers} protected` : null;
        // (d) never silently paid while a subscription has room: a credits pick names the subscription the fallback order skipped.
        const subRoom = step === 'subscription-headroom' ? null
          : rest.find(x => x !== m && subscription(x.accounts) && (shareOf(x.provider) ?? 0) < cap) ?? null;
        const paidWhy = subRoom ? `paid credits — ${subRoom.provider}/${subRoom.model} has subscription room but the fallback order (${plan.fallback.join(' → ')}) puts credits first` : null;
        const why = step === 'subscription-headroom' ? (room === 'unknown' ? 'subscription — usage unknown' : 'subscription headroom')
          : paidWhy ?? (room === 'unknown' ? `paid credits — balance unknown${guard ? ` · ${guard}` : ''}` : guard ? `paid credits — ${guard}` : 'paid credits — no subscription headroom');
        if (paidWhy) { try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('seat', 'hand-model.paid-over-subscription', { tier, use, picked: `${m.provider}/${m.model}`, subscription: `${subRoom!.provider}/${subRoom!.model}`, fallback: plan.fallback.join('>') }, { level: 'warn' }); } catch { /* observation only */ } }
        const first = m === chain[0];
        if (first && !skipped.length) {
          // FUEL-KEYS-R3-EDGES (#40656 r3): first candidate with unknown usage (null) still records an explicit unknown-usage note.
          return room === 'unknown'
            ? { ...picked, via: step, note: `budget: ${m.provider}/${m.model} (${why})` }
            : { ...picked, via: step };
        }
        return { ...picked, via: step, note: `budget: ${skipped.join(' · ')} → ${m.provider}/${m.model} (${why})` };
      }
    }
  }
  // Terra #40656 r1 ④: never the list's last as a bypass — that was a paid model whose credits were just refused
  return { none: true, tier, note: `budget: no candidate (${skipped.join(' · ') || 'every step refused'}) — no paid bypass · no directive` };
}

// ── the seat directive (written by assign/claim · applied by the hand's TUI at turn start) ─────────────────────
export interface SeatModelDirective extends HandModel {
  readonly seat: string; readonly cell: string; readonly score: number; readonly reasons: readonly string[];
  readonly note?: string; readonly by: string; readonly at: string;
}

export const seatModelPath = (root: string, seat: string) => join(root, 'seat-model', `${seat.toUpperCase().replace(/[^A-Z0-9._-]/gu, '_')}.json`);

export function writeSeatModelDirective(root: string, d: SeatModelDirective): void {
  if (isSeatCoordinator(d.seat)) return;
  const path = seatModelPath(root, d.seat);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(d)}\n`);
  renameSync(`${path}.tmp`, path);
}

/**
 * No acceptable model (Terra #40656 r2 ③ · OP 결정 11-28): neither block the work nor go paid — the seat's OLD directive file is
 * removed, so its hand returns to the seat's own default (subscription) model at its next turn (applySeatModelDirective clears
 * the session selection), one warn log, and ONE fuel case per seat (kit/case-ledger · domain fuel-no-model · owner OP).
 * Returns whether an old directive was removed.
 */
export function noModelFallback(input: {
  root: string; seat: string; cell: string; note: string; by: string; now: Date;
  /** Test seam for injecting directive removal failures (default: rmSync). */
  remove?: (path: string) => void;
}): boolean {
  const path = seatModelPath(input.root, input.seat);
  let existed = false;
  let removed = false;
  let removeError: string | null = null;
  try { readFileSync(path); existed = true; } catch { existed = false; }
  if (existed) {
    try {
      (input.remove ?? ((p: string) => rmSync(p, { force: true })))(path);
      removed = true;
    } catch (err) {
      removed = false;
      removeError = err instanceof Error ? err.message : String(err);
    }
  }
  const directiveState = removeError ? `remove failed (${removeError})` : removed ? 'removed → seat default model' : 'none';
  try {
    (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log(
      'seat',
      'seat.model-directive-cleared',
      { seat: input.seat.toUpperCase(), cell: input.cell, removed, ...(removeError ? { removeError } : {}), note: input.note, by: input.by },
      { level: removeError ? 'error' : 'warn' },
    );
  } catch { /* observation only */ }
  try {
    const { openCase } = require('../kit/case-ledger/index.js') as typeof import('../kit/case-ledger/index.js');
    openCase(input.root, { domain: 'fuel-no-model', id: `no-model:${input.seat.toUpperCase()}`, subject: `${input.seat.toUpperCase()} — no acceptable hand model`, owner: 'OP', slaMin: 60, by: input.by,
      why: `${input.note} · old directive ${directiveState} · cell ${input.cell}`.slice(0, 300) }, input.now);
  } catch { /* the case is observation — routing never blocks */ }
  return removed;
}

export function readSeatModelDirective(root: string, seat: string): SeatModelDirective | null {
  try {
    const d = JSON.parse(readFileSync(seatModelPath(root, seat), 'utf8')) as SeatModelDirective;
    return typeof d.provider === 'string' && typeof d.model === 'string' && typeof d.at === 'string' ? d : null;
  } catch { return null; }
}

// Both turn hooks see the same file. Report each ignored revision once per process, even across session changes.
const ignoredAt = new Map<string, string>();
export function applicableSeatModelDirective(root: string, seat: string): SeatModelDirective | null {
  const d = readSeatModelDirective(root, seat);
  if (!d || !isSeatCoordinator(seat)) return d;
  const path = seatModelPath(root, seat);
  if (ignoredAt.get(path) !== d.at) {
    ignoredAt.set(path, d.at);
    try {
      (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('seat', 'coord-directive-ignored',
        { seat, cell: d.cell, at: d.at, by: d.by });
    } catch { /* observation never blocks a turn */ }
  }
  return null;
}

/** MODEL-PICK-USE-FROM-ROLE (Terra #40656 r2 ② FU): resolve `pickHandModel`'s `use` from the seat-role ledger fact
 *  (graphs/policies/seat-roles.yaml via kit/seat-area — never keyword grounding over seat names). */
export function seatUseFor(seat: string, seatRoles?: SeatRolesPolicy): HandUse {
  return seatRoles ? seatUseOf(seat, seatRoles) : liveSeatUse(seat);
}

/** Compute and describe the directive for a seat taking a cell. */
/** null = no acceptable model (budget/use) — no directive is written; the hand keeps its model; logged as seat.model-directive-none. */
export function directiveFor(input: { seat: string; cell: string; facts: DifficultyFacts; usedShare: (provider: string) => number | null; by: string; now: Date; pick?: PickHandOptions; seatRoles?: SeatRolesPolicy }): SeatModelDirective | null {
  if (isSeatCoordinator(input.seat, input.seatRoles)) return null;
  const d = cellDifficulty(input.facts);
  const use = input.pick?.use ?? seatUseFor(input.seat, input.seatRoles);
  const m = pickHandModel(d.tier, input.usedShare, { seed: input.cell, ...input.pick, use });
  if (m.none) {
    try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('seat', 'seat.model-directive-none', { seat: input.seat.toUpperCase(), cell: input.cell, tier: m.tier, note: m.note, by: input.by }, { level: 'warn' }); } catch { /* observation only */ }
    return null;
  }
  return { seat: input.seat.toUpperCase(), cell: input.cell, tier: m.tier, provider: m.provider, model: m.model, score: d.score, reasons: d.reasons,
    ...(m.note ? { note: m.note } : {}), by: input.by, at: input.now.toISOString() };
}

// HAND-MODEL-MIX (CEO 11-30 08:0x «난이도별로 배정») — the model directive is written by the ONE claim row every `work next` door
// shares (CLI · TUI knock · dsp/steward/idle-wake claim-for · board walk — steward/space/work-next-cli record), not only
// by the CLI: before, the knock and claim-for doors claimed a cell and left the hand on its previous model, and the claim
// event's fingerprint had no model.
// 세 얼굴: 관측 = seat-model/<SEAT>.json ⊕ `seat.model-directive` (via claim) ⊕ the claim work event's `model` ·
//          인지 = cellDifficulty over the cell's target paths ⊕ prior attempts · pickHandModel over the pack's hand_models ·
//          수복과 인계 = no acceptable model → noModelFallback (old directive removed · one fuel case) · never blocks the claim.
const claimModels = new Map<string, { at: number; out: ClaimModel }>();
const CLAIM_MODEL_MEMO_MS = 60_000; // not-policy: the claim row and the CLI's print of the same claim are one call — a later re-claim recomputes
export interface ClaimModel { readonly line: string; readonly model?: string }
export interface ClaimModelOptions {
  /** instance root of the directive (the caller's effectiveInstanceRoot) */
  readonly root: string;
  readonly by?: string;
  /** used share per provider (default liveUsedShare — the status line snapshot) */
  readonly usedShare?: (provider: string) => number | null;
  readonly priorAttempts?: (cell: string) => number;
  readonly pick?: PickHandOptions;
  /** Optional seat-role ledger override (default: graphs/policies/seat-roles.yaml via liveSeatRoles). */
  readonly seatRoles?: SeatRolesPolicy;
  readonly now?: Date;
}
/** The model directive for `seat` claiming `cellId` — written once per claim · the mail line and the fingerprint
 *  `provider/model` (absent = no acceptable model). Never throws (null = routing unavailable). */
export function claimModelDirective(seat: string, cellId: string, cell: { readonly title: string; readonly body?: string; readonly doneCriterion?: string } | undefined, opts: ClaimModelOptions): ClaimModel | null {
  try {
    if (isSeatCoordinator(seat, opts.seatRoles)) return null; // Not a budget failure.
    const now = opts.now ?? new Date();
    const key = `${opts.root}|${seat}|${cellId}`;
    const memo = claimModels.get(key);
    if (memo && now.getTime() - memo.at >= 0 && now.getTime() - memo.at < CLAIM_MODEL_MEMO_MS) return memo.out;
    const by = opts.by ?? 'work-next';
    const { cellTargetPaths } = require('./seat-assign.js') as typeof import('./seat-assign.js');
    const prior = opts.priorAttempts ?? (require('./seat-assign-live.js') as typeof import('./seat-assign-live.js')).priorAttempts;
    const paths = cell ? cellTargetPaths(cell) : [];
    const d = directiveFor({
      seat, cell: cellId, facts: { cellId, paths, priorAttempts: prior(cellId) },
      usedShare: opts.usedShare ?? liveUsedShare, by, now,
      ...(opts.pick ? { pick: opts.pick } : {}),
      ...(opts.seatRoles ? { seatRoles: opts.seatRoles } : {}),
    });
    let out: ClaimModel;
    if (!d) {
      noModelFallback({ root: opts.root, seat, cell: cellId, note: 'no acceptable model under the budget', by, now });
      out = { line: 'model: no acceptable model under the budget — your tab returns to its default model (no paid bypass)' };
    } else {
      writeSeatModelDirective(opts.root, d);
      try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('seat', 'seat.model-directive', { seat: d.seat, cell: d.cell, tier: d.tier, model: `${d.provider}/${d.model}`, score: d.score, reasons: d.reasons, ...(d.note ? { note: d.note } : {}), via: 'claim' }); } catch { /* observation only */ }
      out = { line: directiveLine(d), model: `${d.provider}/${d.model}` };
    }
    claimModels.set(key, { at: now.getTime(), out });
    return out;
  } catch { return null; /* routing never blocks a claim */ }
}

export function directiveLine(d: Pick<SeatModelDirective, 'tier' | 'provider' | 'model' | 'reasons' | 'note'>): string {
  return `model: ${d.tier} → ${d.provider}/${d.model} (${d.reasons.join(' · ')})${d.note ? ` · ${d.note}` : ''} — your tab switches at its next turn`;
}

/**
 * The hand side: a directive newer than the last one applied → the session's provider selection (the in-session switch
 * `/provider use` makes). Returns the applied directive or null. `select` = setSessionProvider.
 */
export function applySeatModelDirective(input: { root: string; seat: string; sessionId: string; lastAppliedAt: string | null;
  select: (sessionId: string, selection: { provider: string; model: string }) => void; clear?: (sessionId: string) => void }): SeatModelDirective | null {
  const d = applicableSeatModelDirective(input.root, input.seat);
  if (!d && isSeatCoordinator(input.seat)) return null; // Never clear the seat's own selection.
  // noModelFallback removed the directive this session applied → back to the seat's own default model (clear the selection once)
  if (!d && input.lastAppliedAt && input.clear) { input.clear(input.sessionId); return null; }
  if (!d || (input.lastAppliedAt && Date.parse(d.at) <= Date.parse(input.lastAppliedAt))) return null;
  input.select(input.sessionId, { provider: d.provider, model: d.model });
  return d;
}

/** Used share per provider from the status line's LLM usage snapshot (<state>/status/llm-usage.json):
 *  codex = the best account's · glm (zai) = its fullest window (5h · week) · openrouter = 1 when the balance is gone or the
 *  read failed, else 0. Unknown / no snapshot → null (allowed); codex falls back to the account-window snapshot. */
export function usedShareFromSnapshot(snapshot: { readonly accounts: readonly { readonly provider: string; readonly usedPercent: number | null; readonly leftUsd?: number; readonly status: string }[] } | null, provider: string): number | null {
  const rows = (snapshot?.accounts ?? []).filter(a => a.provider === (provider === 'openai-codex' ? 'codex' : provider === 'glm' ? 'zai' : provider));
  if (!rows.length) return null;
  if (provider === 'openrouter') {
    const ok = rows.filter(r => r.status === 'ok');
    if (!ok.length) return rows.some(r => r.status === 'error') ? 1 : null;
    return ok.some(r => (r.leftUsd ?? 1) > 0) ? 0 : 1;
  }
  const used = rows.filter(r => r.status === 'ok' && typeof r.usedPercent === 'number').map(r => r.usedPercent! / 100);
  if (!used.length) return null;
  return provider === 'glm' ? Math.max(...used) : Math.min(...used);
}

export function liveUsedShare(provider: string): number | null {
  try {
    const { llmUsageCachePath, parseLlmUsageSnapshot } = require('../statusline/sources/llm-usage.js') as typeof import('../statusline/sources/llm-usage.js');
    const share = usedShareFromSnapshot(parseLlmUsageSnapshot(readFileSync(llmUsageCachePath(), 'utf8')), provider);
    if (share !== null || provider !== 'openai-codex') return share;
  } catch { if (provider !== 'openai-codex') return null; }
  return codexWindowShare();
}

/** The best codex account's used share from the account-window snapshot (null = unknown). */
function codexWindowShare(): number | null {
  try {
    const { readAccountWindowSnapshot } = require('../model-tier/account-window-snapshot.js') as typeof import('../model-tier/account-window-snapshot.js');
    const state = readAccountWindowSnapshot('openai-codex');
    const remaining = (state?.candidates ?? []).map(c => c.window?.remaining).filter((r): r is number => typeof r === 'number');
    return remaining.length ? 1 - Math.max(...remaining) : null;
  } catch { return null; }
}
