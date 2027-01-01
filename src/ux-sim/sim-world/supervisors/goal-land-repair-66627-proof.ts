import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as original } from './goal-land-repair-55974-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66627-PROOF',
  title: 'Strict execution and saved graph compatibility coexist',
  async run(ctx) {
    const prior = await original[0]!.run(ctx);
    if (!prior.ok) return prior;
    const source = `apiVersion: elanous.dev/graph/v2
graph: { id: saved, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes: [{ id: start, type: gate, mystery: ignored }]
edges: [{ from: start, to: done }]
terminal: [done]
`;
    const saved = lowerGraphV2(source, { warnUnknownWords: true });
    if (saved.errors.length || !saved.template || !saved.warnings.some(issue => issue.path.endsWith('/mystery') && issue.message.includes('word ignored')))
      return simWorldFailure('Saved graph compatibility was not preserved');
    const unsafe = lowerGraphV2(source.replace('mystery: ignored', 'with: { cmd: [shell, argument] }'), { warnUnknownWords: true });
    if (unsafe.template || !unsafe.errors.some(issue => issue.message.includes('only allowed')))
      return simWorldFailure('Untrusted command array was not refused');
    return { ok: true };
  },
}];
