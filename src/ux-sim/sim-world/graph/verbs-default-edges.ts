// HETERO-M1-VERBS-DEFAULT-7 — exercise the goal-loop and graph-runner edges with synthetic inputs.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { replayChildHarnessToolCap } from '../worker/child-harness-toolcap.js';
import type { SimWorldScenario } from '../types.js';

const partialFanOut = `
graph_id: verbs-default-partial-fan-out
version: 1
entry_node: launch
terminal_nodes: [done, failed]
nodes:
  - { node_id: launch, kind: agent, recipe: 'handler:launch', max_visits: 1 }
  - { node_id: completed, kind: agent, recipe: 'handler:completed', max_visits: 1 }
  - { node_id: interrupted, kind: agent, recipe: 'handler:interrupted', max_visits: 1 }
  - { node_id: join, kind: gate, recipe: none, max_visits: 1 }
  - node_id: autopsy
    kind: subgraph
    recipe: none
    max_visits: 1
    call: autopsy@1
    budget: { inner_steps: 2 }
    input:
      prior: $join.branches
    contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence] }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: launch, on: outcome, branches: { ok: [completed, interrupted] }, join: join }
  - { from: join, on: outcome, map: { ok: done, fail: autopsy } }
  - { from: autopsy, on: outcome, map: { recover: failed, re-author: failed, split: failed, land-repair: failed, needs-human: failed, no-action: failed } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VERBS-DEFAULT-TOOL-CAP',
    title: 'The implementation child continues the same goal after an interim tool cap',
    async run(ctx) {
      const result = await replayChildHarnessToolCap();
      ctx.recorder.event('verbs-default.tool-cap', { ...result });
      return result;
    },
  },
  {
    id: 'VERBS-DEFAULT-PARTIAL-FAN-OUT',
    title: 'A partially failed fan-out passes both branch results to autopsy@1',
    async run(ctx) {
      const path = join(ctx.universeRoot, 'partial-fan-out.yaml');
      writeFileSync(path, partialFanOut);
      writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
      let autopsyInput: unknown;
      const run = await runGraph(path, {
        quiet: true,
        routeGraphEvents: false,
        input: { ask: 'Review the branch results.', context: {}, prior: {} },
        deps: {
          root: ctx.universeRoot,
          nodeLifecycle: ctx.recorder.nodeLifecycle,
          inProcessHandlers: {
            launch: () => ({ ok: true, outcome: 'ok' }),
            completed: () => ({ ok: true, outcome: 'ok', result: { summary: 'Work completed' } }),
            interrupted: () => ({ ok: false, outcome: 'fail', error: 'Injected branch failure' }),
            'classify-failure': ({ input }) => {
              autopsyInput = input;
              return { ok: true, outcome: 'recover', result: {}, evidence: {} };
            },
          },
        },
      });
      const branches = Object.values(run.fanOuts ?? {})[0]?.branches;
      const prior = (autopsyInput as { prior?: Record<string, { status?: string }> } | undefined)?.prior;
      const call = run.unitCalls?.find(unit => unit.node === 'autopsy');
      const evidence = { branches, prior, call, path: run.path, status: run.status, reason: run.reason };
      ctx.recorder.event('verbs-default.partial-fan-out', evidence);
      return run.status === 'failed'
        && branches?.completed?.status === 'done' && branches.interrupted?.status === 'failed'
        && prior?.completed?.status === 'done' && prior.interrupted?.status === 'failed'
        && call?.unit === 'autopsy' && call.version === 1 && call.exit === 'recover'
        && run.path.slice(-3).join(',') === 'join,autopsy,failed'
        ? { ok: true }
        : { ok: false, reason: 'The partial fan-out did not reach autopsy with both results', diff: JSON.stringify(evidence) };
    },
  },
];
