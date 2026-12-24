import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBodyHandler, graphSubagentDoor, loadBodyHandlerPolicy } from '../../../graph-runner/body-handler.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48450', title: 'subagent dispatch obeys the body policy wall timeout',
  async run(ctx) {
    const errors: string[] = [];
    const execute = async (name: string, slow: boolean) => {
      const workdir = join(ctx.universeRoot, name); mkdirSync(workdir, { recursive: true });
      let calls = 0;
      const door = graphSubagentDoor(async () => {
        calls++;
        if (slow) await new Promise(resolve => setTimeout(resolve, 1100));
        else writeFileSync(join(workdir, 'result.md'), '# completed\n');
        return { output: 'completed' };
      }, { available: () => false } as never, {}, () => 0);
      const handler = createBodyHandler({ policy: () => ({ ...loadBodyHandlerPolicy(), timeoutMs: 500 }), doors: { subagent: door }, installed: () => true });
      const result = await handler({ graphId: ctx.scenarioId, runId: name, nodeId: name, input: { body: 'subagent', ask: 'write a brief', kind: 'doc', context: { workdir } }, nodeInput: { allow_fallback: false }, outputs: {} });
      const tried = (result.evidence as { tried?: { ended: string }[] })?.tried;
      return { outcome: result.outcome, ended: tried?.[0]?.ended, calls };
    };
    const slow = await execute('slow', true);
    const normal = await execute('normal', false);
    for (const part of ['C1', 'E1', 'U1']) {
      if (slow.outcome !== 'failed' || slow.ended !== 'timeout' || slow.calls !== 1 || normal.outcome !== 'done' || normal.calls !== 1)
        errors.push(`${part}: expected slow dispatch timeout and normal dispatch done (one call each), observed slow=${JSON.stringify(slow)} normal=${JSON.stringify(normal)}`);
    }
    return errors.length ? simWorldFailure(errors.join('\u2028'), 'subagent policy timeout') : { ok: true };
  },
}];
