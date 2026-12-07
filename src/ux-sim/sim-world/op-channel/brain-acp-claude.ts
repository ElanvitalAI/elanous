import { fileURLToPath } from 'node:url';
import { debug } from '../../../debug/log.js';
import { catalogRoute, catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { getProviderForConfig } from '../../../llm.js';
import type { UserConfig } from '../../../user-config/types.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import { _setAcpLlmInnerProviderForTest } from '../../../llm/acp-llm/route.js';
import { extractSessionProviderTurnConfig } from '../../../repl/session-provider-turn.js';
import { clearSessionProvider, getSessionProvider, parseSessionProvider, setSessionProvider } from '../../../tui-client/session-provider.js';
import { parseNextTuiModelCommand } from '../../../tui/slash/model.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'OP-BRAIN-ACP-CLAUDE';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'OP preflights a Claude ACP subscription, completes a turn, and rolls back in the same session',
  async run(ctx) {
    const seat = 'OP';
    const sessionId = `${CELL}-${ctx.engine}-${ctx.seed}`;
    const baseline = catalogRoute('terra');
    const candidate = catalogRoute('claude-acp');
    const claude = `${candidate.provider}:${catalogRouteModelId('claude-acp')}`;
    const terra = catalogRouteModelId('terra');
    const cfg = { llm: { provider: baseline.provider, model: terra } } as UserConfig;
    const turnConfig = () => extractSessionProviderTurnConfig(cfg, getSessionProvider(sessionId), true);
    const switchModel = (ref: string): boolean => {
      const result = parseNextTuiModelCommand(`/model ${ref}`);
      if (result.kind !== 'provider') return false;
      const [, provider, model] = result.providerCommand.split(' ');
      if (!provider || !model) return false;
      setSessionProvider(sessionId, parseSessionProvider(provider, model));
      return true;
    };
    const pool = new AcpLlmPool({
      ...ACP_LLM_BACKENDS.claude,
      spec: async () => ({
        id: 'fake-acp-llm', label: 'Fake ACP server', command: process.execPath,
        args: [fileURLToPath(new URL('../../../../test/fixtures/fake-acp-llm-server.ts', import.meta.url))],
        npmPackage: '', npmVersion: '', transport: 'acp',
      }),
    }, { env: { FAKE_ACP_LLM_FLAVOR: 'claude' } });
    const priorSeat = process.env.ELANOUS_TRACK;
    try {
      const preflight = {
        // Synthetic observations from the account and tool approval boundaries.
        login: 'signed-in', fiveHour: 'available', weekly: 'available',
        approvals: 'vendor commands denied; Elanous tool approvals retained',
        context: { used: 1_024, limit: 16_384 },
        poolWarm: await pool.warm(),
      };
      ctx.recorder.event('op-brain:preflight', { seat, sessionId, synthetic: true, ...preflight });
      if (!preflight.poolWarm) return { ok: false, diff: 'The fixture pool did not warm before the switch' };

      process.env.ELANOUS_TRACK = seat;
      _setAcpLlmInnerProviderForTest('claude', makeAcpLlmProvider('claude', { pool, installed: () => true }));
      if (!switchModel(claude)) return { ok: false, diff: 'The session rejected the Claude model switch' };
      const provider = getProviderForConfig(turnConfig());
      if (provider.name !== 'acp:claude') return { ok: false, diff: `Expected acp:claude, got ${provider.name}` };
      let answer = '';
      let finished = false;
      for await (const event of provider.streamChat!([
        { role: 'user', content: 'Keep the board cell in context.' },
        { role: 'assistant', content: 'The board cell is ready for a trial.' },
        { role: 'user', content: 'MARK:echo Confirm the trial.' },
      ], { sessionId })) {
        if (event.type === 'text') answer += event.delta;
        if (event.type === 'finish' && event.reason === 'stop') finished = true;
      }
      const completion = debug.events(2_000).find((event) => {
        const data = event.data as { sessionId?: string; seat?: string; provider?: string } | undefined;
        return event.category === 'llm.response.complete' && data?.sessionId === sessionId &&
          data.seat === seat && data.provider === 'claude-acp';
      });
      const hasPriorContext = answer.includes('The board cell is ready for a trial.');
      if (!finished || !hasPriorContext || !completion) {
        return { ok: false, diff: `Finished: ${finished}; prior context replayed: ${hasPriorContext}; OP response logged: ${Boolean(completion)}` };
      }
      ctx.recorder.event('op-brain:response', { seat, sessionId, provider: 'claude-acp' });
      if (!switchModel('terra') || turnConfig().llm.model !== terra || turnConfig().llm.provider !== baseline.provider) {
        return { ok: false, diff: 'The session failed to roll back to Terra' };
      }
      ctx.recorder.event('op-brain:rollback', { seat, sessionId, model: terra });
      return { ok: true };
    } finally {
      clearSessionProvider(sessionId);
      _setAcpLlmInnerProviderForTest('claude', null);
      if (priorSeat === undefined) delete process.env.ELANOUS_TRACK;
      else process.env.ELANOUS_TRACK = priorSeat;
      await pool.dispose();
    }
  },
}];
