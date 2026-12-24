// A graph run's browser and screen steps share one ordered list.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Command } from 'commander';
import { registerRecipeCommands } from '../../../cli/recipe-cli.js';
import { debug } from '../../../debug/log.js';
import { createBrowserVerbRegistry } from '../../../graph-runner/capability-providers/browser-verb.js';
import { BROWSER_CONTRACT_RUNTIMES } from '../../../tool-runtime/browser-contract-runtimes.js';
import { createComputerUseCapabilityRegistry } from '../../../graph-runner/capability-providers/computer-use.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { surfaceRows } from '../../../rtcu/run-surfaces.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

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
    requires: web.browser@1
    with: { action: state, args: {} }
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
    const browserTool = BROWSER_CONTRACT_RUNTIMES.find(tool => tool.id === 'browser_act')!;
    const browserRegistry = createBrowserVerbRegistry({ browserAct: { ...browserTool, run: async () => ({ ok: true }) } });
    const registry = createComputerUseCapabilityRegistry(brain.host, browserRegistry);
    const store = new ExecRequestStore(root);
    let actualRun: Awaited<ReturnType<typeof runGraph>> | undefined;
    const requestRunner = new ExecRequestRunner({ root, store,
      graphs: async () => [{ id: basename(file, '.yaml'), title: 'Screen rows', description: 'Fixture graph', path: file }],
      plan: async () => [{ seat: 'OP', title: 'Run screen rows', graphId: basename(file, '.yaml'), inputs: {} }],
      run: async (path, options) => {
        actualRun = await runGraph(path, { ...options, quiet: true, deps: { ...options?.deps, root, capabilityProviders: registry } });
        return actualRun;
      },
    });
    const request = requestRunner.submit('Run the fixture graph');
    for (let i = 0; i < 1000; i++) {
      const status = store.get(request.id)?.status;
      if (status === 'done' || status === 'failed') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const run = actualRun;
    if (!run) throw new Error(`C1.1 Graph run missing: expected completed graph, observed ${JSON.stringify(store.get(request.id))}`);
    const executed = brain.executed.length;
    const own = surfaceRows(root, run.runId);
    const requestState = store.get(request.id);
    const linkedOk = requestState?.seats[0]?.runId === run.runId;
    const linked = surfaceRows(root, request.id);
    const unlinkedRun = await runGraph(file, { quiet: true, deps: { root, capabilityProviders: registry } });
    const unlinked = surfaceRows(root, unlinkedRun.runId);
    const trace = async (number: string) => {
      let answer = '';
      const program = new Command();
      registerRecipeCommands(program, { root: join(root, 'rtcu'), write: text => { answer = text; } });
      await program.parseAsync(['node', 'elanous', 'recipe', 'trace', number]);
      return answer.split('\n').flatMap(line => {
        const match = /^- .*? (browser|screen) · ([^·]+?)(?: · .*|)$/.exec(line);
        return match ? [[match[1], match[2]]] : [];
      });
    };
    const graphAnswer = await trace(run.runId);
    const requestAnswer = await trace(request.id);
    const unlinkedAnswer = await trace(unlinkedRun.runId);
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
    let failedStatus = 'not run';
    try {
      const failedRegistry = createComputerUseCapabilityRegistry(failedBrain.host, browserRegistry);
      const result = await runGraph(file, { quiet: true, deps: { root: broken, capabilityProviders: failedRegistry } });
      failedStatus = result.status;
    } catch (error) {
      failedStatus = error instanceof Error ? error.message : String(error);
    } finally { debug.log = original; }
    const expectedRows = [['browser', 'state: ok'], ['screen', 'done']];
    const projection = (rows: typeof own) => rows.map(row => [row.surface, row.what]);
    const parts = [
      { part: 'C1.1 Graph run steps', event: { status: run.status, executed, rows: projection(own), answer: graphAnswer }, expect: { status: 'done', executed: 1, rows: expectedRows, answer: expectedRows } },
      { part: 'C1.2 Originating request steps', event: { linked: linkedOk, rows: projection(linked), answer: requestAnswer }, expect: { linked: true, rows: expectedRows, answer: expectedRows } },
      { part: 'E1.1 Unwritable row does not stop the step', event: { status: failedStatus, executed: failedBrain.executed.length }, expect: { status: 'done', executed: 1 } },
      { part: 'E1.2 Unwritable row is logged once', event: logged, expect: 1 },
      { part: 'E2.1 Unlinked graph run steps', event: { rows: projection(unlinked), answer: unlinkedAnswer }, expect: { rows: expectedRows, answer: expectedRows } },
      { part: 'U1.1 Fake graph run steps', event: graphAnswer, expect: expectedRows },
      { part: 'U1.2 Fake originating request steps', event: requestAnswer, expect: expectedRows },
    ];
    const failures: string[] = [];
    for (const { part, event, expect } of parts) {
      if (JSON.stringify(event) !== JSON.stringify(expect))
        failures.push(`${part}: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(event)}`);
    }
    ctx.recorder.event('graph.screen-rows', { graph: own.map(r => r.surface), request: linked.map(r => r.surface), logged });
    if (failures.length) throw new Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
