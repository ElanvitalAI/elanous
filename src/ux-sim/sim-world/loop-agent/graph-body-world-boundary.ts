import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import type { SimWorldScenario } from '../types.js';

const sourceRoot = resolve(import.meta.dir, '../../..');

async function findStaticWorldImports(): Promise<string[]> {
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  const files = new Set([join(sourceRoot, 'loop-agent/v3/graph-body.ts')]);
  const worldImports: string[] = [];
  for (const file of files) {
    const imports = transpiler.scanImports(await Bun.file(file).text());
    for (const { path, kind } of imports) {
      if (kind !== 'import-statement' || !path.startsWith('.')) continue;
      const target = Bun.resolveSync(path, dirname(file));
      if (target.startsWith(join(sourceRoot, 'ux-sim') + sep)) {
        worldImports.push(`${relative(sourceRoot, file)} → ${relative(sourceRoot, target)}`);
      } else if (target.startsWith(sourceRoot + sep)) {
        files.add(target);
      }
    }
  }
  return worldImports.sort();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAIN-CUT-UX-SIM-WORLD-4',
  title: 'Construct demoted loop graphs from shipped definitions and route synthetic tick outcomes',
  async run({ recorder }) {
    const worldImports = await findStaticWorldImports();
    recorder.event('graph-body:static-world-imports', { worldImports });
    if (worldImports.length) return { ok: false, diff: `Static simulation imports: ${worldImports.join(', ')}` };

    for (const [graphId, expected] of [
      ['silence-watch-agent', { kind: 'silence-watch.observe', owner: 'guardian', action: null }],
      ['macrophage-agent', { kind: 'macrophage.observe', owner: 'guardian', action: 'reap' }],
    ] as const) {
      const body = readGraphBody(graphId);
      const actual = { kind: body.kind, owner: body.owner.agent, action: body.workers?.act ?? null };
      recorder.event('graph-body:constructed', { graphId, actual, expected });
      if (!isDeepStrictEqual(actual, expected)) return { ok: false, diff: `Unexpected graph body for ${graphId}` };
    }

    const nodes = new Map(GRAPH_BODY_TICK.nodes.map(node => [node.node_id, node.step]));
    const edges = new Map(GRAPH_BODY_TICK.edges.map(edge => [edge.from, edge.map]));
    for (const [outcome, expected] of [
      ['ok', ['observe', 'act', 'judge', 'finish', 'gate']],
      ['breach', ['observe', 'act', 'judge', 'finish', 'gate']],
      ['unknown', ['observe', 'act', 'judge', 'finish', 'gate']],
      ['off', ['observe', 'finish', 'gate']],
      ['error', ['observe', 'finish', 'gate']],
    ] as const) {
      const walked: string[] = [];
      let node: string | undefined = GRAPH_BODY_TICK.entry;
      const visited = new Set<string>();
      while (node !== undefined && !visited.has(node)) {
        const step = nodes.get(node);
        if (step === undefined) break;
        visited.add(node);
        walked.push(step);
        if (GRAPH_BODY_TICK.terminal.includes(node)) break;
        node = edges.get(node)?.[step === 'observe' ? outcome : 'ok'];
      }
      recorder.event('graph-body:synthetic-outcome', { outcome, walked, terminal: node ?? null, expected });
      if (node !== 'done' || !GRAPH_BODY_TICK.terminal.includes(node) || !isDeepStrictEqual(walked, expected)) {
        return { ok: false, diff: `${outcome}: expected ${expected.join(' → ')}; got ${walked.join(' → ')} (last node: ${node})` };
      }
    }
    return { ok: true };
  },
}];
