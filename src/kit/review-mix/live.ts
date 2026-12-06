// REVIEW-MIX-CLAUDE-ACP-HALF — the live signals of the review mix (IO side of ./index.ts). Every review caller asks
// `liveReviewDecision(pr)`; nothing else reads these signals for a review.
//   codex level : kit/resource-facts llmAccountDecision (guardian ledger levels · llm-accounts.yaml) — lowest level across codex accounts
//   Claude pool : claude-hands.yaml review accounts → home (accountHome) → login present? → latest rate_limit_event sample
//                 (<state>/review-mix/claude-fuel.json · re-read by one cheap `claude -p … --output-format stream-json` per
//                 logged-in account when older than claude_pool.probe_max_age_min)
//   grok        : the cached grok usage (readCachedGrokQuota · weekly cap of llm-accounts.yaml) — unknown = not usable
//   gemini-acp  : agy installed with its login home (~/.gemini/antigravity-cli) ⊕ no usage-limit block in force
//                 (<state>/review-mix/gemini-block.json — written by recordReviewerFailure when an agy review fails on its
//                 quota/limit or login; until = the stated reset, else blocked.gemini-acp.usage_limit_block_min)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { agyBinCandidatePaths } from '../../acp/agy-bin-policy.js';
import { accountHome, fuelSampleFromEvent, loadClaudeHandsPolicy, reviewAccounts, type ClaudeHandsPolicy, type FuelSample } from '../claude-hands/index.js';
import { decideReviewer, loadReviewMixPolicy, pickClaudeAccount, reviewFailureStreaks, type ClaudeAccountState, type CodexLevel, type ReviewDecision, type ReviewMixPolicy, type ReviewSignals, type Reviewer } from './index.js';

export const claudeFuelPath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'claude-fuel.json');
/** REVIEW-LOOP-TICK-FAST: when each account was last PROBED (success or not) — a probe that saw no rate_limit_event used to leave
 *  no trace, so every decision (one per waiting PR, every tick, every door) spawned `claude -p` again with its 90 s timeout. */
export const claudeProbePath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'claude-fuel-probes.json');

/** A home holds a login: `<home>/.credentials.json`, or a `.claude.json` with an oauthAccount (the default home's sits beside it). */
export function homeLoggedIn(home: string, isDefault: boolean, userHome = homedir()): boolean {
  if (existsSync(join(home, '.credentials.json'))) return true;
  for (const f of [join(home, '.claude.json'), ...(isDefault ? [join(userHome, '.claude.json')] : [])]) {
    try { const d = JSON.parse(readFileSync(f, 'utf8')) as { oauthAccount?: unknown }; if (d.oauthAccount && typeof d.oauthAccount === 'object') return true; } catch { /* next */ }
  }
  return false;
}

