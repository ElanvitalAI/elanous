import type { UserConfig } from '../user-config/types.js';
import { resolveLlmTier, type LlmTierSource } from './tier-resolver.js';
import { acpModelForTier } from '../llm/acp-llm/backends.js';
import type { ModelTier } from './types.js';
import type { ReasoningLevel } from '../user-config/types.js';

export type TurnReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
const REASONING_EFFORT: Record<ReasoningLevel, TurnReasoningEffort> = { off: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' };

/** Only a person's explicit LLM choice changes a chat turn's model. */
export function explicitTurnTier(
  cfg: UserConfig,
  sessionId: string,
): { model: string; tier: ModelTier; source: LlmTierSource; reasoningEffort?: TurnReasoningEffort } | undefined {
  try {
    const resolved = resolveLlmTier(cfg.modelTier, cfg.llm.provider, { sessionId });
    if (resolved.source !== 'session-override' && resolved.source !== 'user-config-surface') return undefined;
    // Codex tiers can share a model while differing by reasoning level (low·medium·high),
    // so carrying the model alone left the slider a no-op there (10-01 live).
    const reasoningEffort = resolved.reasoningLevel ? REASONING_EFFORT[resolved.reasoningLevel] : undefined;
    // ACP-PARITY-MODEL-REFS: the tier table names another family's (paid HTTP) model; an `agy:`/`claude:` route moves along its own ladder.
    const acp = acpModelForTier(cfg.llm.model, resolved.tier);
    if (acp) return { model: acp, tier: resolved.tier, source: resolved.source };
    return { model: resolved.model, tier: resolved.tier, source: resolved.source, ...(reasoningEffort ? { reasoningEffort } : {}) };
  } catch {
    return undefined;
  }
}
