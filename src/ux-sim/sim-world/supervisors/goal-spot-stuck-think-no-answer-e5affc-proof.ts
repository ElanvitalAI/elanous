// Partial proof: an unsuccessful remote think command must not pass on stale stdout.
import { liveRealWork } from '../../../res-graphs/machine-prepare.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-STUCK-THINK-NO-ANSWER-E5AFFC-PROOF',
  title: 'A failed think command does not pass',
  async run(ctx) {
    const work = liveRealWork({ hqRepo: () => ctx.universeRoot ?? '', repoDir: '$HOME/source/repo', brain: () => 'test', timeoutMs: 1000,
      ssh: async () => ({ status: 1, stdout: '{"ok":true}', stderr: 'command failed', startMs: 0, endMs: 0 }) });
    const answer = await work.think('spot');
    return answer === 'no brain answered: command failed' ? { ok: true } : { ok: false, diff: `failed command passed: ${JSON.stringify(answer)}` };
  },
}];
