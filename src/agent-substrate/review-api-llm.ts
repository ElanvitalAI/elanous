import { debug } from '../debug/log.js';
import { getProvider, getProviderForConfig, NoLlmProviderAvailableError, streamLLM } from '../llm.js';
import { reviewReasoningEffort } from '../model-tier/review-effort.js';
import { getUserConfig, resolveRoleLlm } from '../user-config.js';
import type { RoleLlmResolution, UserConfig } from '../user-config/types.js';
import type { SelfReviewCliDeps } from './self-review-cli.js';

/** How hard the reviewer thinks. A rented server has no sign-in of its own: its review thinks over the relay of headquarters
 *  (`hq:<backend>`), and there is no role model to read there. On 2026-12-31 such reviews ended here with «No LLM provider
 *  available» before its first word. The role keeps its own tier; only the provider, whose table says what the tier means, is named.
 *  Every other error ends the review with its own words. */
export function reviewEffortHere(role: (config?: UserConfig) => RoleLlmResolution = config => resolveRoleLlm('review', { config })): ReturnType<typeof reviewReasoningEffort> {
  try { return reviewReasoningEffort(role()); } catch (error) {
    if (!(error instanceof NoLlmProviderAvailableError)) throw error;
    const config = getUserConfig();
    return reviewReasoningEffort(role({ ...config, llm: { ...config.llm, provider: 'openai-codex' } }));
  }
}

/** The reviewer over an API. With an explicit `--model` the provider is pinned to that model: it fails aloud and never moves to another one. */
export const makeReviewApiLlm: SelfReviewCliDeps['makeApiLlm'] = (model, o) => {
  const effort = reviewEffortHere();
  return async (prompt: string) => {
    // REVIEW-NATIVE-ACP-CHANNELS — a native-channel review runs on the subscription or not at all (fail visible).
    if (o?.subscriptionOnly) {
      const { assertNativeReviewSubscription } = await import('./review-channel.js');
      assertNativeReviewSubscription(o.providerName ?? '');
    }
    let configuredProvider;
    if (o?.providerName) {
      try {
        const config = getUserConfig();
        configuredProvider = getProviderForConfig({ ...config, llm: { ...config.llm, provider: o.providerName } }, model);
      } catch (error) {
        debug.log('self-review', 'role-review-config-provider-error', {
          provider: o.providerName, model, source: 'roleLlm.review',
          reason: error instanceof Error ? error.message : String(error),
        }, { level: 'error' });
        throw error;
      }
    }
    return streamLLM([{ role: 'user', content: prompt }], () => {}, {
      model,
      // The adapter's default of 2048 cuts a review: a cut VERDICT or MUST-FIX line reads as «not reviewed».
      maxTokens: 16_000, // not-policy: the same room for an answer as before this file
      ...(configuredProvider ? { provider: configuredProvider } : o?.pinProvider ? { provider: getProvider(model) } : {}),
      ...(o?.onResolved ? { onResolvedProvider: o.onResolved } : {}),
      ...(effort ? { reasoningEffort: effort } : {}),
      // Text-only turn: no tools are offered, nothing is executed (read-only by construction · review-channel.ts).
      ...(o?.subscriptionOnly ? { subscriptionOnly: true } : {}),
    });
  };
};
