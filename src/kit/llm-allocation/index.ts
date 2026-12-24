// RES-LLM-ALLOC-UNDER-GUARDIAN (0.4.2 P0 · 내부 문서 `FEDERATION-SHARED-STATE` §3a).
// Single LLM allocation ledger owned by GUARDIAN:
//   - Writer (1 door): GUARDIAN computes hand_models, review-mix, Claude account rotation (Mon/Wed/Fri reset-nearest),
//     and codex/OpenRouter/Grok cap routing, then writes one atomic snapshot + JSONL history row.
//   - Readers (read-only): DSP (hand model + account table) and REVIEW-LOOP (review mix + Claude account + env)
//     read ONLY from Guardian's ledger snapshot with 0 autonomous account/model selection and 0 GLM reviews.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readPolicyDoc } from '../resource-facts/llm-pack.js';
import type { DifficultyTier } from '../../seat/model-by-difficulty.js';
import {
  accountHome,
  planClaudeHands,
  type ClaudeHandsPolicy,
  type Weekday,
} from '../claude-hands/index.js';
import {
  decideReviewer,
  adaptiveReviewPolicy,
  loadReviewMixPolicy,
  mixSlot,
  nextWeekday,
  pickClaudeAccount,
  weightOf,
  reviewerFingerprint,
  type ClaudeAccountState,
  type CodexLevel,
  type MixReviewer,
  type MixWeights,
  type ReviewDecision,
  type Reviewer,
  type ReviewMixPolicy,
} from '../review-mix/index.js';
import type { PaceFact, ReviewerSupplyRow } from '../review-mix/supply.js';
import { buildLoaded, type LlmAccountPack, type LoadedPack } from '../resource-facts/llm-accounts.js';
import type { LlmAccountDecision } from '../resource-facts/llm-decide.js';
import { curveFactorFor } from '../resource-facts/llm-mix.js';

export type LlmAllocationWriter = 'GUARDIAN';
export type LlmAllocationConsumer = 'DSP' | 'REVIEW-LOOP';
export type ClaudeAccountStatus = 'active' | 'near-limit' | 'exhausted' | 'overage' | 'unlogged';

export interface ClaudeAccountAllocation {
  readonly account: string;
  readonly home: string;
  readonly loggedIn: boolean;
  readonly resetHint: Weekday | null;
  readonly resetAt: number | null;
  readonly sevenDayUsed: number | null;
  readonly fiveHourUsed: number | null;
  readonly overage: boolean;
  readonly status: ClaudeAccountStatus;
  readonly handsEligible: boolean;
  readonly reviewEligible: boolean;
  readonly handsTarget: number;
  readonly reason: string;
}

export interface CodexAccountAllocation {
  readonly account: string;
  readonly level: CodexLevel;
  readonly creditLevel: CodexLevel;
  readonly routable: boolean;
  readonly subscriptionRoutable: boolean;
  readonly creditsAllowed: boolean;
  readonly demoted: boolean;
  readonly skipped: boolean;
  readonly tierDown: boolean;
}

export interface HandTierAllocation {
  readonly tier: DifficultyTier;
  readonly models: readonly string[];
  readonly activeCodexAccount: string | null;
  readonly activeClaudeAccount: string | null;
  readonly claudeFirst: boolean;
  readonly reason: string;
}

export interface ReviewRoutingAllocation {
  readonly mix: MixWeights;
  readonly sticky: 'pr';
  readonly blocked: Readonly<Partial<Record<Reviewer, string>>>;
  readonly activeClaudeAccount: string | null;
  readonly activeClaudeHome: string | null;
  readonly defaultClaudeHome: string;
  readonly whenBlocked: readonly Reviewer[];
  readonly grokUsable: boolean;
  readonly geminiBlocked: string | null;
  readonly forbid: readonly string[];
  /** REVIEW-SUPPLY-ADAPTIVE: the split's decision basis (kit/review-mix adaptiveReviewPolicy) — absent = the fixed mix. */
  readonly supply?: readonly ReviewerSupplyRow[];
}

