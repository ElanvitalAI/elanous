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
import { accountHome, fuelSampleFromEvent, loadClaudeHandsPolicy, reviewAccounts, type ClaudeHandsPolicy, type FuelSample } from '../claude-hands/index.js';
import { decideReviewer, loadReviewMixPolicy, pickClaudeAccount, reviewFailureStreaks, type ClaudeAccountState, type CodexLevel, type ReviewDecision, type ReviewMixPolicy, type Reviewer } from './index.js';

export const claudeFuelPath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'claude-fuel.json');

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
      const row = r as unknown as { phase?: string; at?: string; meta?: { reviewer?: unknown; failed?: unknown; overload?: unknown } };
      if (row.phase !== 'result' || typeof row.meta?.reviewer !== 'string') return [];
      const at = Date.parse(row.at ?? '');
      return Number.isFinite(at) ? [{ reviewer: row.meta.reviewer, at, failed: row.meta.failed === true, overload: row.meta.overload === true }] : [];
    });
    return reviewFailureStreaks(results, policy.failureStreak, now);
  } catch { return {}; }
}

export const geminiBlockPath = (stateRoot: string): string => join(stateRoot, 'review-mix', 'gemini-block.json');

/** agy present (binary ⊕ its login home) — the same probe the provider detector uses for agy (src/llm/provider-detect.ts). */
export function agyInstalled(userHome = homedir()): boolean {
  const bin = ['/opt/homebrew/bin/agy', '/usr/local/bin/agy', join(userHome, '.local', 'bin', 'agy')].some((p) => existsSync(p));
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
  const out = reviewAccounts(hands).map((account) => {
    const isDefault = account === 'default';
    const home = accountHome(account, hands);
    const loggedIn = (deps.loggedIn ?? homeLoggedIn)(home, isDefault);
    let sample = cache[account] ?? null;
    if (loggedIn && (!sample || now - sample.at > policy.claudePool.probeMaxAgeMin * 60_000)) {
      const fresh = (deps.probe ?? probeClaudeFuel)(account, home, isDefault, policy.claudePool.probeModel, now);
      if (fresh) { sample = fresh; cache[account] = fresh; dirty = true; }
    }
    return { account, home, loggedIn, sample, resetHint: hands.accounts[account]?.resetHint ?? null };
  });
  if (dirty) writeFuel(path, cache);
  return out;
}

/** The ONE live review decision every caller uses. */
export function liveReviewDecision(pr: number, deps: LiveSignalDeps & { readonly authorFamilies?: readonly string[] }): ReviewDecision {
  const now = deps.now ?? Date.now();
  const policy = deps.policy ?? loadReviewMixPolicy();
  const hands = deps.hands ?? loadClaudeHandsPolicy();
  const accounts = liveClaudeAccounts(deps, policy, hands, now);
  const claude = pickClaudeAccount({ accounts, fuel: hands.fuel, maxAgeMin: hands.fuel.sampleMaxAgeMin, now });
  return decideReviewer({ pr, policy, defaultHome: accountHome('default', hands), ...(deps.authorFamilies !== undefined ? { authorFamilies: deps.authorFamilies } : {}),
    signals: { codexLevel: (deps.codexLevel ?? liveCodexLevel)(), claude, grokUsable: (deps.grokUsable ?? liveGrokUsable)(),
      geminiBlocked: (deps.geminiBlocked ?? (() => liveGeminiBlocked(deps.stateRoot, now)))(),
      failing: (deps.failing ?? (() => liveReviewFailing(deps.stateRoot, policy, now)))() } });
}
