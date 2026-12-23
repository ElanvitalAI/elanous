// Live reviewer routing. Provider-specific I/O lives in the corresponding signal modules.
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { LLM_USAGE_REFRESH_MS, LLM_USAGE_STALE_MS, llmUsageCachePath, readLlmUsageSnapshot, type LlmUsageAccount } from '../../statusline/sources/llm-usage.js';
import { reviewAccounts, accountHome, loadClaudeHandsPolicy, type ClaudeHandsPolicy } from '../claude-hands/index.js';
import { type claudeIdentity, rememberedIdentity, matchesLogin, reviewLogins, readFuel, claudeFuelPath, liveClaudeAccounts, type ClaudeSignalDeps } from './claude-fuel.js';
import { liveGeminiBlocked } from './gemini-availability.js';
import { weeklyProviderSuffix, adaptiveReviewPolicy, decideReviewer, loadReviewMixPolicy, pickClaudeAccount, type CodexLevel, type ReviewDecision, type ReviewMixPolicy, type ReviewSignals, type Reviewer } from './index.js';

import type { AdaptiveMix, PaceFact } from './supply.js';
import { liveReviewFailureBlocks } from './live-failures.js';
import { liveStickyReview } from './live-sticky.js';

export { liveReviewFailureBlocks, liveReviewerRuns, prHeadRetrySpent, livePrHeadRetrySpent, matchesNonReviewerReason } from './live-failures.js';
export { liveStickyReassignmentState, reconcileStickyReassignment, liveStickyReview, recordStickyReassignment, type ReassignmentState, type ReassignmentRemote } from './live-sticky.js';

export { claudeFuelPath, claudeProbePath, homeLoggedIn, liveClaudeAccounts, probeClaudeFuel } from './claude-fuel.js';
export { agyInstalled, geminiBlockPath, liveGeminiBlocked, recordReviewerFailure } from './gemini-availability.js';

export interface LiveSignalDeps extends ClaudeSignalDeps {
  readonly now?: number;
  readonly policy?: ReviewMixPolicy;
  readonly hands?: ClaudeHandsPolicy;
  readonly codexLevel?: () => CodexLevel | null;
  readonly grokUsable?: () => boolean;
  /** REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED: the grok quota source only (usage-store verdict · account facts · account cap) — the policy's
   *  review cap is still applied by the live reader (a scene replaces the store, never the decision). */
  readonly grokQuota?: GrokQuotaIo;
  readonly geminiBlocked?: () => string | null;
  /** LAND-CAPACITY-AUTOSCALE ⑤: reviewers out on a failure streak · default = the review stage ledger's results. */
  readonly failing?: () => Partial<Record<Reviewer, string>>;
  /** REVIEW-SUPPLY-ADAPTIVE: the usage pace rows (kit/resource-facts/llm-mix livePacing) · null = no snapshot (fail-closed). */
  readonly paceRows?: () => readonly PaceFact[] | null;
  /** GUARDIAN-ALLOC-PUBLISH-LIVE: the Guardian snapshot's split (mix ⊕ basis rows ⊕ the Claude review account) — when given, the
   *  live decision uses it instead of recomputing (independence · sticky · failure streaks still apply here). */
  readonly allocation?: { readonly mix: ReviewMixPolicy['mix']; readonly supply?: readonly import('./supply.js').ReviewerSupplyRow[]; readonly claudeAccount: string | null; readonly claudeHome: string | null };
}

/** REVIEW-SUPPLY-ADAPTIVE 세 얼굴 — the split's decision basis as one ledger row whenever it changes (per reviewer: percent · pace ·
 *  account · per-account headroom ÷ hours · why) — `<stateRoot>/review-mix/supply.jsonl` (aliases only, never an e-mail). */