export interface LlmAllocationSnapshot {
  readonly schema: 'llm-allocation/v1';
  readonly seq: number;
  readonly revision: string;
  readonly writtenBy: LlmAllocationWriter;
  readonly writtenAt: string;
  readonly phase: string;
  readonly claudeRotation: readonly ClaudeAccountAllocation[];
  readonly activeClaudeHandAccount: string | null;
  readonly activeClaudeReviewAccount: string | null;
  readonly codexAccounts: readonly CodexAccountAllocation[];
  readonly activeCodexAccount: string | null;
  readonly openRouterUsable: boolean;
  readonly grokWeeklyCapPercent: number | null;
  readonly grokUsable: boolean;
  readonly handModels: Readonly<Record<DifficultyTier, HandTierAllocation>>;
  readonly reviewRouting: ReviewRoutingAllocation;
  readonly fallbackChain: readonly string[];
  readonly switches: readonly string[];
}

export interface ComputeLlmAllocationInput {
  readonly llmDecision: LlmAccountDecision;
  /** Codex accounts the policy names whose login is not here (`openai-codex:<name>`): they give no room and are never the one in use. */
  readonly noLogin?: ReadonlySet<string>;
  readonly llmPack: LlmAccountPack | null;
  readonly reviewMix: ReviewMixPolicy;
  readonly claudeHands: ClaudeHandsPolicy;
  readonly claudeAccounts: readonly ClaudeAccountState[];
  readonly claudeLiveHands?: Readonly<Record<string, number>>;
  readonly grokUsable: boolean;
  /** #47147 r1b (REVIEW-NO-HARDCODED-REVIEWERS B2): the grok weekly usage judged at each reviewer row's own cap percent. */
  readonly weeklyUsableAt: (capPercent: number, provider: string) => boolean;
  readonly geminiBlocked?: string | null;
  readonly now: Date;
  readonly prev?: LlmAllocationSnapshot | null;
  readonly defaultClaudeHome?: string;
  /** REVIEW-SUPPLY-ADAPTIVE: the usage pace rows (llm-mix livePacing) — absent/null = unmeasured (fail-closed for paced reviewers). */
  readonly paceRows?: readonly PaceFact[] | null;
}

export interface HandAllocationChoice {
  readonly tier: DifficultyTier;
  readonly models: readonly string[];
  readonly activeCodexAccount: string | null;
  readonly activeClaudeAccount: string | null;
  readonly claudeFirst: boolean;
  readonly revision: string;
  readonly seq: number;
  readonly source: 'guardian-ledger';
  readonly autonomousChoice: false;
  readonly reason: string;
}

export interface LlmAllocationReadAudit {
  readonly at: string;
  readonly consumer: LlmAllocationConsumer;
  readonly seq: number;
  readonly revision: string;
  readonly autonomousChoice: false;
}

const forbiddenReviewPattern = /glm|z-?ai|zhipu/iu;
const difficultyTiers: readonly DifficultyTier[] = ['hard', 'medium', 'easy'];
const codexLevelRank: Readonly<Record<CodexLevel, number>> = { L0: 0, L1: 1, L2: 2, L3: 3 };

function assertNoForbiddenReviewers(forbid: readonly string[], routing: ReviewRoutingAllocation,
  /** the policy's reviewer keys (a caller that already loaded the policy passes them · #47157 r1 one load) */ knownKeys?: readonly string[]): string | null {
  if (!forbid.some((f) => f.toLowerCase() === 'glm')) return 'review-mix forbid must include glm';
  // REVIEW-NO-HARDCODED-REVIEWERS B3a: «known» = a reviewer of the policy (no name list)
  const known = knownKeys ?? (() => { try { return Object.keys(loadReviewMixPolicy().reviewers); } catch { return [] as string[]; } })();
  for (const key of Object.keys(routing.mix)) {
    if (forbiddenReviewPattern.test(key) || !known.includes(key)) {
      return `forbidden or unknown mix reviewer: ${key}`;
    }
  }
  for (const fb of routing.whenBlocked) {
    if (forbiddenReviewPattern.test(fb) || !known.includes(fb)) {
      return `forbidden fallback reviewer: ${fb}`;
    }
  }
  if (routing.activeClaudeAccount && forbiddenReviewPattern.test(routing.activeClaudeAccount)) {
    return `forbidden claude account name: ${routing.activeClaudeAccount}`;
  }
  return null;
}

