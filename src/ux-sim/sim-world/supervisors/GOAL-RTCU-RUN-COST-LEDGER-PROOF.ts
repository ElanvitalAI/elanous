import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { readRunCosts } from '../../../rtcu/run-cost-ledger.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

// No child lifecycle changes: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-RUN-COST-LEDGER-PROOF',
  title: 'Every screen run records time and reported tokens, including failure and unknown usage',
  async run(ctx) {
    const baseline = readRunCosts(ctx.universeRoot).length;
    for (const variant of ['reported', 'unknown', 'invalid', 'failed', 'rejected'] as const) {
      const { host } = fakeBrain();
      let clock = 0;
      host.supervisor = { stateRoot: ctx.universeRoot, now: () => clock };
      const transport = host.transport!();
      const call = transport.callTool.bind(transport);
      let polls = 0;
      transport.callTool = async (name, args) => {
        if (name === 'freefall_task_status') {
          clock += 20; // Synthetic clock: two polls, then cleanup = 45 ms.
          if (variant === 'failed') throw Error('synthetic transport failure');
          return { structuredContent: { task_id: 7, state: ++polls === 2 ? 'done' : 'active',
            ...(variant === 'reported' ? { tokenUsage: { inputTokens: 13, outputTokens: 5 } } : {}),
            ...(variant === 'invalid' ? { tokenUsage: { inputTokens: -1, outputTokens: 5 } } : {}),
          } };
        }
        return call(name, args);
      };
      transport.dispose = async () => { clock += 5; };
      host.transport = () => transport;
      const provider = createComputerUseProvider(host);
      const reply = await provider({ graphId: ctx.scenarioId, runId: variant, nodeId: ctx.world, outputs: {},
        input: variant === 'rejected' ? {} : { goal: 'Preview', target_app: 'FixtureApp' },
      });
      const rows = readRunCosts(ctx.universeRoot).slice(baseline);
      const row = rows.at(-1);
      const elapsed = variant === 'rejected' ? 0 : variant === 'failed' ? 25 : 45;
      const outcome = variant === 'rejected' ? 'rejected' : variant === 'failed' ? 'failed' : 'done';
      const expectedTokens = variant === 'reported' ? { inputTokens: 13, outputTokens: 5 } : null;
      if (!row || row.runId !== variant || row.graphId !== ctx.scenarioId || row.nodeId !== ctx.world
          || row.elapsedMs !== elapsed || row.outcome !== outcome || reply.outcome !== outcome
          || JSON.stringify(row.tokens) !== JSON.stringify(expectedTokens)
          || row.usageStatus !== (expectedTokens ? 'reported' : 'unknown'))
        return { ok: false, reason: 'cost-row-mismatch', diff: JSON.stringify({ variant, row, elapsed, outcome }) };
      ctx.recorder.event('rtcu.run-cost', { variant, row });
    }
    const rows = readRunCosts(ctx.universeRoot).slice(baseline);
    if (rows.length !== 5 || new Set(rows.map(r => r.attemptId)).size !== 5)
      return { ok: false, reason: 'expected-one-row-per-invocation', diff: JSON.stringify(rows) };
    return { ok: true };
  },
}];
