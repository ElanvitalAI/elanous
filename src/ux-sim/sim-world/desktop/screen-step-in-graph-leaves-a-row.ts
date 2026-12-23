// A graph run's browser and screen steps share one ordered list.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { createComputerUseCapabilityRegistry, createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { linkGraphRun, surfaceRows } from '../../../rtcu/run-surfaces.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCREEN-STEP-IN-GRAPH-LEAVES-A-ROW',
  title: 'Graph screen steps appear in the job list',
  async run(ctx) {
    const root = join(ctx.universeRoot, `screen-rows-${ctx.engine}-${ctx.seed}`);
    const graphs = join(root, 'graphs');
    mkdirSync(graphs, { recursive: true });
    writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
    const file = join(graphs, 'screen-rows.yaml');
    writeFileSync(file, `apiVersion: elanous.dev/graph/v2
graph:
  id: screen-rows
  version: 1.0.0
  layer: flow
  purpose: List both steps
entry: browser
terminal: [done, failed]
nodes:
  - id: browser
    type: capability
    requires: sample.browser@1
    with: {}
  - id: screen
    type: computer-use
    requires: computer-use.run@1
    with: { goal: Preview, target_app: FixtureApp }
edges:
  - from: browser
    on: outcome
    map: { done: screen, failed: failed }
  - from: screen
    on: outcome
    map: { done: done, failed: failed, rejected: failed, needs-human: failed }
`);
    const brain = fakeBrain();
    let registry = createComputerUseCapabilityRegistry(brain.host);
    registry = registerGraphCapabilityContract(registry, { id: 'sample.browser@1', input: { type: 'object' }, output: { type: 'object' } });
    registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'sample-browser', provides: ['sample.browser@1'], tier: 'byok', invoke: async c => {
      new StepLedger(root, parseWorldPolicy()).completeRun(c.runId, c.nodeId, 'about:blank');
      return { ok: true, outcome: 'done', result: {} };
    } });
    const run = await runGraph(file, { quiet: true, deps: { root, capabilityProviders: registry } });
    const own = surfaceRows(root, run.runId);
    if (run.status !== 'done' || brain.executed.length !== 1 || JSON.stringify(own.map(r => [r.surface, r.what])) !== JSON.stringify([['browser', 'run-complete: ok'], ['screen', 'done']]))
      return simWorldFailure(JSON.stringify({ status: run.status, own, executed: brain.executed }), 'Graph steps are missing or out of order');
    if (!linkGraphRun(root, 'request-1', run.runId)) return simWorldFailure('link failed', 'The request could not be linked');
    const linked = surfaceRows(root, 'request-1');
    if (JSON.stringify(linked.map(r => [r.surface, r.what])) !== JSON.stringify([['browser', 'run-complete: ok'], ['screen', 'done']]))
      return simWorldFailure(JSON.stringify(linked), 'The request does not list both graph steps');
    // Make only the surface row unwritable: the cost ledger remains available.
    const broken = join(root, 'broken');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'rtcu'), 'not a directory');
    const failedBrain = fakeBrain();
    let logged = 0;
    const original = debug.log;
    debug.log = function(category, event, ...args) {
      if (category === 'rtcu.run-surfaces' && event === 'not-written') logged++;
      return original.call(this, category, event, ...args);
    };
    try {
      const result = await createComputerUseProvider(failedBrain.host)({ graphId: run.graphId, runId: run.runId, nodeId: own.find(row => row.surface === 'screen')!.part!, stateRoot: broken, outputs: {}, input: { goal: 'Preview', target_app: 'FixtureApp' } });
      if (result.outcome !== 'done' || failedBrain.executed.length !== 1 || logged !== 1)
        return simWorldFailure(JSON.stringify({ outcome: result.outcome, executed: failedBrain.executed, logged }), 'A missing row changed the step or was not logged once');
    } finally { debug.log = original; }
    ctx.recorder.event('graph.screen-rows', { graph: own.map(r => r.surface), request: linked.map(r => r.surface), logged });
    return { ok: true };
  },
}];
