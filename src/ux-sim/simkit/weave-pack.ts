// A portable graph shard carries data only. SimKit always loads the registered replay module.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadPlayGraph } from '../../graph-v2/play/play.js';
import { pickSet, validateAssumptions, type SimkitAssumptionsDoc } from './assumptions.js';

function selectedGraph(yaml: string, assumptions: unknown, name?: string) {
  const checked = validateAssumptions(assumptions);
  if (!checked.ok) throw new Error(checked.errors.join('; '));
  const graph = loadPlayGraph(yaml);
  if (graph.graphId !== checked.doc.graph) throw new Error('Assumptions belong to a different graph');
  const set = pickSet(checked.doc, name ?? checked.doc.default);
  if (!checked.doc.sets.includes(set)) throw new Error('Select a stored assumption set');
  for (const node of Object.keys(set.vars ?? {})) {
    if (!graph.nodeIds.has(node)) throw new Error(`unknown-node: ${node}`);
  }
  return { yaml, assumptions: { ...checked.doc, default: set.name, sets: [set] } };
}

/** Export into a market template root. Run the returned path with eln sim run. */
export function exportWeavePack(root: string, yaml: string, doc: SimkitAssumptionsDoc, name?: string): string {
  const weavePlay = selectedGraph(yaml, doc, name);
  const file = join(root, 'src/ux-sim/worlds/packs/graph/weave-play-set.yaml');
  const pack = stringify({ schema: 1, world: 'graph', scenarios: [
    { id: 'WEAVE-PLAY-SET', module: 'src/ux-sim/sim-world/graph/weave-play-set.ts' },
  ], weavePlay });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, pack, { flag: 'wx' });
  return file;
}

export function readWeavePack(file: string) {
  const pack = parse(readFileSync(file, 'utf8'));
  if (pack?.schema !== 1 || pack.world !== 'graph' || pack.scenarios?.length !== 1
    || pack.scenarios[0]?.id !== 'WEAVE-PLAY-SET' || typeof pack.weavePlay?.yaml !== 'string'
    || pack.weavePlay.assumptions?.sets?.length !== 1) throw new Error('Invalid Weave Play pack');
  return selectedGraph(pack.weavePlay.yaml, pack.weavePlay.assumptions);
}
