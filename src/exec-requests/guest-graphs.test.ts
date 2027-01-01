import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_GRAPHS } from '../device-door/can-do.js';
import { onlyAsksAndKeeps } from './guest-graphs.js';
import { installedGraphs } from './planner.js';

test('every graph that is offered by `eln guests on` is there and only asks and keeps', async () => {
  const graphs = await installedGraphs(undefined, join(tmpdir(), 'no-graphs-of-mine'));
  for (const id of HOME_GRAPHS) expect([id, onlyAsksAndKeeps(graphs.find((g) => g.id === id)?.path ?? '')]).toEqual([id, true]);
});

test('a word, a step or a recipe that is not known here makes it no graph for guests', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guest-graphs-')), file = join(dir, 'one.yaml');
  try {
    writeFileSync(join(dir, 'recipes.yaml'), 'poem: { prompt: write }\nask: { approval: ok? }\nsend: { approval: ok?, command: echo }\nrun: { command: echo }\nhand: { handler: ta-execute }\nroute: { prompt: write, llm_route: \'agy:x\' }\nplace: { prompt: \'write $ARTIFACTS_DIR\' }\n');
    const fits = (node: string, more = '') => { writeFileSync(file, `graph_id: one\nversion: 1\nentry_node: a\nterminal_nodes: [done]\nnodes:\n  - ${node}\n  - { node_id: done, kind: gate, recipe: none }\nedges:\n  - { from: a, to: done, on: ok }\n${more}`); return onlyAsksAndKeeps(file); };
    for (const good of ["{ node_id: a, kind: prompt, recipe: 'prompt:poem' }", "{ node_id: a, kind: hitl, recipe: 'approval:ask' }", "{ id: a, type: gate, recipe: 'handler:guest-book-keep' }"]) expect([good, fits(good)]).toEqual([good, true]);
    for (const bad of ["{ node_id: a, kind: agent, recipe: 'cmd:run' }", "{ node_id: a, kind: prompt, recipe: 'cmd:run' }", "{ node_id: a, kind: gate, recipe: run }", "{ node_id: a, kind: hitl, recipe: 'approval:send' }",
      "{ node_id: a, kind: prompt, recipe: 'prompt:gone' }", "{ node_id: a, kind: prompt, recipe: 'prompt:route' }", "{ node_id: a, kind: prompt, recipe: 'prompt:place' }", "{ node_id: a, kind: gate, recipe: 'handler:ta-execute' }", "{ node_id: a, kind: gate, recipe: 'handler:hand' }", "{ node_id: a, kind: subgraph, recipe: none }",
      "{ node_id: a, kind: gate, recipe: none, call: 'other@^1' }", "{ node_id: a, kind: prompt, recipe: 'prompt:poem', requires: [mail] }", "{ node_id: a, kind: prompt, type: capability, recipe: 'prompt:poem' }", "{ node_id: a, kind: capability, recipe: 'cap:mail' }"]) expect([bad, fits(bad)]).toEqual([bad, false]);
    expect(fits("{ node_id: a, kind: prompt, recipe: 'prompt:poem' }", 'secrets: [mail]\n')).toBe(false);
    writeFileSync(file, 'nodes: ['); expect(onlyAsksAndKeeps(file)).toBe(false); expect(onlyAsksAndKeeps(join(dir, 'gone.yaml'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
