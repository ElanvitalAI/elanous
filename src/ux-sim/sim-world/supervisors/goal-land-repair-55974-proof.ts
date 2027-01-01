import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55974-PROOF',
  title: 'Unknown Weave fields are refused while execute fields survive',
  async run() {
    const source = `apiVersion: elanous.dev/graph/v2
graph: { id: repair-proof, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes: [{ id: start, type: execute, action: land, auto: true }]
edges: [{ from: start, on: outcome, map: { done: done, rework: done, needs-human: done, failed: done } }]
terminal: [done]
`;
    const options = { trustedRecipes: true, warnUnknownWords: true };
    const valid = lowerGraphV2(source, options);
    const input = valid.template?.nodes[0]?.input as Record<string, unknown> | undefined;
    if (valid.errors.length || input?.action !== 'land' || input?.auto !== true)
      return simWorldFailure('Known execute fields did not reach the engine input');

    const unknown = source.replace('auto: true', 'auto: true, mystery: preserved');
    const rejected = lowerGraphV2(unknown, options);
    if (!rejected.errors.some(issue => issue.path.endsWith('/mystery') && issue.message.includes('unknown word'))
      || rejected.warnings.some(issue => issue.path.endsWith('/mystery')))
      return simWorldFailure('Unknown field was not rejected in compatibility mode');

    const imported = lowerGraphV2(unknown, { ...options, sourceNamespace: 'n8n' });
    const unmapped = imported.template?.nodes[0]?.ext?.['n8n.unmapped'];
    if (imported.errors.length || JSON.stringify(unmapped) !== JSON.stringify({ action: 'land', auto: true, mystery: 'preserved' }))
      return simWorldFailure('Namespaced import did not preserve the unknown field');
    return { ok: true };
  },
}];
