import { readSeatModelView } from '../../../seat/seat-model-desired.js';
import { llmUsageCachePath, writeLlmUsageSnapshot } from '../../../statusline/sources/llm-usage.js';
import { convergeSeatModelForSession, takeSeatModelNotice } from '../../../tui-client/seat-model-converge.js';
import { clearSessionProvider, getSessionProvider } from '../../../tui-client/session-provider.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const neon = `agy:${catalogRouteModelId('gemini-neon-acp-medium')}`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48567',
  title: 'Keep the automatic fallback until Claude is observed recovered',
  async run(ctx) {
    const root = ctx.universeRoot;
    const session = 'corefix-48567-' + root;
    const deps = { seat: 'OP', stateRoot: root, instanceRoot: root, preflight: async () => null, current: () => ({}) };
    const failures: string[] = [];
    try {
      for (const [label, claude, expected, kind, revision] of [
        ['exhausted', 95, neon, 'applied', 1],
        ['unmeasured', null, neon, 'unchanged', 1],
        ['recovered', 10, 'claude:opus', 'applied', 2],
      ] as const) {
        writeLlmUsageSnapshot(llmUsageCachePath(root), { ts: Date.now(), accounts: [
          ...(claude === null ? [] : [{ provider: 'claude' as const, account: 'default', status: 'ok' as const, usedPercent: claude }]),
          { provider: 'agy', account: 'Gemini Models', status: 'ok', usedPercent: 20 },
        ] });
        const result = await convergeSeatModelForSession(session, deps);
        const view = readSeatModelView(root, 'OP');
        const selected = getSessionProvider(session);
        const actual = `${result.kind}/${view.desired?.revision}/${view.desired?.model}/${view.observed?.model}/${selected?.model}/${selected?.reasoningLevel}`;
        const wanted = `${kind}/${revision}/${expected}/${expected}/${expected}/medium`;
        ctx.recorder.event('op.brain.corefix.boundary', { label, claude, actual, wanted });
        if (actual !== wanted) for (const part of ['C1', 'E1', 'U1']) failures.push(`${part} ${label}: expected ${wanted}, observed ${actual}`);
      }
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally {
      clearSessionProvider(session);
      takeSeatModelNotice(session);
    }
  },
}];
