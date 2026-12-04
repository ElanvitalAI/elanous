import { explicitTurnTier } from '../../model-tier/turn-tier.js';
import { getUserConfig } from '../../user-config/reader.js';
import { getSessionProvider } from '../../tui-client/session-provider.js';
import { PROVIDER_DEFAULT_MODEL } from '../../user-config.js';
import { extractSessionProviderTurnConfig } from '../../repl/session-provider-turn.js';
import type { UserConfig } from '../../user-config/types.js';
import { parseAcpModelRef } from '../../llm/acp-llm/backends.js';

/** The provider/model the NEXT request will use, as the TUI knows it without reading credentials or starting a
 *  provider. One resolver for the status bar, `/status` and `/provider` so they cannot disagree
 *  (TUI-MODEL-DISPLAY-CONSISTENT). */
export function resolveNextTuiSelection(
  sessionId?: string,
  session?: { readonly provider?: string; readonly model?: string } | null,
  config: UserConfig = getUserConfig(),
): { readonly provider: string; readonly model: string } {
  const selected = sessionId ? getSessionProvider(sessionId) : undefined;
  // Match the REPL turn: merge the session provider first, then resolve its explicit tier.
  const turnConfig = extractSessionProviderTurnConfig(config, selected, true);
  const override = sessionId ? explicitTurnTier(turnConfig, sessionId)?.model : undefined;
  const provider = selected?.provider
    ?? (config.llm.provider === 'auto' ? session?.provider ?? config.llm.provider : config.llm.provider);
  // An explicitly selected ACP model is routed directly to its subscription backend.
  const model = (selected?.model && parseAcpModelRef(selected.model) ? selected.model : undefined) || override || selected?.model
    || (selected && selected.provider !== config.llm.provider ? PROVIDER_DEFAULT_MODEL[selected.provider] : undefined)
    || (config.llm.model === 'auto' ? session?.model : undefined)
    || config.llm.model || session?.model
    // DEMO-ENGLISH-FIRST-RUN: first run saves the provider with an empty model — show that provider's default, not «unset».
    || PROVIDER_DEFAULT_MODEL[provider as keyof typeof PROVIDER_DEFAULT_MODEL] || 'unset';
  return { provider, model };
}

/** Current configured/selected model label without reading credentials or starting a provider. */
export function readNextTuiStatusModel(
  sessionId?: string,
  session?: { readonly provider?: string; readonly model?: string } | null,
): string {
  const { provider, model } = resolveNextTuiSelection(sessionId, session);
  // ACP-LLM-PR3-TUI-ROUTE — an `agy:`/`claude:` model is its own route: the footer names the route that answers
  //   (`acp:agy`), not the provider the launch flag named, so an operator can see the subscription CLI is in use.
  const acp = parseAcpModelRef(model);
  return `${acp ? `acp:${acp.backend}` : provider}/${model}`;
}

/** Display the resolved next-turn model when known; a route badge or previous answer is historical
 *  and may still contain a cleared override. For unresolved auto/unset routes retain the prior fallback. */
export function nextTuiFooterModel(sessionId: string | undefined, statusModel: string, routeBadge: string | undefined, answered?: string | null): string {
  // A previous answer/route describes history, not the next turn. In particular, both can
  // retain a tier override after it is cleared even without a session provider selection.
  if (statusModel && !statusModel.startsWith('auto/') && !statusModel.endsWith('/unset')) return statusModel;
  if (answered) return answered.includes('/') ? answered : `${statusModel.split('/')[0]}/${answered}`;
  return routeBadge || statusModel;
}
