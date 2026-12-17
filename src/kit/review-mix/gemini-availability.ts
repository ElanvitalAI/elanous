import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { agyBinCandidatePaths } from '../../acp/agy-bin-policy.js';
import { loadReviewMixPolicy, type ReviewMixPolicy } from './index.js';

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
  // REVIEW-NO-HARDCODED-REVIEWERS B2: only a reviewer whose policy row carries a usage-limit rule is blocked by its failure (no name).
  const policy = input.policy ?? loadReviewMixPolicy();
  const minutes = (policy.blockRules as Readonly<Record<string, { usageLimitBlockMin?: number } | undefined>>)[input.reviewer]?.usageLimitBlockMin;
  if (minutes === undefined) return null;
  const now = input.now ?? Date.now();
  const { classifyHandFailure } = require('../../acp/acp-hand-event-adapter.js') as typeof import('../../acp/acp-hand-event-adapter.js');
  const f = classifyHandFailure(new Error(input.message), () => new Date(now));
  if (f.class !== 'usage_limit' && f.class !== 'auth') return null;
  const reset = f.resetAt ? Date.parse(f.resetAt) : NaN;
  const until = Number.isFinite(reset) && reset > now ? reset : now + minutes * 60_000;
  const reason = f.class === 'usage_limit' ? 'agy usage limit' : 'agy login';
  const path = geminiBlockPath(input.stateRoot);
  try { mkdirSync(dirname(path), { recursive: true }); const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify({ until, reason, at: now })}\n`); renameSync(tmp, path); } catch { /* fail-open */ }
  return `${reason} until ${new Date(until).toISOString()}`;
}
