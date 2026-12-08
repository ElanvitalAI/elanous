// SUBAGENT-SCALE-OUT graph fan-out — a graph node `requires: subagent.fan-out@1` over 30 items runs 11 locally and 19 on worker
// hosts through runGraph, answers one row per item (task id · item · output · ranOn), and a crashed child turns the outcome
// to `partial`. Fake ports; literals only (규칙 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../runner.js';
import { aggregateParts } from '../../kit/elan-organ/aggregate.js';
import { createSubagentFanOutProvider, createSubagentFanOutRegistry, fanOutRowsAsOrganParts, runSubagentFanOut, type SubagentFanOutPorts } from './subagent-fan-out.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function fakePorts(opts: { crashItem?: string } = {}): SubagentFanOutPorts & { calls: string[] } {
  const calls: string[] = [];
  const later = <T>(v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), 5));
  return {
    calls,
    localCeiling: 11,
    hosts: () => [
      { name: 'worker-b', target: 'child-harness', online: true, freeSlots: 10 },
      { name: 'worker-a', target: 'child-harness', online: true, freeSlots: 9 },
    ],
    runLocal: (env) => { calls.push(`local:${env.prompt}`); return later({ ok: true, output: `L ${env.prompt}` }); },
    runRemote: (env, host) => {
      calls.push(`${host}:${env.prompt}`);
      if (opts.crashItem && env.prompt.endsWith(opts.crashItem)) return Promise.reject(new Error('oom'));
      return later({ ok: true, output: `R ${env.prompt}` });
    },
  };
}

function graph(root: string, items: string[]): string {
  const path = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(path, [
    'graph_id: fan-out-sim', 'version: 1', 'entry_node: research', 'terminal_nodes: [done, failed]', 'nodes:',
    '  - node_id: research', '    kind: capability', '    recipe: none', '    requires: subagent.fan-out@1', '    max_visits: 1',
    `    input: ${JSON.stringify({ items, prompt: 'summarize {item}', description: 'research' })}`,
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:', '  - { from: research, on: outcome, map: { done: done, partial: done, failed: failed } }', '',
  ].join('\n'));
  return path;
}

const ITEMS = Array.from({ length: 30 }, (_, i) => `topic-${i + 1}`);

describe('subagent.fan-out@1', () => {
  test('30 items: 11 local · worker-b 10 · worker-a 9 · one row per item in item order', async () => {
    const ports = fakePorts();
    const r = await runSubagentFanOut({ items: ITEMS, prompt: 'summarize {item}', runId: 'run-1' }, ports);
    expect(r.delivered).toBe(30);
    expect(r.failed).toBe(0);
    expect(r.byHost).toEqual({ local: 11, 'worker-b': 10, 'worker-a': 9 });
    expect(r.peakConcurrent).toBe(30);
    expect(r.items.length).toBe(30);
    expect(r.items[0]).toEqual({ taskId: 'run-1:0', item: 'topic-1', ok: true, output: 'L summarize topic-1', ranOn: 'local' });
    expect(r.items[29]).toEqual({ taskId: 'run-1:29', item: 'topic-30', ok: true, output: 'R summarize topic-30', ranOn: 'worker-b' });
  });

  test('through runGraph: the node ends done; a crashed child answers partial (29 delivered · 1 failed) and the graph goes on', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fan-out-sim-'));
    roots.push(root);
    const ok = await runGraph(graph(root, ITEMS), { input: {}, quiet: true, deps: { root: join(root, 'state'), capabilityProviders: createSubagentFanOutRegistry(() => fakePorts()) } });
    expect(ok.status).toBe('done');
    const answer = (st: unknown): { delivered: number; failed: number; byHost: Record<string, number> } =>
      JSON.parse((st as { nodes: { nodeId: string; output: string }[] }).nodes.find((n) => n.nodeId === 'research')!.output).result;
    expect(answer(ok)).toMatchObject({ delivered: 30, failed: 0, byHost: { local: 11, 'worker-b': 10, 'worker-a': 9 } });
    const root2 = mkdtempSync(join(tmpdir(), 'fan-out-sim-'));
    roots.push(root2);
    const crashed = fakePorts({ crashItem: 'topic-12' });
    const partial = await runGraph(graph(root2, ITEMS), { input: {}, quiet: true, deps: { root: join(root2, 'state'), capabilityProviders: createSubagentFanOutRegistry(() => crashed) } });
    expect(partial.status).toBe('done');
    expect(answer(partial)).toMatchObject({ delivered: 29, failed: 1 });
    expect(crashed.calls.filter((c) => c.endsWith('topic-12'))).toEqual(['worker-b:summarize topic-12']);
  });

  test('fan-in through aggregate@1: 30 rows → done with every item covered · a crashed row → needs-human naming its part', async () => {
    const spec = { merge: ['units'], checks: [{ check: 'all-parts-done', onFail: 'needs-human' }, { check: 'units-covered', onFail: 'conflict' }] } as never;
    const ok = await runSubagentFanOut({ items: ITEMS, prompt: 'summarize {item}', runId: 'run-2' }, fakePorts());
    const done = aggregateParts(fanOutRowsAsOrganParts(ok.items), ITEMS, spec);
    expect(done.outcome).toBe('done');
    expect(done.merged.units!.length).toBe(30);
    const bad = await runSubagentFanOut({ items: ITEMS, prompt: 'summarize {item}', runId: 'run-3' }, fakePorts({ crashItem: 'topic-12' }));
    const human = aggregateParts(fanOutRowsAsOrganParts(bad.items), ITEMS, spec);
    expect(human.outcome).toBe('needs-human');
    expect(human.checks[0]).toMatchObject({ check: 'all-parts-done', ok: false, parts: ['run-3:11'] });
  });

  test('reports every admission and completion by task ID, even when a transport write throws', async () => {
    const admitted: string[] = [];
    const completed = new Map<string, boolean>();
    const ports: SubagentFanOutPorts = {
      ...fakePorts(),
      runRemote: () => { throw new Error('dispatch write failed'); },
      onAdmission: (envelope) => admitted.push(envelope.taskId),
      onCompletion: (note) => completed.set(note.taskId, note.ok),
    };
    const result = await runSubagentFanOut({ items: ITEMS, prompt: 'summarize {item}', runId: 'recorded' }, ports);
    expect(admitted).toEqual(ITEMS.map((_, i) => `recorded:${i}`));
    expect(completed.size).toBe(ITEMS.length);
    expect(completed.get('recorded:11')).toBe(false);
    expect(result.items[11]?.output).toContain('dispatch write failed');
  });

  test('bad input fails the node with one line', async () => {
    const out = await createSubagentFanOutProvider(() => fakePorts())({ graphId: 'g', runId: 'r', nodeId: 'n', input: { items: [], prompt: 'x' }, outputs: {} } as never);
    expect(out).toEqual({ ok: false, outcome: 'failed', error: 'subagent.fan-out@1 needs a non-empty items array and a prompt' });
  });
});
