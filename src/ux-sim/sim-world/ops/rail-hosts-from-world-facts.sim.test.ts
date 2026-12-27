import { expect, test } from 'bun:test';
import { graphDocument, oldFormText, readGraphFile } from '../../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './rail-hosts-from-world-facts.js';

const RAIL_GRAPH = fileURLToPath(new URL('../../../../graphs/ops/rail.yaml', import.meta.url));

type RailGraph = { nodes: Array<{ node_id: string; input?: { run?: string } }> };

function installRun(graph: unknown): string {
  return (graph as RailGraph).nodes.find(node => node.node_id === 'install')?.input?.run ?? '';
}

test('rail graph install uses the world hosts binding in both graph forms', () => {
  const weave = readFileSync(RAIL_GRAPH, 'utf8');
  const old = oldFormText(weave, RAIL_GRAPH);
  expect(installRun(readGraphFile(RAIL_GRAPH))).toContain('eln rail run --world-hosts');
  expect(installRun(graphDocument(old, RAIL_GRAPH))).toContain('eln rail run --world-hosts');
});

test('RAIL-HOSTS-FROM-WORLD-FACTS-1 done-when', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toContain('RAIL-HOSTS-FROM-WORLD-FACTS-1');
  const root = mkdtempSync(`${tmpdir()}/sim-rail-world-`);
  try {
    const result = await runSimWorlds({
      worldId: 'ops', only: 'RAIL-HOSTS-FROM-WORLD-FACTS-1', seed: 1, engine: 'legacy',
      stateRoot: root, runId: 'rail-world-hosts', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['RAIL-HOSTS-FROM-WORLD-FACTS-1', 'pass'],
    ]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { kind: string; data: { host?: string; names?: string[]; sha?: string } });
    const relevant = events.filter(event => event.kind === 'rail.world-hosts-registered' || event.kind === 'rail.device-installed');
    expect(relevant.slice(0, 5).map(event => [event.kind, event.data.host ?? event.data.names])).toEqual([
      ['rail.world-hosts-registered', ['sim-existing-worker']],
      ['rail.device-installed', 'sim-existing-worker'],
      ['rail.world-hosts-registered', ['sim-existing-worker', expect.stringMatching(/^spot-aws-/u)]],
      ['rail.device-installed', 'sim-existing-worker'],
      ['rail.device-installed', expect.stringMatching(/^spot-aws-/u)],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