export const reviewSupplyLedgerPath = (stateRoot: string): string => `${stateRoot}/review-mix/supply.jsonl`;
let lastSupplyLine: { root: string; line: string } | null = null;
function recordSupplySplit(stateRoot: string, supply: AdaptiveMix, now: number): void {
  // The rounded split can stay identical while a home's verdict or headroom changes.
  const basis = JSON.stringify([supply.line, supply.rows.map(r => r.accounts.map(a => [a.account, a.headroom, a.why]))]);
  if (lastSupplyLine?.root === stateRoot && lastSupplyLine.line === basis) return;
  try {
    const fs = require('node:fs') as typeof import('node:fs');
    const path = reviewSupplyLedgerPath(stateRoot);
    fs.mkdirSync(`${stateRoot}/review-mix`, { recursive: true });
    fs.appendFileSync(path, `${JSON.stringify({ at: new Date(now).toISOString(), kind: 'review-supply-split', line: supply.line, mix: supply.mix,
      rows: supply.rows.map((r) => ({ reviewer: r.member, percent: r.percent, pace: r.pace, account: r.account, why: r.why,
        accounts: r.accounts.map((a) => ({ account: a.account, headroom: a.headroom, hours: a.hours, why: a.why })) })) })}\n`);
    lastSupplyLine = { root: stateRoot, line: basis };
  } catch { /* observation only — the decision stands */ }
}

