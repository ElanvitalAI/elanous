import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBodyHandler, type BodyDoor } from '../../../graph-runner/body-handler.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadHeteroBodyContract, type HeteroDoor } from '../../../kit/hetero-body/contract.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const bodies = ['codex', 'claude', 'agy', 'claude-acp', 'child-harness', 'elanous'] as const;
const testPath = 'fixture.test.ts';

export async function bodyVerifyParity(root: string, recorder?: SimWorldRecorder): Promise<SimWorldScenarioOutcome> {
  const contract = loadHeteroBodyContract();
  const graph = join(root, 'verify.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(graph, `graph_id: verify-parity
version: 1
entry_node: verify
terminal_nodes: [done, failed]
nodes:
  - node_id: verify
    kind: gate
    recipe: 'handler:body'
    max_visits: 1
    input: { focused_test: true, allow_fallback: false }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: verify, on: outcome, map: { PASS: done, FAIL: failed, failed: failed } }
`);
  for (const body of bodies) {
    for (const verdict of ['PASS', 'FAIL'] as const) {
      const calls: { body: string; door: HeteroDoor; focusedTest?: string; goal: string }[] = [];
      const door = (name: HeteroDoor): BodyDoor => async (request) => {
        calls.push({ body: request.body, door: name, focusedTest: request.focusedTest, goal: request.goal });
        return { ended: 'ok', text: verdict };
      };
      const handler = createBodyHandler({ installed: () => true, doors: {
        mission: door('mission'), acp: door('acp'), native: door('native'),
        'fleet-child-harness': door('fleet-child-harness'),
      } });
      const workdir = join(root, `${body}-${verdict}`);
      mkdirSync(workdir);
      const result = await runGraph(graph, {
        runId: `synthetic-${body}-${verdict}`, quiet: true,
        input: { body, ask: 'Verify the implementation', context: { workdir, focused_test: testPath } },
        deps: { root, inProcessHandlers: { ...defaultProductionInProcessHandlers(), body: handler } },
      });
      const expected = verdict === 'PASS' ? 'done' : 'failed';
      const call = calls[0];
      recorder?.event('body.verify.synthetic', { body, verdict, status: result.status, calls });
      if (result.status !== expected || result.path.join('/') !== `verify/${expected}` || calls.length !== 1
        || call?.body !== body || call.door !== contract.doors[body] || call.focusedTest !== testPath
        || !call.goal.includes(`bun test ./${testPath}`)) {
        return { ok: false, diff: JSON.stringify({ body, verdict, status: result.status, path: result.path, calls }) };
      }
    }
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-VERIFY-PARITY',
  title: 'The same verify node routes PASS and FAIL through six synthetic body doors',
  engines: ['graph'],
  run: (ctx) => bodyVerifyParity(ctx.universeRoot, ctx.recorder),
}];
