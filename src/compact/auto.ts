import { debug } from '../debug/log.js';
import { relayWindowOf } from '../llm/brain-relay/policy.js';
import { resolveModelContextWindow } from '../models/context-window.js';
import { estimateMessagesTokens, type MessageLike } from '../tokens.js';
import type { ChatAutoCompactConfig } from '../user-config/chat.js';

export interface AutoCompactDecision {
  fire: boolean;
  reason: string;
  usedTokens: number;
  maxTokens: number;
  windowTokens: number;
  budgetTokens?: number;
  ratio: number;
  preserveLastN: number;
  partial: boolean;
}

const guessed = new Set<string>();
/** A brain nobody knows gets the smallest window: its body then forgets what it read again and again (12-22: 14 times in 6 minutes). The log
 *  says so once per name and reason. */
function defaultWindow(modelId: string | undefined, why?: string): number {
  const name = modelId?.trim() || '(none)';
  const said = `${name}\n${why ?? ''}`;
  if (!guessed.has(said)) { guessed.add(said); debug.log('compact.window', 'unknown-brain-default-window', { model: name, contextWindow: 32_000, ...(why ? { why } : {}) }, { level: 'warn' }); }
  return 32_000;
}

function inferContextWindow(modelId: string | undefined): number {
  const relay = relayWindowOf(modelId?.trim());
  if (relay && relay.tokens === null) return defaultWindow(modelId, relay.why);   // hq:<unknown>-claude is no claude
  const m = (modelId ?? '').toLowerCase();
  if (m.includes('claude')) return 200_000;
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('gpt-4') || m.includes('gpt-5') || m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4')) {
    return 128_000;
  }
  if (m.includes('grok')) return 128_000;
  if (m.startsWith('local:')) return 32_000;
  return defaultWindow(modelId);
}

/** The window shouldAutoCompact measures against — catalog first, then the family table. */
export function resolveAutoCompactWindow(modelId: string | undefined): number {
  return resolveModelContextWindow(modelId) ?? inferContextWindow(modelId);
}

export function shouldAutoCompact(
  messages: MessageLike[],
  modelId: string | undefined,
  config: ChatAutoCompactConfig,
  observedInputTokens?: number,
): AutoCompactDecision {
  const hasObservedInputTokens = typeof observedInputTokens === 'number'
    && Number.isFinite(observedInputTokens)
    && observedInputTokens >= 0;
  const estimatedTokens = estimateMessagesTokens(messages);
  // Provider usage captures model/tokenizer overhead; current history also
  // includes tool output appended since that provider response.
  const usedTokens = hasObservedInputTokens ? Math.max(observedInputTokens, estimatedTokens) : estimatedTokens;
  const windowTokens = resolveModelContextWindow(modelId) ?? inferContextWindow(modelId);
  const configuredBudget = config.workingBudgetTokens;
  const budgetTokens = typeof configuredBudget === 'number'
    && Number.isInteger(configuredBudget)
    && configuredBudget > 0
    ? configuredBudget
    : undefined;
  const maxTokens = budgetTokens === undefined ? windowTokens : Math.min(windowTokens, budgetTokens);
  const ratio = maxTokens > 0 ? usedTokens / maxTokens : 0;
  const decision = {
    usedTokens,
    maxTokens,
    windowTokens,
    budgetTokens,
    ratio,
    preserveLastN: config.preserveLastN,
    partial: config.partial,
  };
  if (!config.enabled) return { fire: false, reason: 'disabled', ...decision };
  if (ratio < config.triggerRatio) return { fire: false, reason: 'under-threshold', ...decision };
  return { fire: true, reason: 'threshold-exceeded', ...decision };
}