/** The live usage pace rows (the same rows `eln usage` paces) · unreadable = null. */
export function livePaceFacts(now = Date.now(), quota = liveGrokQuotaIo()): readonly PaceFact[] | null {
  try {
    const rows = (require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js')).livePacing(now)?.rows;
    // Pace omits the reset marker. Apply the same temporary 0% only to the matching account and window.
    return rows?.map(row => {
      if (row.usedPercent !== null || !row.id.startsWith('grok:')) return row;
      let facts: ReturnType<GrokQuotaIo['rows']>;
      try { facts = quota.rows(); } catch { return row; }
      const fact = facts?.find(r => r.provider === 'grok' && row.id === `grok:${r.account}` && r.resetsAt === row.endMs);
      return fact?.usedPercent === null && grokUsableFromFacts([fact], row.capPercent, now) ? { ...row, usedPercent: 0 } : row;
    }) ?? null;
  } catch { return null; }
}

/** The lowest level across codex accounts (= is there any codex account with room); null = no decision available. */
export function liveCodexLevel(): CodexLevel | null {
  try {
    const { llmAccountDecision } = require('../resource-facts/llm-decide.js') as typeof import('../resource-facts/llm-decide.js');
    const rows = llmAccountDecision('review-mix').accounts.filter((a) => a.provider === 'openai-codex');
    if (!rows.length) return null;
    return rows.map((a) => a.level as CodexLevel).sort()[0] ?? null;
  } catch { return null; }
}

type GrokQuotaRow = {
  readonly account?: string;
  readonly resetsAt?: number;
  readonly quotaObservations?: LlmUsageAccount['quotaObservations'];
  readonly provider?: string;
  readonly usedPercent?: number | null;
  readonly status?: string;
  readonly unmeasuredWeeklyResetAt?: number;
};

export function grokUsableFromFacts(rows: readonly GrokQuotaRow[] | null | undefined, capPercent: number, now = Date.now()): boolean {
  return (rows ?? []).some(row => {
    if (row.provider !== 'grok' || /exhaust|reject|limit|error/i.test(row.status ?? '')) return false;
    if (typeof row.usedPercent === 'number' && Number.isFinite(row.usedPercent)) return row.usedPercent < capPercent;
    if (row.status !== 'unknown' || row.usedPercent !== null || typeof row.unmeasuredWeeklyResetAt !== 'number') return false;
    const age = now - row.unmeasuredWeeklyResetAt;
    // Admit the first refresh interval of a confirmed new window at an effective 0%.
    return age >= 0 && age < LLM_USAGE_REFRESH_MS && 0 < capPercent;
  });
}

/** An exhausted cache verdict takes precedence. Apply both policy caps to the measured or reset-aware account facts. */
export function grokReviewUsable(i: { cached: 'usable' | 'exhausted' | 'unknown'; rows: Parameters<typeof grokUsableFromFacts>[0]; accountCapPercent: number; reviewCapPercent?: number; now?: number }): boolean {
  if (i.cached === 'exhausted') return false;
  if (i.cached === 'usable' && i.reviewCapPercent === undefined) return true;
  return grokUsableFromFacts(i.rows, Math.min(i.accountCapPercent, i.reviewCapPercent ?? Number.POSITIVE_INFINITY), i.now);
}
/** The grok quota sources (the usage-store verdict · the account facts rows · the account cap) — one port for the live reader. */
export interface GrokQuotaIo {
  readonly stateRoot?: string;
  readonly claudeIdentity?: typeof claudeIdentity;
  readonly timestamp?: () => number | undefined;
  readonly cached: () => 'usable' | 'exhausted' | 'unknown';
  readonly rows: () => Parameters<typeof grokUsableFromFacts>[0];
  readonly accountCapPercent: () => number;
}
export function liveGrokQuotaIo(stateRoot = elanousStateRoot()): GrokQuotaIo {
  let reading: ReturnType<typeof readLlmUsageSnapshot> | undefined;
  const snapshot = () => reading === undefined ? (reading = readLlmUsageSnapshot(llmUsageCachePath(stateRoot))) : reading;
  return {
    stateRoot, timestamp: () => snapshot()?.ts,
    cached: () => (require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js')).readCachedGrokQuota(),
    rows: () => snapshot()?.accounts,
    accountCapPercent: () => (require('../resource-facts/index.js') as { capOf: (k: 'grokWeeklyExhaustedPercent') => number }).capOf('grokWeeklyExhaustedPercent'),
  };
}
/** One reading of the grok quota sources (each read once · a throwing source keeps throwing) — judged at several caps without re-reading. */
export function snapshotGrokQuotaIo(io: GrokQuotaIo): GrokQuotaIo {
  const once = <T>(f: () => T): (() => T) => { let v: { ok: true; v: T } | { ok: false; e: unknown } | null = null;
    return () => { if (!v) { try { v = { ok: true, v: f() }; } catch (e) { v = { ok: false, e }; } } if (v.ok) return v.v; throw v.e; }; };
  return { ...io, ...(io.timestamp ? { timestamp: once(io.timestamp) } : {}), cached: once(io.cached), rows: once(io.rows), accountCapPercent: once(io.accountCapPercent) };
}
export function liveGrokUsable(reviewCapPercent?: number, io: GrokQuotaIo = liveGrokQuotaIo(), now = Date.now()): boolean {
  let cached: 'usable' | 'exhausted' | 'unknown' = 'unknown';
  try { cached = io.cached(); } catch { /* the account facts below */ }
  try {
    return grokReviewUsable({ cached, rows: io.rows(), accountCapPercent: io.accountCapPercent(), now, ...(reviewCapPercent !== undefined ? { reviewCapPercent } : {}) });
  } catch { return cached === 'usable' && reviewCapPercent === undefined; }
}
/** The placement path's grok block (a placed review decides with no signals): the policy's review cap over the live quota · null = usable. */
export function grokPlacementBlock(policy: Pick<ReviewMixPolicy, 'grokCapPercent'> = loadReviewMixPolicy(), io: GrokQuotaIo = liveGrokQuotaIo()): string | null {
  return liveGrokUsable(policy.grokCapPercent, io) ? null : 'grok usage at/over the review cap or unmeasured';
}

// Use the existing review pool only. The ledger stores sevenDayUsed as a fraction, just like fuel.
function claudeWeekly(root: string, now: number, selected?: string, asked?: typeof claudeIdentity): number[] | null {
  const hands = loadClaudeHandsPolicy();
  const identify = asked ?? rememberedIdentity(root, hands.fuel.sampleMaxAgeMin * 60_000);
  const accounts = reviewAccounts(hands).filter(a => !selected || a === selected);
  const fuel = readFuel(claudeFuelPath(root));
  let invalidLogin = false;
  const values = accounts.flatMap(account => {
    const s = fuel[account];
    if (s && !matchesLogin(s, account, identify(accountHome(account, hands), account === 'default'))) {
      invalidLogin = true;
      return [];
    }
    const week = s?.windows?.seven_day;
    if (!s || s.account !== account || !Number.isFinite(s.at) || s.at > now || now - s.at > hands.fuel.sampleMaxAgeMin * 60_000
      || !week || !Number.isFinite(week.resetsAt) || week.resetsAt <= now || !Number.isFinite(week.used)) return [];
    return [week.status === 'rejected' || s.overage ? 100 : week.used * 100];
  });
  if (values.length) return values;
  // A home-only fallback cannot prove that it measured the replacement login.
  if (invalidLogin) return null;
  const { readLlmAllocationLedger } = require('../llm-allocation/index.js') as typeof import('../llm-allocation/index.js');
  const ledger = readLlmAllocationLedger(root, { now: new Date(now), maxAgeMin: loadReviewMixPolicy().adaptive?.snapshotMaxAgeMin ?? hands.fuel.sampleMaxAgeMin });
  if (!ledger.ok || Date.parse(ledger.snapshot.writtenAt) > now) return [];
  return ledger.snapshot.claudeRotation.flatMap(a => accounts.includes(a.account) && a.reviewEligible && a.resetAt !== null && a.resetAt > now
    && typeof a.sevenDayUsed === 'number' ? [a.sevenDayUsed * 100] : []);
}

/** One measured account with room suffices. Never substitute the leading session window for an explicit weekly observation. */
export function liveWeeklyUsableAt(io: GrokQuotaIo, now = Date.now(), selectedClaude?: string): ReviewSignals['weeklyUsableAt'] {
  const fresh = (at: number | undefined) => typeof at === 'number' && at <= now && now - at <= LLM_USAGE_STALE_MS;
  let pool: number[] | null | undefined;
  return (cap, provider) => {
    const under = (used: unknown) => typeof used === 'number' && used >= 0 && used < cap;
    try {
      if (provider === 'claude' && io.stateRoot) {
        if (pool === undefined) pool = claudeWeekly(io.stateRoot, now, selectedClaude, io.claudeIdentity);
        if (pool === null) return false;
        if (pool.length) return pool.some(under);
      }
      if (io.timestamp && !fresh(io.timestamp())) return false;
      const source = provider === 'openai-codex' ? 'codex' : provider === 'glm' ? 'zai' : provider;
      if (!['claude', 'codex', 'agy', 'grok', 'zai'].includes(source)) return false;
      const rows = (io.rows() ?? []).filter(r => (r.provider === source || (source === 'codex' && r.provider === 'openai-codex')) && (source !== 'zai' || r.account === 'plan-week')
        && (r.quotaObservations !== undefined || r.resetsAt === undefined || (Number.isFinite(r.resetsAt) && r.resetsAt > now)));
      if (source === 'grok') {
        // Let grokUsableFromFacts check the reset timestamp for unmeasured weekly windows.
        const candidates = rows.filter(r => (r.status === 'ok' && under(r.usedPercent))
          || (r.status === 'unknown' && r.usedPercent === null));
        return liveGrokUsable(cap, { ...io, rows: () => candidates }, now);
      }
      return rows.some(r => {
        if (r.status === 'error') return false;
        if (r.quotaObservations !== undefined) return Array.isArray(r.quotaObservations) && r.quotaObservations.some(q =>
          q?.status === 'ok' && (q.window === 'week' || q.window === 'weekly') && (q.observedAtMs === undefined || fresh(q.observedAtMs))
          && (q.resetsAtMs === undefined || (Number.isFinite(q.resetsAtMs) && q.resetsAtMs > now)) && typeof q.remainingPercent === 'number' && under(100 - q.remainingPercent));
        return r.status === 'ok' && under(r.usedPercent);
      });
    } catch { return false; }
  };
}
/** The placement path's weekly-cap block of one reviewer row (its own cap · its provider's usage) · null = usable. */
export function weeklyPlacementBlock(reviewer: string, rule: { readonly weeklyCapPercent?: number; readonly weeklyUsageProvider?: string } | undefined,
  io: GrokQuotaIo = liveGrokQuotaIo()): string | null {
  if (rule?.weeklyCapPercent === undefined) return null;
  return liveWeeklyUsableAt(io)(rule.weeklyCapPercent, rule.weeklyUsageProvider ?? '') ? null : `${reviewer} usage at/over the review cap or unmeasured${weeklyProviderSuffix(reviewer, rule.weeklyUsageProvider)}`;
}

/** REVIEW-LOOP-TICK-FAST (12-07 01:0x P0 · REVIEW-LOOP ticks 6–16 min on a loaded HQ): the signals below do not depend on the PR,
 *  but every decision (one per waiting PR per tick · the land train's per-car check) re-read them — the review ledger under its lock
 *  (failure streaks), the guardian ledger (codex level), the Claude pool (a `claude -p` probe). One reading serves every decision of
 *  the same process for SIGNALS_TTL_MS (the resource-facts cache window — the same «facts are this fresh» bound) · injected deps
 *  (sims · tests) never read the memo. */
export const SIGNALS_TTL_MS = 30_000; // 출처: #43181 the resource-facts FACTS_TTL_MS window (kit/resource-facts/facts.ts)
type Signals = { readonly policy: ReviewMixPolicy; readonly hands: ClaudeHandsPolicy; readonly signals: ReviewSignals; readonly supply: AdaptiveMix | null };
let signalsMemo: { key: string; at: number; v: Signals } | null = null;
export function resetReviewSignalsMemo(): void { signalsMemo = null; lastSupplyLine = null; }

function liveSignals(deps: LiveSignalDeps, now: number): Signals {
  const injected = deps.now !== undefined || deps.policy !== undefined || deps.hands !== undefined || deps.identity !== undefined || deps.probe !== undefined || deps.loggedIn !== undefined
    || deps.codexLevel !== undefined || deps.grokUsable !== undefined || deps.grokQuota !== undefined || deps.geminiBlocked !== undefined || deps.failing !== undefined
    || deps.paceRows !== undefined || deps.allocation !== undefined;
  const hands = deps.hands ?? loadClaudeHandsPolicy();
  const logins = deps.allocation ? [] : reviewLogins(deps, hands);
  const key = JSON.stringify([deps.stateRoot, logins]);
  const wall = Date.now();
  if (!injected && signalsMemo && signalsMemo.key === key && wall >= signalsMemo.at && wall - signalsMemo.at < SIGNALS_TTL_MS) return signalsMemo.v;
  const policy = deps.policy ?? loadReviewMixPolicy();
  // GUARDIAN-ALLOC-PUBLISH-LIVE (#47081 r1 should ③): with the Guardian's snapshot the Claude pool is the snapshot's — no local probe.
  const accounts = deps.allocation ? [] : liveClaudeAccounts(deps, policy, hands, now, logins);
  const claude = pickClaudeAccount({ accounts, fuel: hands.fuel, maxAgeMin: hands.fuel.sampleMaxAgeMin, now });
  // #47147 r1 m1: each weekly-capped row is judged at its own cap — the quota sources are read once and judged per cap.
  const grokIo = snapshotGrokQuotaIo(deps.grokQuota ?? liveGrokQuotaIo(deps.stateRoot));
  const injectedGrok = deps.grokUsable ? deps.grokUsable() : null; // an injected fact (sims) holds at every cap
  const weekly = liveWeeklyUsableAt(deps.allocation ? grokIo : { ...grokIo,
    claudeIdentity: home => logins.find(login => login.home === home)?.identity ?? null }, now,
    deps.allocation?.claudeAccount ?? claude.account ?? undefined);
  const weeklyUsableAt: ReviewSignals['weeklyUsableAt'] = (cap, provider) => provider === 'grok' && injectedGrok !== null ? injectedGrok : weekly(cap, provider);
  let signals: ReviewSignals = { codexLevel: (deps.codexLevel ?? liveCodexLevel)(), claude, grokUsable: injectedGrok ?? liveGrokUsable(policy.grokCapPercent, grokIo, now),
    weeklyUsableAt,
    geminiBlocked: (deps.geminiBlocked ?? (() => liveGeminiBlocked(deps.stateRoot, now)))(),
    failing: (deps.failing ?? (() => liveReviewFailureBlocks(deps.stateRoot, policy, now)))() };
  // REVIEW-SUPPLY-ADAPTIVE: the split of this reading — the same function the Guardian allocation snapshot uses.
  const alloc = deps.allocation;
  // the snapshot's Claude account as a whole (#47081 r1 should ④: never the local looked/unmeasured mixed with the snapshot's pick)
  if (alloc) signals = { ...signals, claude: { account: alloc.claudeAccount, home: alloc.claudeHome, unmeasured: false,
    looked: alloc.claudeAccount ? [] : [{ account: 'snapshot', resetAt: null, resetFrom: 'none', verdict: 'no Claude review account in the Guardian snapshot' }] } };
  const adapted = alloc
    ? { policy: { ...policy, mix: alloc.mix }, supply: alloc.supply ? { mix: alloc.mix, rows: alloc.supply, line: alloc.supply.map((r) => `${r.member} ${r.percent}`).join(' · ') } : null }
    : adaptiveReviewPolicy({ policy, signals, claudeAccounts: accounts, stopAt: hands.fuel.stopAt,
      paceRows: policy.adaptive ? (deps.paceRows ?? (() => livePaceFacts(now, grokIo)))() : null, now });
  const v: Signals = { policy: adapted.policy, hands, signals, supply: adapted.supply };
  if (!injected && adapted.supply) recordSupplySplit(deps.stateRoot, adapted.supply, now);
  if (!injected) signalsMemo = { key, at: Date.now(), v }; // the window starts when the reading is done (a slow probe never expires it at once)
  return v;
}

/** REVIEW-SUPPLY-ADAPTIVE: `policy` with this reading's adaptive split (the same liveSignals the decision uses) — for callers that decide
 *  the primary themselves (review placement). No `adaptive` in the policy = the policy as is. */
export function liveAdaptivePolicy(policy: ReviewMixPolicy, stateRoot: string, now = Date.now(), facts: Omit<LiveSignalDeps, 'stateRoot' | 'policy' | 'now' | 'allocation'> = {}): ReviewMixPolicy {
  if (!policy.adaptive) return policy;
  const v = liveSignals({ ...facts, stateRoot, policy, now }, now);
  if (v.supply) recordSupplySplit(stateRoot, v.supply, now); // an injected policy skips the memo — the basis row is still written
  return v.policy;
}

/** The ONE live review decision every caller uses. */
export function liveReviewDecision(pr: number, deps: LiveSignalDeps & { readonly authorFamilies?: readonly string[] }): ReviewDecision {
  const now = deps.now ?? Date.now();
  const { policy, hands, signals, supply } = liveSignals(deps, now);
  const d = decideReviewer({ pr, policy, defaultHome: accountHome('default', hands), ...(deps.authorFamilies !== undefined ? { authorFamilies: deps.authorFamilies } : {}), signals, stickyReview: liveStickyReview(deps.stateRoot, pr, policy, now) });
  if (!supply) return d;
  // GUARDIAN-ALLOC-PUBLISH-LIVE ③: terra runs on the codex account the same pace pick chose (ELANOUS_CODEX_ACCOUNT · the codex backend's pin).
  // REVIEW-NO-HARDCODED-REVIEWERS B2: a paced (non-pool) reviewer in the order rides the account its pace pick chose on its account env.
  const env: Record<string, string> = { ...d.env }; let accounts = '';
  for (const r of d.order) {
    const row = policy.reviewers[r];
    const account = row.accountEnv && !row.accountPool ? supply.rows.find((x) => x.member === r)?.account ?? null : null;
    if (account) { env[row.accountEnv!] = account; accounts += ` · ${r} account ${account}`; }
  }
  return { ...d, env, supply: supply.rows, line: `${d.line} · supply ${supply.line}${accounts}` };
}