function classifyClaudeAccount(
  state: ClaudeAccountState,
  policy: ClaudeHandsPolicy,
  nowMs: number,
): { status: ClaudeAccountStatus; usable: boolean; reason: string; resetAt: number | null } {
  const s = state.sample;
  const seven = s?.windows.seven_day;
  const five = s?.windows.five_hour;
  const live = (w?: { resetsAt: number }): boolean => !!w && w.resetsAt > nowMs;
  const sampleReset = seven && seven.resetsAt > nowMs ? seven.resetsAt : null;
  const resetAt = sampleReset ?? (state.resetHint ? nextWeekday(state.resetHint, nowMs) : null);

  if (!state.loggedIn) return { status: 'unlogged', usable: false, reason: 'not logged in', resetAt };
  if (s && policy.fuel.neverOverage && s.overage && (live(seven) || live(five))) {
    return { status: 'overage', usable: false, reason: 'overage active', resetAt };
  }
  if (s && ((live(seven) && seven!.status === 'rejected') || (live(five) && five!.status === 'rejected'))) {
    return { status: 'exhausted', usable: false, reason: 'window rejected', resetAt };
  }
  if (s && live(seven) && seven!.used >= policy.fuel.stopAt) {
    return {
      status: 'near-limit',
      usable: false,
      reason: `seven_day ${Math.round(seven!.used * 100)}% >= stop_at ${Math.round(policy.fuel.stopAt * 100)}%`,
      resetAt,
    };
  }
  // LLM-CURVE-BYPASS-PATHS: the usage curve (mix.yaml usage_curve claude) may turn the payer off below stop_at.
  if (s && live(seven) && curveFactorFor('claude', seven!.used * 100) <= 0) {
    return { status: 'near-limit', usable: false, reason: `seven_day ${Math.round(seven!.used * 100)}% — usage curve ×0`, resetAt };
  }
  if (s && live(five) && five!.used >= policy.fuel.fiveHourHold) {
    return {
      status: 'near-limit',
      usable: false,
      reason: `five_hour ${Math.round(five!.used * 100)}% >= five_hour_hold ${Math.round(policy.fuel.fiveHourHold * 100)}%`,
      resetAt,
    };
  }
  return { status: 'active', usable: true, reason: 'within fuel bounds', resetAt };
}

/** Load the shipped repo llm-accounts.yaml directly via buildLoaded (isolated from live overlays and pod env). */
export function loadRepoLlmAccountPack(repoRoot = resolve(import.meta.dir, '../../..')): LoadedPack {
  const packPath = join(repoRoot, 'graphs', 'policies', 'llm-accounts.yaml');
  if (!existsSync(packPath)) {
    return buildLoaded({
      packRaw: { present: false, raw: null, error: null },
      overlayRaw: { present: false, raw: null, error: null },
      packPath,
      overlayPath: '',
      changedAtMs: 0,
    });
  }
  const raw = readPolicyDoc(packPath, 'llm-accounts');
  return buildLoaded({
    packRaw: { present: true, raw, error: null },
    overlayRaw: { present: false, raw: null, error: null },
    packPath,
    overlayPath: '',
    changedAtMs: 0,
  });
}

