import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createNexusState, type NexusEvent } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { listKnownGraphUnits } from '../../../graph-wizard/generate.js';
import { loadGraphTemplates } from '../../../self-implement/graph-yaml.js';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const graphsDir = join(import.meta.dir, '../../../../graphs');

async function compose(answer: unknown) {
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const bus = new NexusEventBus();
  const events: NexusEvent[] = [];
  bus.subscribe(event => { events.push(event); }, ['graph.compose']);
  state.bus = bus;
  const response = await routeRequest(new Request('http://localhost/v1/graphs/wizard', {
    method: 'POST', headers: { authorization: 'Bearer owner-secret', 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify({ mode: 'variant', prompt: 'Adjust the graph', goal: 'g_ambiguous', templateId: 'self-implement' }),
  }), {
    state, registry: new TabRegistry(state), eventBus: bus,
    metaApi: { bearerToken: 'owner-secret', noAuth: false },
    graphWizard: { callLLM: async () => JSON.stringify(answer), graphsDir, existingIds: () => new Set() },
  }, { requestIP: () => ({ address: '203.0.113.1' }) } as never, null, createDevProxyRuntimeRef());
  assert.equal(response?.status, 200);
  return { body: await response.json() as any, events };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-7CBA5E87D426C067E0F3-REST-REMAINING',
  title: 'Graph compose events and duplicate condition answers',
  async run(ctx) {
    const accepted = await compose({ maxVisits: { rework: 5 } });
    assert.equal(accepted.body.mode, 'variant');
    assert.equal(accepted.body.status, 'composed');
    assert.equal(accepted.body.reason, 'composed');
    assert.equal(accepted.body.plan.maxVisits.rework, 5);
    assert.equal(accepted.events.length, 1);
    assert.equal(accepted.events[0]!.kind, 'graph.compose');
    assert.equal(accepted.events[0]!.detail?.mode, 'variant');
    assert.equal(accepted.events[0]!.detail?.status, 'composed');
    assert.equal(accepted.events[0]!.detail?.reason, 'composed');
    assert.equal(accepted.events[0]!.detail?.goal, 'g_ambiguous');
    assert.equal(accepted.events[0]!.detail?.templateId, 'self-implement');
    assert.match(String(accepted.events[0]!.detail?.overlayId), /^variant-/);
    assert.equal(typeof accepted.events[0]!.detail?.patches, 'number');
    assert.equal('growth' in accepted.events[0]!.detail!, false);

    const template = loadGraphTemplates(graphsDir).templates['self-implement']!;
    const returnTo = template.nodes[0]!.nodeId;
    const unit = listKnownGraphUnits(graphsDir)[0]!;
    const missingNode = ['not', 'a', 'node'].join('-');
    const syntheticNode = ['forged', 'unit'].join('-');
    assert.equal(template.nodes.some(node => node.nodeId === missingNode), false);
    const rejected = await compose({ growth: { from: missingNode, outcome: 'ok', returnTo,
      node: { nodeId: syntheticNode, kind: 'subgraph', recipe: 'none', maxVisits: 1, call: unit.call,
        contract: { inputs: [...unit.inputs], outputs: [...unit.outputs], tools: 'read-only' } } } });
    assert.equal(rejected.body.mode, 'variant');
    assert.equal(rejected.body.status, 'fallback-standard');
    assert.equal(rejected.body.template.graphId, 'self-implement');
    assert.match(rejected.body.reason, /^variant-rejected: .*invalid-growth/);
    const growth = { ...JSON.parse('{"from":"not-a-node","outcome":"ok","nodeId":"forged-unit"}'), returnTo };
    assert.deepEqual(rejected.body.growth, growth);
    assert.equal(rejected.events.length, 1);
    assert.equal(rejected.events[0]!.kind, 'graph.compose');
    const detail = rejected.events[0]!.detail!;
    assert.equal(detail.mode, 'variant');
    assert.equal(detail.status, 'fallback-standard');
    assert.match(String(detail.reason), /^variant-rejected: .*invalid-growth/);
    assert.equal(detail.reason, rejected.body.reason);
    assert.equal(detail.goal, 'g_ambiguous');
    assert.equal(detail.templateId, 'self-implement');
    assert.deepEqual(detail.growth, growth);

    const goal = { contract: { core: [{ id: 'C1', claim: 'graph compose events' }] } } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed'), null);
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed\nDONE_CONDITION C1 proven observed'),
      'REST: REMAINING — C1: graph compose events (not-measured: duplicate answers)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C2 proven observed'),
      'REST: REMAINING — C1: graph compose events (not-measured: no valid answer)');
    ctx.recorder.event('graph-compose-and-condition-rest', { composed: true, fallback: true, duplicate: 'not-measured' });
    return { ok: true };
  },
}];
