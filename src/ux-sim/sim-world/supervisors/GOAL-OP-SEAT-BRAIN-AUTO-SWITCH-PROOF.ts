import { readSeatModelView } from '../../../seat/seat-model-desired.js';
import { llmUsageCachePath, writeLlmUsageSnapshot } from '../../../statusline/sources/llm-usage.js';
import { convergeSeatModelForSession, takeSeatModelNotice } from '../../../tui-client/seat-model-converge.js';
import { clearSessionProvider, configForSessionProviderTurn, getSessionProvider, sessionProviderChildEnv } from '../../../tui-client/session-provider.js';
import type { UserConfig } from '../../../user-config/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { catalogModelId, catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';

// Synthetic vendor windows and host availability. Use the real OP turn boundary, catalog, signed writer,
// observed report and session selection. Expected wire ids are independent of the picker and its aliases.
const NEON = `agy:${catalogRouteModelId('gemini-neon-acp-medium')}`;
const SOL = catalogModelId('tier.best');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OP-SEAT-BRAIN-AUTO-SWITCH-PROOF',
  title: 'OP switches at the pace floor and returns to Opus when the subscription recovers',
  async run(ctx) {
    const root = ctx.universeRoot;
    const session = 'op-brain-' + root;
    const deps = { seat: 'OP', stateRoot: root, instanceRoot: root, preflight: async () => null, current: () => ({}) };
    try {
      for (const [claude, gemini, expected, family, revision] of [
        [94, 20, 'claude:opus', 'acp:claude', 1],
        [95, 20, NEON, 'acp:agy', 2],
        [96, 20, NEON, 'acp:agy', 2],
        [96, 95, SOL, 'openai-codex', 3],
        [10, 95, 'claude:opus', 'acp:claude', 4],
      ] as const) {
        writeLlmUsageSnapshot(llmUsageCachePath(root), { ts: Date.now(), accounts: [
          { provider: 'claude', account: 'default', status: 'ok', usedPercent: 10,
            quotaObservations: [{ account: 'default', pool: null, window: 'weekly', status: 'ok', remainingPercent: 100 - claude }] },
          { provider: 'agy', account: 'Gemini Models', status: 'ok', usedPercent: gemini },
          { provider: 'agy', account: 'Claude Models', status: 'ok', usedPercent: 100 },
          { provider: 'codex', account: 'default', status: 'ok', usedPercent: 30 },
        ] });
        const result = await convergeSeatModelForSession(session, deps);
        const view = readSeatModelView(root, 'OP');
        const selected = getSessionProvider(session);
        const child = sessionProviderChildEnv(selected);
        const provider = family.startsWith('acp:') ? 'auto' : 'openai-codex';
        const cfg = await configForSessionProviderTurn({ llm: { provider: selected?.provider ?? provider, reasoningLevel: 'low' } } as UserConfig, selected);
        const facts = { claude, gemini, result: result.kind, revision: view.desired?.revision, desired: view.desired?.model,
          observed: view.observed?.model, selected, effort: cfg.llm.reasoningLevel, child: child.env };
        ctx.recorder.event('op.brain.boundary', facts);
        if (result.kind !== (revision === 2 && claude === 96 ? 'unchanged' : 'applied')
          || view.state !== 'converged' || view.desired?.revision !== revision || view.desired.writtenBy !== 'OP'
          || view.desired.model !== expected || view.observed?.model !== expected || view.desired.provider !== family
          || view.observed.provider !== family || selected?.model !== expected || selected.provider !== provider
          || cfg.llm.reasoningLevel !== 'medium' || child.env.ELANOUS_ESCALATE_EFFORT !== 'medium'
          || child.env.ELANOUS_LLM_MODEL !== expected) return simWorldFailure(`expected ${expected} rev ${revision} medium, saw ${JSON.stringify(facts)}`);
      }
      return { ok: true };
    } finally {
      clearSessionProvider(session);
      takeSeatModelNotice(session);
    }
  },
}];
