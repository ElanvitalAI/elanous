// OP-STATUS-MODEL: exercise turn-tier and display paths against the tier registry.
import { lookupLlmTierSpec } from '../../../model-tier/llm-tier-map.js';
import { clearSessionTierOverride, setSessionTierOverride } from '../../../model-tier/session-override.js';
import { explicitTurnTier } from '../../../model-tier/turn-tier.js';
import { extractSessionProviderTurnConfig } from '../../../repl/session-provider-turn.js';
import { clearSessionProvider, parseSessionProvider, setSessionProvider } from '../../../tui-client/session-provider.js';
import { getUserConfig } from '../../../user-config/reader.js';
import { nextTuiFooterModel, resolveNextTuiSelection } from '../../../tui/chat/status-model.js';
import { runNextTuiStatusBranchRoute } from '../../../tui/branches/status.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-STATUS-MODEL',
  title: 'selected provider tier and cleared override show the next model, not a stale badge',
  async run(ctx) {
    const id = `sim-status-model-${ctx.seed}`;
    const base = getUserConfig();
    const fallbackModel = lookupLlmTierSpec('glm', 'balanced').model;
    const selectedModel = lookupLlmTierSpec('openai-codex', 'balanced').model;
    const expectedModel = lookupLlmTierSpec('openai-codex', 'best').model;
    const config = { ...base, llm: { ...base.llm, provider: 'glm' as const, model: fallbackModel }, modelTier: undefined };
    const selected = parseSessionProvider('openai-codex', selectedModel);
    const readStatus = async () => {
      const lines: string[] = [];
      await runNextTuiStatusBranchRoute('/status', { sessionId: id, addLines: (...rows: string[]) => lines.push(...rows) } as never);
      return lines.filter(line => line.startsWith('Model:'));
    };
    try {
      setSessionProvider(id, selected);
      setSessionTierOverride(id, { llm: 'best', rationale: 'sim' });
      const turn = extractSessionProviderTurnConfig(config, selected, true);
      const tier = explicitTurnTier(turn, id)?.model;
      const selection = resolveNextTuiSelection(id, null, config);
      const status = await readStatus();
      const footer = nextTuiFooterModel(id, `${selection.provider}/${selection.model}`, `openai-codex/${selectedModel}`, selectedModel);
      const normal = { tier, selection, status, footer };
      const normalExpected = { tier: expectedModel, selection: { provider: 'openai-codex', model: expectedModel }, status: [`Model: openai-codex / ${expectedModel}`], footer: `openai-codex/${expectedModel}` };
      if (JSON.stringify(normal) !== JSON.stringify(normalExpected)) return { ok: false, reason: 'normal', diff: JSON.stringify({ normal, normalExpected }) };
      clearSessionTierOverride(id);
      clearSessionProvider(id);
      const cleared = resolveNextTuiSelection(id, null, config);
      const edge = nextTuiFooterModel(id, `${cleared.provider}/${cleared.model}`, `openai-codex/${expectedModel}`, expectedModel);
      if (edge !== `glm/${fallbackModel}`) return { ok: false, reason: 'stale-route-after-clear', diff: `got ${edge}; expected glm/${fallbackModel}` };
      ctx.recorder.event('op-status-model', { normal, cleared: edge });
      return { ok: true };
    } finally { clearSessionTierOverride(id); clearSessionProvider(id); }
  },
}];