function readFuel(path: string): Record<string, FuelSample> {
  try { const d = JSON.parse(readFileSync(path, 'utf8')) as unknown; return d && typeof d === 'object' && !Array.isArray(d) ? d as Record<string, FuelSample> : {}; } catch { return {}; }
}
function readProbes(path: string): Record<string, number> {
  try {
    const d = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return {};
    return Object.fromEntries(Object.entries(d as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
  } catch { return {}; }
}
/** Claim this account's probe under a lock (re-read inside it): true = this process probes now · false = another process claimed it
 *  inside the window. A lock failure claims nothing (no probe this decision — the stale sample stands; the next decision retries). */
function claimProbe(path: string, account: string, now: number, maxAgeMs: number): boolean {
  try {
    const { acquireLockSync } = require('../../storage/file-lock.js') as typeof import('../../storage/file-lock.js');
    mkdirSync(dirname(path), { recursive: true });
    const release = acquireLockSync(`${path}.lock`);
    try {
      const cur = readProbes(path); const at = cur[account];
      if (typeof at === 'number' && now >= at && now - at < maxAgeMs) return false;
      cur[account] = now; writeFuel(path, cur as unknown as Record<string, FuelSample>);
      return true;
    } finally { release(); }
  } catch { return false; }
}
function writeFuel(path: string, d: Record<string, FuelSample>): void {
  try { mkdirSync(dirname(path), { recursive: true }); const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(d)}\n`); renameSync(tmp, path); } catch { /* fail-open: the next decision re-probes */ }
}

/** One cheap subscription call on the account's home; its stream-json `rate_limit_event` line → a sample (null = none seen). */
export function probeClaudeFuel(account: string, home: string, isDefault: boolean, model: string, now = Date.now()): FuelSample | null {
  // A test run never spends a subscription call: no sample (the account reads as unmeasured).
  if (process.env.NODE_ENV === 'test') return null;
  const { resolveBackendSpawn, claudeBackend } = require('../../agent-mission/backends.js') as typeof import('../../agent-mission/backends.js');
  const { env } = resolveBackendSpawn(claudeBackend, process.env);
  const r = spawnSync('claude', ['-p', '--model', model, '--output-format', 'stream-json', '--verbose', 'reply with: ok'], {
    encoding: 'utf8', timeout: 90_000, env: { ...env, NODE_ENV: process.env.NODE_ENV, ...(isDefault ? {} : { CLAUDE_CONFIG_DIR: home }) },
  });
  for (const line of (r.stdout ?? '').split('\n')) {
    if (!line.includes('"rate_limit_event"')) continue;
    try { const s = fuelSampleFromEvent(JSON.parse(line), account, now); if (s) return s; } catch { /* next line */ }
  }
  return null;
}

export interface LiveSignalDeps {
  readonly stateRoot: string;
  readonly now?: number;
  readonly policy?: ReviewMixPolicy;
  readonly hands?: ClaudeHandsPolicy;
  readonly probe?: typeof probeClaudeFuel;
  readonly loggedIn?: (home: string, isDefault: boolean) => boolean;
  readonly codexLevel?: () => CodexLevel | null;
  readonly grokUsable?: () => boolean;
  readonly geminiBlocked?: () => string | null;
  /** LAND-CAPACITY-AUTOSCALE ⑤: reviewers out on a failure streak · default = the review stage ledger's results. */
  readonly failing?: () => Partial<Record<Reviewer, string>>;
}

/** LAND-CAPACITY-AUTOSCALE ⑤: the review stage ledger's result rows (`stage-ledger/review.jsonl` · REVIEW-STAGE-ONE-LEDGER) → the
 *  reviewers out on a failure streak (policy blocked.failure_streak) · unreadable ledger / no rule → none (fail-open: the mix as is). */
function liveReviewFailing(stateRoot: string, policy: ReviewMixPolicy, now = Date.now()): Partial<Record<Reviewer, string>> {
  if (!policy.failureStreak) return {};
  try {
    const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
    const read = fileReviewLedgerStore(stateRoot).read();
    if (!read.ok) return {};
    const results = read.rows.flatMap((r) => {
      const row = r as unknown as { phase?: string; at?: string; meta?: { reviewer?: unknown; failed?: unknown; overload?: unknown; refused?: unknown; failureReason?: unknown } };
      if (row.phase !== 'result' || typeof row.meta?.reviewer !== 'string') return [];
      const at = Date.parse(row.at ?? '');
      // REVIEW-REFUSAL-NOT-REVIEWER: `refused` rows ⊕ rows written before it whose reason already names a refusal class
      const refused = typeof row.meta.refused === 'string' || (typeof row.meta.failureReason === 'string' && REFUSAL_REASON_RE.test(row.meta.failureReason));
      return Number.isFinite(at) ? [{ reviewer: row.meta.reviewer, at, failed: row.meta.failed === true, overload: row.meta.overload === true, refused }] : [];
    });
    return reviewFailureStreaks(results, policy.failureStreak, now);
  } catch { return {}; }
}

/** The `self review` refusal classes (PR state, not reviewer health) as they appear in a pre-`refused` row's failureReason. */
const REFUSAL_REASON_RE = /\b(waiver-needed|delta-base-invalid)\b/u;

export const geminiBlockPath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'gemini-block.json');

/** agy present (binary ⊕ its login home) — the same probe the provider detector uses for agy (src/llm/provider-detect.ts). */
export function agyInstalled(userHome = homedir()): boolean {
  const bin = agyBinCandidatePaths(userHome).some((p) => existsSync(p));
  return bin && existsSync(join(userHome, '.gemini', 'antigravity-cli'));
}

/** Why gemini-acp cannot review now (null = usable): no agy · a usage-limit / login block still in force. */
export function liveGeminiBlocked(stateRoot: string, now = Date.now(), installed = agyInstalled): string | null {
  if (!installed()) return 'agy not installed or no login home';
  try {
    const d = JSON.parse(readFileSync(geminiBlockPath(stateRoot), 'utf8')) as { until?: number; reason?: string };
    if (typeof d.until === 'number' && d.until > now) return `${d.reason ?? 'blocked'} until ${new Date(d.until).toISOString()}`;
  } catch { /* no block */ }
  return null;
}

/** A review lane on an ACP reviewer failed: a quota/limit or login failure of gemini-acp blocks it until the stated reset
 *  (else the policy's usage_limit_block_min) so the next decision moves its PRs to the other half. Other failures: no block. */
export function recordReviewerFailure(input: { stateRoot: string; reviewer: string; message: string; now?: number; policy?: ReviewMixPolicy }): string | null {
  if (input.reviewer !== 'gemini-acp') return null;
  const now = input.now ?? Date.now();
  const { classifyHandFailure } = require('../../acp/acp-hand-event-adapter.js') as typeof import('../../acp/acp-hand-event-adapter.js');
  const f = classifyHandFailure(new Error(input.message), () => new Date(now));
  if (f.class !== 'usage_limit' && f.class !== 'auth') return null;
  const policy = input.policy ?? loadReviewMixPolicy();
  const reset = f.resetAt ? Date.parse(f.resetAt) : NaN;
  const until = Number.isFinite(reset) && reset > now ? reset : now + policy.geminiUsageBlockMin * 60_000;
  const reason = f.class === 'usage_limit' ? 'agy usage limit' : 'agy login';
  const path = geminiBlockPath(input.stateRoot);
  try { mkdirSync(dirname(path), { recursive: true }); const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify({ until, reason, at: now })}\n`); renameSync(tmp, path); } catch { /* fail-open */ }
  return `${reason} until ${new Date(until).toISOString()}`;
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

export function liveGrokUsable(): boolean {
  try { return (require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js')).readCachedGrokQuota() === 'usable'; } catch { return false; }
}

/** The Claude pool states, probing a stale logged-in account once (sample cache under the state root). */
export function liveClaudeAccounts(deps: LiveSignalDeps, policy: ReviewMixPolicy, hands: ClaudeHandsPolicy, now: number): ClaudeAccountState[] {
  const path = claudeFuelPath(deps.stateRoot);
  const cache = readFuel(path);
  let dirty = false;
  const probePath = claudeProbePath(deps.stateRoot);
  const probes = readProbes(probePath);
  const out = reviewAccounts(hands).map((account) => {
    const isDefault = account === 'default';
    const home = accountHome(account, hands);
    const loggedIn = (deps.loggedIn ?? homeLoggedIn)(home, isDefault);
    let sample = cache[account] ?? null;
    const maxAgeMs = policy.claudePool.probeMaxAgeMin * 60_000;
    // one probe per account per probe_max_age_min, whatever it returned (a failed probe is not retried on the next PR)
    const probedAt = probes[account];
    const probedRecently = typeof probedAt === 'number' && now >= probedAt && now - probedAt < maxAgeMs;
    if (loggedIn && (!sample || now - sample.at > maxAgeMs) && !probedRecently && claimProbe(probePath, account, now, maxAgeMs)) {
      // the claim is written BEFORE the probe (#43194 review): a concurrent process (another door · the train) sees it and skips
      const fresh = (deps.probe ?? probeClaudeFuel)(account, home, isDefault, policy.claudePool.probeModel, now);
      if (fresh) { sample = fresh; cache[account] = fresh; dirty = true; }
    }
    return { account, home, loggedIn, sample, resetHint: hands.accounts[account]?.resetHint ?? null };
  });
  if (dirty) writeFuel(path, cache);
  return out;
}

/** REVIEW-LOOP-TICK-FAST (12-07 01:0x P0 · REVIEW-LOOP ticks 6–16 min on a loaded HQ): the signals below do not depend on the PR,
 *  but every decision (one per waiting PR per tick · the land train's per-car check) re-read them — the review ledger under its lock
 *  (failure streaks), the guardian ledger (codex level), the Claude pool (a `claude -p` probe). One reading serves every decision of
 *  the same process for SIGNALS_TTL_MS (the resource-facts cache window — the same «facts are this fresh» bound) · injected deps
 *  (sims · tests) never read the memo. */
export const SIGNALS_TTL_MS = 30_000; // 출처: #43181 the resource-facts FACTS_TTL_MS window (kit/resource-facts/facts.ts)
type Signals = { readonly policy: ReviewMixPolicy; readonly hands: ClaudeHandsPolicy; readonly signals: ReviewSignals };
let signalsMemo: { key: string; at: number; v: Signals } | null = null;
export function resetReviewSignalsMemo(): void { signalsMemo = null; }

function liveSignals(deps: LiveSignalDeps, now: number): Signals {
  const injected = deps.now !== undefined || deps.policy !== undefined || deps.hands !== undefined || deps.probe !== undefined || deps.loggedIn !== undefined
    || deps.codexLevel !== undefined || deps.grokUsable !== undefined || deps.geminiBlocked !== undefined || deps.failing !== undefined;
  const key = deps.stateRoot;
  const wall = Date.now();
  if (!injected && signalsMemo && signalsMemo.key === key && wall >= signalsMemo.at && wall - signalsMemo.at < SIGNALS_TTL_MS) return signalsMemo.v;
  const policy = deps.policy ?? loadReviewMixPolicy();
  const hands = deps.hands ?? loadClaudeHandsPolicy();
  const accounts = liveClaudeAccounts(deps, policy, hands, now);
  const claude = pickClaudeAccount({ accounts, fuel: hands.fuel, maxAgeMin: hands.fuel.sampleMaxAgeMin, now });
  const v: Signals = { policy, hands, signals: { codexLevel: (deps.codexLevel ?? liveCodexLevel)(), claude, grokUsable: (deps.grokUsable ?? liveGrokUsable)(),
    geminiBlocked: (deps.geminiBlocked ?? (() => liveGeminiBlocked(deps.stateRoot, now)))(),
    failing: (deps.failing ?? (() => liveReviewFailing(deps.stateRoot, policy, now)))() } };
  if (!injected) signalsMemo = { key, at: Date.now(), v }; // the window starts when the reading is done (a slow probe never expires it at once)
  return v;
}

/** The ONE live review decision every caller uses. */
export function liveReviewDecision(pr: number, deps: LiveSignalDeps & { readonly authorFamilies?: readonly string[] }): ReviewDecision {
  const now = deps.now ?? Date.now();
  const { policy, hands, signals } = liveSignals(deps, now);
  return decideReviewer({ pr, policy, defaultHome: accountHome('default', hands), ...(deps.authorFamilies !== undefined ? { authorFamilies: deps.authorFamilies } : {}), signals });
}