/** Pure Guardian allocator: turns policy packs + live fuel/quota signals into one atomic allocation snapshot. */
export function computeLlmAllocation(input: ComputeLlmAllocationInput): LlmAllocationSnapshot {
  const nowMs = input.now.getTime();
  const { llmDecision, llmPack, reviewMix, claudeHands } = input;

  // 1. Evaluate Claude account rotation sorted by reset-nearest (canonical sample resetsAt else Mon/Wed/Fri reset_hint)
  const samples = input.claudeAccounts.flatMap((a) => (a.sample ? [a.sample] : []));
  const handPlan = planClaudeHands({
    policy: claudeHands,
    samples,
    live: input.claudeLiveHands ?? {},
    now: nowMs,
  });
  const planByAccount = new Map(handPlan.accounts.map((row) => [row.account, row]));

  const evaluatedClaude = input.claudeAccounts
    .map((state, idx) => {
      const cfg = claudeHands.accounts[state.account];
      const cls = classifyClaudeAccount(state, claudeHands, nowMs);
      const handsAllowed = cfg?.hands === true;
      const reviewAllowed = cfg?.review === true;
      const planRow = planByAccount.get(state.account);
      const handsTarget = handsAllowed && cls.usable ? (planRow?.target ?? claudeHands.scale.start) : 0;
      const row: ClaudeAccountAllocation = {
        account: state.account,
        home: state.home,
        loggedIn: state.loggedIn,
        resetHint: state.resetHint,
        resetAt: cls.resetAt,
        sevenDayUsed: state.sample?.windows.seven_day?.used ?? null,
        fiveHourUsed: state.sample?.windows.five_hour?.used ?? null,
        overage: state.sample?.overage === true,
        status: cls.status,
        handsEligible: handsAllowed && cls.usable,
        reviewEligible: reviewAllowed && cls.usable,
        handsTarget,
        reason: cls.reason,
      };
      return { row, idx, state };
    })
    .sort((a, b) => (a.row.resetAt ?? Infinity) - (b.row.resetAt ?? Infinity) || a.idx - b.idx);

  const claudeRotation = evaluatedClaude.map((x) => x.row);
  const activeClaudeHand = claudeRotation.find((a) => a.handsEligible) ?? null;

  // Use review-mix's canonical reset-nearest Claude selector filtered by the same fuel limits (including five_hour hold)
  const eligibleReviewStates = evaluatedClaude
    .filter((x) => claudeHands.accounts[x.row.account]?.review === true)
    .map((x) =>
      x.row.status === 'near-limit'
        ? {
            ...x.state,
            sample: x.state.sample
              ? {
                  ...x.state.sample,
                  windows: {
                    ...x.state.sample.windows,
                    seven_day: x.state.sample.windows.seven_day ?? {
                      used: claudeHands.fuel.stopAt,
                      resetsAt: x.row.resetAt ?? nowMs + 60_000, // 출처: graphs/policies/claude-hands.yaml
                      status: 'rejected',
                    },
                  },
                }
              : x.state.sample,
          }
        : x.state,
    );
  const claudePick = pickClaudeAccount({
    accounts: eligibleReviewStates,
    fuel: claudeHands.fuel,
    maxAgeMin: claudeHands.fuel.sampleMaxAgeMin,
    now: nowMs,
  });
  // REVIEW-SUPPLY-ADAPTIVE (#47055 r1 m2): the pool pick is the only door — no pick = no Claude reviewer (an unmeasured account, the
  // OP seat's default included, is never revived by a «first review-eligible» fallback).
  const activeClaudeReview =
    claudePick.account && claudeRotation.some((a) => a.account === claudePick.account && a.reviewEligible)
      ? claudeRotation.find((a) => a.account === claudePick.account)!
      : null;

  // 2. Evaluate Codex, OpenRouter, and Grok accounts from Guardian's llmAccountDecision
  const codexAccounts: CodexAccountAllocation[] = llmDecision.accounts
    .filter((a) => a.provider === 'openai-codex' && !input.noLogin?.has(`${a.provider}:${a.account}`))
    .map((a) => ({
      account: a.account,
      level: a.level as CodexLevel,
      creditLevel: a.creditLevel as CodexLevel,
      routable: a.routable,
      subscriptionRoutable: a.subscriptionRoutable,
      creditsAllowed: a.credits.value,
      demoted: a.demote.value,
      skipped: a.skip.value,
      tierDown: a.tierDown.value,
    }));
  const codexRoute = (llmDecision.route['openai-codex'] ?? []).filter((name) => !input.noLogin?.has(`openai-codex:${name}`));
  const activeCodexAccount = codexRoute[0] ?? null;

  const lowestCodexLevel: CodexLevel | null = codexAccounts.length
    ? codexAccounts
        .map((a) => a.level)
        .sort((a, b) => codexLevelRank[a] - codexLevelRank[b])[0] ?? null
    : null;

  const openRouterUsable = llmDecision.accounts.some(
    (a) => a.provider === 'openrouter' && a.routable && a.credits.value,
  );

  // 3. Build Review Routing under Guardian authority (using review-mix policy, strictly forbidding GLM)
  const defaultClaudeHome = input.defaultClaudeHome ?? accountHome('default', claudeHands);
  const geminiBlocked = input.geminiBlocked ?? null;
  const reviewSignals = {
    codexLevel: lowestCodexLevel,
    claude: {
      account: activeClaudeReview?.account ?? null,
      home: activeClaudeReview?.home ?? null,
      looked: claudePick.looked,
      unmeasured: claudePick.unmeasured,
    },
    grokUsable: input.grokUsable,
    weeklyUsableAt: input.weeklyUsableAt,
    geminiBlocked,
  };
  // REVIEW-SUPPLY-ADAPTIVE: the same split function as the live decision (one rule · one source).
  const adapted = adaptiveReviewPolicy({ policy: reviewMix, signals: reviewSignals, claudeAccounts: eligibleReviewStates,
    stopAt: claudeHands.fuel.stopAt, paceRows: input.paceRows ?? null, now: nowMs });
  const samplePrDecision = decideReviewer({
    pr: 1,
    policy: adapted.policy,
    defaultHome: defaultClaudeHome,
    signals: reviewSignals,
  });

  const reviewRouting: ReviewRoutingAllocation = {
    mix: { ...adapted.policy.mix },
    ...(adapted.supply ? { supply: adapted.supply.rows } : {}),
    sticky: reviewMix.sticky,
    blocked: { ...samplePrDecision.blocked },
    activeClaudeAccount: activeClaudeReview?.account ?? null,
    activeClaudeHome: activeClaudeReview?.home ?? null,
    defaultClaudeHome,
    whenBlocked: [...reviewMix.whenBlocked],
    grokUsable: input.grokUsable,
    geminiBlocked,
    forbid: [...reviewMix.forbid],
  };

  const reviewErr = assertNoForbiddenReviewers(reviewMix.forbid, reviewRouting, Object.keys(reviewMix.reviewers));
  if (reviewErr) throw new Error(`llm-allocation: ${reviewErr}`);

  // 4. Build per-tier Hand Models routing for DSP (read-only consumption)
  const handModels = {} as Record<DifficultyTier, HandTierAllocation>;
  for (const tier of difficultyTiers) {
    const rawTierModels = llmPack?.handModels?.tiers[tier] ?? [];
    const tierDownAllCodex = codexAccounts.length > 0 && codexAccounts.every((a) => !a.routable || a.tierDown);
    const effectiveModels = rawTierModels.filter((modelId) => {
      const entry = llmPack?.handModels?.models[modelId];
      if (!entry) return true;
      if (entry.accounts === 'openai-codex') return activeCodexAccount !== null;
      if (entry.accounts === 'openrouter') return openRouterUsable;
      return true;
    });
    const finalModels = effectiveModels.length > 0 ? effectiveModels : [...rawTierModels];
    const claudeFirst = claudeHands.route.tiers.includes(tier) && activeClaudeHand !== null;
    const reasonParts: string[] = [];
    if (claudeFirst) reasonParts.push(`claude:${activeClaudeHand!.account}`);
    if (activeCodexAccount) reasonParts.push(`codex:${activeCodexAccount}${tierDownAllCodex ? '(tier-down)' : ''}`);
    if (openRouterUsable) reasonParts.push('openrouter:ok');
    handModels[tier] = {
      tier,
      models: finalModels,
      activeCodexAccount,
      activeClaudeAccount: activeClaudeHand?.account ?? null,
      claudeFirst,
      reason: reasonParts.join(' · ') || 'fallback',
    };
  }

  // 5. Track explicit switches relative to previous Guardian snapshot
  const switches: string[] = [];
  if (input.prev) {
    if (input.prev.activeClaudeHandAccount !== (activeClaudeHand?.account ?? null)) {
      switches.push(`claude-hand: ${input.prev.activeClaudeHandAccount ?? 'none'} -> ${activeClaudeHand?.account ?? 'none'}`);
    }
    if (input.prev.activeClaudeReviewAccount !== (activeClaudeReview?.account ?? null)) {
      switches.push(`claude-review: ${input.prev.activeClaudeReviewAccount ?? 'none'} -> ${activeClaudeReview?.account ?? 'none'}`);
    }
    if (input.prev.activeCodexAccount !== activeCodexAccount) {
      switches.push(`codex: ${input.prev.activeCodexAccount ?? 'none'} -> ${activeCodexAccount ?? 'none'}`);
    }
  }

  const seq = (input.prev?.seq ?? 0) + 1;
  const payloadForHash = {
    seq,
    phase: llmDecision.phase.value,
    activeClaudeHandAccount: activeClaudeHand?.account ?? null,
    activeClaudeReviewAccount: activeClaudeReview?.account ?? null,
    activeCodexAccount,
    handModels,
    reviewRouting,
    fallbackChain: llmDecision.fallback,
  };
  const revision = createHash('sha256').update(JSON.stringify(payloadForHash)).digest('hex').slice(0, 16);

  return {
    schema: 'llm-allocation/v1',
    seq,
    revision,
    writtenBy: 'GUARDIAN',
    writtenAt: input.now.toISOString(),
    phase: llmDecision.phase.value,
    claudeRotation,
    activeClaudeHandAccount: activeClaudeHand?.account ?? null,
    activeClaudeReviewAccount: activeClaudeReview?.account ?? null,
    codexAccounts,
    activeCodexAccount,
    openRouterUsable,
    grokWeeklyCapPercent: llmDecision.grokWeeklyCapPercent,
    grokUsable: input.grokUsable,
    handModels,
    reviewRouting,
    fallbackChain: [...llmDecision.fallback],
    switches,
  };
}

