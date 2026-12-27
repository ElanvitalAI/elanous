// ELAN-ASK-RUN-BA9C072C-EBFF-44AB-A8DC-B79C6507AA36-3 — Rail host simulation tests read both graph forms
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { graphDocument, oldFormText, readGraphFile } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RAIL_GRAPH = fileURLToPath(new URL('../../../../graphs/ops/rail.yaml', import.meta.url));
const EXPECTED_INSTALL = 'eln rail run --world-hosts';

type RailGraph = { nodes?: Array<{ node_id?: string; input?: { run?: string } }> };

function installRun(graph: unknown): string {
  return (graph as RailGraph).nodes?.find(node => node.input?.run?.includes(EXPECTED_INSTALL))?.input?.run ?? '';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-HOSTS-BOTH-FORMS-PROOF',
  title: 'Rail host simulation tests read both graph forms',
  async run(ctx) {
    const weaveText = readFileSync(RAIL_GRAPH, 'utf8');
    const oldText = oldFormText(weaveText, RAIL_GRAPH);
    const weaveRun = installRun(readGraphFile(RAIL_GRAPH));
    const oldRun = installRun(graphDocument(oldText, RAIL_GRAPH));
    const weaveHasWorldHosts = weaveRun.includes(EXPECTED_INSTALL);
    const oldHasWorldHosts = oldRun.includes(EXPECTED_INSTALL);
    ctx.recorder.event('rail-hosts.graph-forms-read', {
      graph: 'graphs/ops/rail.yaml',
      forms: ['weave', 'old'],
      weaveHasWorldHosts,
      oldHasWorldHosts,
    });
    return weaveHasWorldHosts && oldHasWorldHosts
      ? { ok: true }
      : simWorldFailure(JSON.stringify({ weaveHasWorldHosts, oldHasWorldHosts, expected: EXPECTED_INSTALL }));
  },
}];
