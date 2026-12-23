// GOAL-ONE-50650-PROOF — GCP-PROJECT-BASELINE and DIVERGENT-WORKTREE are registered and pass in ops world
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_SCENARIOS = [
  'GCP-PROJECT-BASELINE',
  'GCP-PROJECT-BASELINE-DIVERGENT-WORKTREE',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-50650-PROOF',
    title: 'GCP-PROJECT-BASELINE and DIVERGENT-WORKTREE are registered and pass in ops world',
    async run(ctx) {
      const results: Array<{ id: string; verdict: string | null }> = [];
      for (const id of TARGET_SCENARIOS) {
        const res = await runSimWorlds({
          worldId: 'ops',
          only: id,
          seed: ctx.seed,
          engine: 'legacy',
          stateRoot: join(ctx.universeRoot, id.toLowerCase()),
          runId: `proof-${id.toLowerCase()}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        const row = res.scenarios.find(s => s.scenario === id);
        results.push({ id, verdict: row?.verdict ?? null });
        ctx.recorder.event('ops.scenario.run', { id, verdict: row?.verdict ?? 'missing', count: res.scenarios.length });
        if (!row || row.verdict !== 'pass') {
          return simWorldFailure(
            `scenario ${id} did not pass (verdict=${row?.verdict ?? 'missing'})`,
            `scenario ${id} missing or failed`,
          );
        }
      }
      ctx.recorder.event('simkit.metric', { name: 'verified_scenarios', value: results.length });
      return { ok: true };
    },
  },
];