// ── Single-door persistence (§3a: GUARDIAN writes, DSP & REVIEW-LOOP read) ─────────────────────────────────────────

export function llmAllocationPaths(stateRoot: string): {
  readonly dir: string;
  readonly snapshotPath: string;
  readonly historyPath: string;
  readonly auditPath: string;
} {
  const dir = join(stateRoot, 'llm-allocation');
  return {
    dir,
    snapshotPath: join(dir, 'snapshot.json'),
    historyPath: join(dir, 'ledger.jsonl'),
    auditPath: join(dir, 'consumer-reads.jsonl'),
  };
}

export type WriteLlmAllocationResult =
  | { readonly ok: true; readonly snapshotPath: string; readonly seq: number; readonly revision: string }
  | { readonly ok: false; readonly error: string };

/** The ONE write door for the LLM allocation ledger. Non-GUARDIAN writers and GLM reviewers fail closed. */
export function writeLlmAllocationLedger(
  stateRoot: string,
  snapshot: LlmAllocationSnapshot,
  actor: string,
): WriteLlmAllocationResult {
  if (actor.trim().toUpperCase() !== 'GUARDIAN' || snapshot.writtenBy !== 'GUARDIAN') {
    return { ok: false, error: `only GUARDIAN may write llm-allocation ledger (got actor=${actor}, writtenBy=${snapshot.writtenBy})` };
  }
  if (snapshot.schema !== 'llm-allocation/v1') {
    return { ok: false, error: `invalid llm-allocation schema: ${String(snapshot.schema)}` };
  }
  const glmErr = assertNoForbiddenReviewers(snapshot.reviewRouting.forbid, snapshot.reviewRouting);
  if (glmErr) return { ok: false, error: `llm-allocation refused: ${glmErr}` };

  const paths = llmAllocationPaths(stateRoot);
  try {
    mkdirSync(paths.dir, { recursive: true });
    const tmp = `${paths.snapshotPath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    renameSync(tmp, paths.snapshotPath);
    appendFileSync(paths.historyPath, `${JSON.stringify(snapshot)}\n`, 'utf8');
    return { ok: true, snapshotPath: paths.snapshotPath, seq: snapshot.seq, revision: snapshot.revision };
  } catch (error) {
    return { ok: false, error: `llm-allocation write failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export type ReadLlmAllocationResult =
  | { readonly ok: true; readonly snapshot: LlmAllocationSnapshot }
  | { readonly ok: false; readonly missing: boolean; readonly error: string };

/** The ONE read door for DSP and REVIEW-LOOP. Corrupt, non-GUARDIAN, or GLM-tainted snapshots fail closed. */
export function readLlmAllocationLedger(
  stateRoot: string,
  options: { readonly consumer?: LlmAllocationConsumer; readonly recordAudit?: boolean; readonly now?: Date;
    /** GUARDIAN-ALLOC-PUBLISH-LIVE: a snapshot older than this = stale → `missing` (the consumer computes the same split live). */
    readonly maxAgeMin?: number } = {},
): ReadLlmAllocationResult {
  const paths = llmAllocationPaths(stateRoot);
  if (!existsSync(paths.snapshotPath)) {
    return { ok: false, missing: true, error: `llm-allocation snapshot missing: ${paths.snapshotPath}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(paths.snapshotPath, 'utf8'));
  } catch (error) {
    return { ok: false, missing: false, error: `llm-allocation snapshot corrupt: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, missing: false, error: 'llm-allocation snapshot must be a JSON object' };
  }
  const snap = parsed as Partial<LlmAllocationSnapshot>;
  if (snap.schema !== 'llm-allocation/v1') {
    return { ok: false, missing: false, error: `unexpected llm-allocation schema: ${String(snap.schema)}` };
  }
  if (snap.writtenBy !== 'GUARDIAN') {
    return { ok: false, missing: false, error: `untrusted llm-allocation writer: ${String(snap.writtenBy)}` };
  }
  if (!snap.reviewRouting || !Array.isArray(snap.reviewRouting.forbid)) {
    return { ok: false, missing: false, error: 'llm-allocation snapshot missing reviewRouting' };
  }
  const glmErr = assertNoForbiddenReviewers(snap.reviewRouting.forbid, snap.reviewRouting);
  if (glmErr) return { ok: false, missing: false, error: `llm-allocation refused on read: ${glmErr}` };

  const snapshot = snap as LlmAllocationSnapshot;
  if (options.maxAgeMin !== undefined) {
    const age = (options.now ?? new Date()).getTime() - Date.parse(snapshot.writtenAt);
    // a missing / unparsable writtenAt is a corrupt snapshot (fail-closed), not an old one (#47081 r1 should ①)
    if (!Number.isFinite(age)) return { ok: false, missing: false, error: `llm-allocation snapshot corrupt: writtenAt ${String(snapshot.writtenAt)}` };
    if (age > options.maxAgeMin * 60_000) return { ok: false, missing: true, error: `llm-allocation snapshot stale (written ${snapshot.writtenAt} · max ${options.maxAgeMin} min)` };
  }
  if (options.consumer && options.recordAudit) {
    try {
      const row: LlmAllocationReadAudit = {
        at: (options.now ?? new Date()).toISOString(),
        consumer: options.consumer,
        seq: snapshot.seq,
        revision: snapshot.revision,
        autonomousChoice: false,
      };
      appendFileSync(paths.auditPath, `${JSON.stringify(row)}\n`, 'utf8');
    } catch { /* read audit failure never blocks read */ }
  }
  return { ok: true, snapshot };
}

// ── Read-only consumer projections (0 autonomous selection) ───────────────────────────────────────────────────────

/** REVIEW-LOOP read-only decision directly from Guardian's allocation snapshot (0 autonomous policy/account calculation, 0 GLM). */
export function decideReviewFromAllocation(snapshot: LlmAllocationSnapshot, pr: number, authorFamilies?: readonly string[]): ReviewDecision {
  const rr = snapshot.reviewRouting;
  const policyRows = loadReviewMixPolicy();
  const glmErr = assertNoForbiddenReviewers(rr.forbid, rr, Object.keys(policyRows.reviewers));
  if (glmErr) throw new Error(`llm-allocation review refused: ${glmErr}`);

  // REVIEW-NO-HARDCODED-REVIEWERS B3a: the reviewer set and its rows are the policy's (the snapshot carries the mix in policy order)
  const REVIEWERS = Object.keys(policyRows.reviewers);
  const { reviewer: primary, slot, total } = mixSlot(pr, rr.mix, !!rr.supply, REVIEWERS);
  const blocked: Partial<Record<Reviewer, string>> = { ...rr.blocked };
  if (policyRows.independence && authorFamilies?.length) for (const r of REVIEWERS) {
    const family = policyRows.independence.reviewerFamily[r];
    if (family && authorFamilies.includes(family)) blocked[r] ??= `independence: author ${family}`;
  }
  const weighted: MixReviewer[] = [primary, ...REVIEWERS.filter((r) => r !== primary && weightOf(rr.mix, r) > 0)];
  const order: Reviewer[] = weighted.filter((r) => !blocked[r]);
  if (order.length === 0) {
    order.push(...rr.whenBlocked.filter((r) => !blocked[r]));
  }
  const safeOrder = order.filter((r) => REVIEWERS.includes(r) && !forbiddenReviewPattern.test(r));
  const fallback: Reviewer[] = rr.whenBlocked.filter(
    (r) => !blocked[r] && !safeOrder.includes(r) && REVIEWERS.includes(r) && !forbiddenReviewPattern.test(r),
  );
  const reviewer = safeOrder[0] ?? null;
  const claudeAccount = rr.activeClaudeAccount;
  const env: Record<string, string> = {};
  for (const r of safeOrder) {
    const row = policyRows.reviewers[r];
    if (row?.accountPool === 'claude' && row.accountEnv && rr.activeClaudeHome && rr.activeClaudeHome !== rr.defaultClaudeHome) env[row.accountEnv] = rr.activeClaudeHome;
  }
  const policyShim = { ...policyRows, mix: rr.mix } as ReviewMixPolicy;
  const base = { pr, primary, reviewer, slot, total, claudeAccount };
  const fingerprint = reviewerFingerprint(base, policyShim);
  const skips = Object.entries(blocked).map(([r, why]) => `${r} blocked: ${why}`);
  const line = `[llm-alloc@rev:${snapshot.revision}] #${pr} slot ${slot}/${total} -> primary ${primary} -> ${reviewer ?? 'none (waiver path)'}${reviewer && policyRows.reviewers[reviewer]?.accountPool === 'claude' ? ` (account ${claudeAccount})` : ''}${skips.length ? ` · ${skips.join(' · ')}` : ''}`;
  return { ...base, order: safeOrder, fallback, blocked, env, fingerprint, line, ...(authorFamilies !== undefined ? { authorFamilies: [...authorFamilies] } : {}) };
}

/** DSP read-only hand routing directly from Guardian's allocation snapshot (0 autonomous account/model selection). */
export function decideHandFromAllocation(snapshot: LlmAllocationSnapshot, tier: DifficultyTier): HandAllocationChoice {
  const row = snapshot.handModels[tier];
  return {
    tier,
    models: [...row.models],
    activeCodexAccount: row.activeCodexAccount,
    activeClaudeAccount: row.activeClaudeAccount,
    claudeFirst: row.claudeFirst,
    revision: snapshot.revision,
    seq: snapshot.seq,
    source: 'guardian-ledger',
    autonomousChoice: false,
    reason: row.reason,
  };
}
