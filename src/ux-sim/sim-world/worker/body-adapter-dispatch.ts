import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bodyHandler, createBodyHandler, type BodyDoor } from '../../../graph-runner/body-handler.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadHeteroBodyContract, type HeteroDoor } from '../../../kit/hetero-body/contract.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const id = 'HETERO-M2-BODY-ADAPTER-2';
const goal = 'Write the synthetic dispatch proof';

export async function bodyAdapterDispatch(
  root: string,
  recorder?: SimWorldRecorder,
): Promise<SimWorldScenarioOutcome> {
  const production = defaultProductionInProcessHandlers();
  if (production.body !== bodyHandler) {
    return { ok: false, diff: 'The production registry does not bind body to the body handler' };
  }

  const graph = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(graph, `graph_id: body-adapter-dispatch
version: 1
entry_node: work
terminal_nodes: [done, failed]
nodes:
  - { node_id: work, kind: agent, recipe: 'handler:body', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: work, on: outcome, map: { done: done, failed: failed } }
`);

  const calls: { body: string; door: HeteroDoor; goal: string }[] = [];
  const syntheticDoor = (door: HeteroDoor): BodyDoor => async (request) => {
    const call = { body: request.body, door, goal: request.goal };
    calls.push(call);
    recorder?.event('body-door-called', call);
    writeFileSync(join(request.workdir, 'proof.md'), '# Synthetic dispatch proof\n');
    return { ended: 'ok', text: 'Wrote proof.md' };
  };
  const doors = {
    mission: syntheticDoor('mission'),
    acp: syntheticDoor('acp'),
    'fleet-child-harness': syntheticDoor('fleet-child-harness'),
    native: syntheticDoor('native'),
    subagent: syntheticDoor('subagent'),
  } satisfies Record<HeteroDoor, BodyDoor>;
  const handler = createBodyHandler({ doors, installed: () => true, fallbackWeights: () => null });
  const expected = loadHeteroBodyContract().doors;
  for (const door of Object.keys(doors)) {
    if (!Object.values(expected).includes(door as HeteroDoor)) {
      return { ok: false, diff: `No supported body exercises the ${door} door` };
    }
  }

  const failures: string[] = [];
  for (const [body, door] of Object.entries(expected)) {
    const workdir = join(root, body);
    mkdirSync(workdir);
    calls.length = 0;
    const run = await runGraph(graph, {
      runId: `dispatch-${body}`,
      quiet: true,
      input: { body, goal, context: { workdir } },
      deps: {
        root,
        nodeLifecycle: recorder?.nodeLifecycle,
        inProcessHandlers: { ...production, body: handler },
        runBash: async () => { throw new Error('Unexpected graph shell invocation'); },
      },
    });
    const [call] = calls;
    recorder?.event('body-graph-result', { body, expectedDoor: door, status: run.status, path: run.path });
    if (run.status !== 'done' || run.path.join('/') !== 'work/done'
      || calls.length !== 1 || call?.body !== body || call.door !== door || call.goal !== goal) {
      failures.push(JSON.stringify({ body, expectedDoor: door, status: run.status, path: run.path, calls }));
    }
  }
  return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A body graph node dispatches every supported body through its configured door',
  engines: ['graph'],
  run: (ctx) => bodyAdapterDispatch(ctx.universeRoot, ctx.recorder),
}];
