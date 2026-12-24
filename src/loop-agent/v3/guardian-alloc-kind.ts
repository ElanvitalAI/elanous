// LOOP-AGENT v3 Guardian LLM allocation publisher (RES-LLM-ALLOC-UNDER-GUARDIAN).
// Runs inside Guardian's fuel/patrol loop so Guardian is the single writer of <stateRoot>/llm-allocation/snapshot.json.
import {
  computeLlmAllocation,
  readLlmAllocationLedger,
  writeLlmAllocationLedger,
  type ComputeLlmAllocationInput,
  type LlmAllocationSnapshot,
  type WriteLlmAllocationResult,
} from '../../kit/llm-allocation/index.js';

export type PublishGuardianLlmAllocationResult =
  | { readonly ok: true; readonly snapshot: LlmAllocationSnapshot; readonly write: Extract<WriteLlmAllocationResult, { ok: true }> }
  | { readonly ok: false; readonly error: string };

/** Compute and atomically persist the next Guardian-owned LLM allocation snapshot under `stateRoot`. */
export function publishGuardianLlmAllocation(
  stateRoot: string,
  input: Omit<ComputeLlmAllocationInput, 'prev'>,
): PublishGuardianLlmAllocationResult {
  const existing = readLlmAllocationLedger(stateRoot);
  const prev = existing.ok ? existing.snapshot : null;
  let snapshot: LlmAllocationSnapshot;
  try {
    snapshot = computeLlmAllocation({ ...input, prev });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const write = writeLlmAllocationLedger(stateRoot, snapshot, 'GUARDIAN');
  if (!write.ok) return { ok: false, error: write.error };
  return { ok: true, snapshot, write };
}

/** GUARDIAN-ALLOC-PUBLISH-LIVE (대표 12-17 «중앙 브레인 공급과 맞아야» · #47055 FU④): the snapshot was computed only in sims — no live
 *  caller, so <stateRoot>/llm-allocation/snapshot.json never existed and every consumer decided on its own. The guardian pulse calls
 *  this every tick: the live inputs (llm-accounts decision · the packs · the Claude pool with its fuel probe · grok · agy · the usage
 *  pace rows) → computeLlmAllocation → the single write door. Any read failure = no publish (the consumers' stale rule takes over). */
export function publishLiveLlmAllocation(stateRoot: string, now = new Date()): PublishGuardianLlmAllocationResult {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { llmAccountDecision } = require('../../kit/resource-facts/llm-decide.js') as typeof import('../../kit/resource-facts/llm-decide.js');
    const { loadLlmAccountPack } = require('../../kit/resource-facts/llm-accounts.js') as typeof import('../../kit/resource-facts/llm-accounts.js');
    const { loadReviewMixPolicy } = require('../../kit/review-mix/index.js') as typeof import('../../kit/review-mix/index.js');
    const { loadClaudeHandsPolicy } = require('../../kit/claude-hands/index.js') as typeof import('../../kit/claude-hands/index.js');
    const { codexAccountsWithoutLogin } = require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js');
    const live = require('../../kit/review-mix/live.js') as typeof import('../../kit/review-mix/live.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const reviewMix = loadReviewMixPolicy();
    const claudeHands = loadClaudeHandsPolicy();
    const nowMs = now.getTime();
    return publishGuardianLlmAllocation(stateRoot, {
      llmDecision: llmAccountDecision('guardian-alloc', now), llmPack: loadLlmAccountPack().pack, noLogin: codexAccountsWithoutLogin(), reviewMix, claudeHands,
      claudeAccounts: live.liveClaudeAccounts({ stateRoot }, reviewMix, claudeHands, nowMs),
      ...((io) => ({ grokUsable: live.liveGrokUsable(reviewMix.grokCapPercent, io, nowMs),
        weeklyUsableAt: live.liveWeeklyUsableAt(io, nowMs) }))(live.snapshotGrokQuotaIo(live.liveGrokQuotaIo(stateRoot))),
      geminiBlocked: live.liveGeminiBlocked(stateRoot, nowMs),
      paceRows: live.livePaceFacts(nowMs), now,
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
