import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-WIN-RECEIPT-AUTO-RUNNER-9F8372';
const DIR = 'src/ux-sim/sim-world/land';
const SCENE = 'win-receipt-auto-runner.ts';
const REPO = 'win-receipt-auto-runner-repo.ts';
const REMOTE = 'win-receipt-auto-runner-remote.ts';
const FILES = [SCENE, REPO, REMOTE] as const;

/** Local imports of the three split modules. A relative specifier that names one of them is an edge. */
function edgesOf(source: string): string[] {
  const out: string[] = [];
  for (const line of source.split('\n')) {
    const spec = /from '(\.[^']+)'/.exec(line)?.[1];
    if (!spec) continue;
    const base = (spec.split('/').at(-1) ?? '').replace(/\.js$/, '');
    const hit = FILES.find(file => file.replace(/\.ts$/, '') === base);
    if (hit) out.push(hit);
  }
  return out;
}

function cyclesOf(graph: ReadonlyMap<string, readonly string[]>): number {
  const seen = new Set<string>();
  let cycles = 0;
  const walk = (node: string, stack: string[]) => {
    if (stack.includes(node)) { cycles += 1; return; }
    if (seen.has(node)) return;
    seen.add(node);
    for (const next of graph.get(node) ?? []) walk(next, [...stack, node]);
  };
  for (const node of graph.keys()) walk(node, []);
  return cycles;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Windows receipt scene splits into a repo seed and a fake remote with no import cycle',
  async run(ctx) {
    const root = join(import.meta.dir, '..', '..', '..', '..');
    const read = (file: string) => readFileSync(join(root, DIR, file), 'utf8');
    const sources = Object.fromEntries(FILES.map(file => [file, read(file)])) as Record<(typeof FILES)[number], string>;
    const lines = Object.fromEntries(FILES.map(file => [file, sources[file].split('\n').length - 1]));
    const graph = new Map(FILES.map(file => [file, edgesOf(sources[file])]));
    const cycles = cyclesOf(graph);
    const sceneImportsBoth = graph.get(SCENE)?.includes(REPO) === true && graph.get(SCENE)?.includes(REMOTE) === true;
    const leavesStayLeaves = (graph.get(REPO)?.length ?? 1) === 0 && (graph.get(REMOTE)?.length ?? 1) === 0;
    const split = lines[SCENE]! < 212 && lines[REPO]! > 0 && lines[REMOTE]! > 0;
    ctx.recorder.event('win-receipt-structure-receipt', {
      seed: ctx.seed, lines, edges: Object.fromEntries(graph), cycles, sceneImportsBoth, leavesStayLeaves, split,
    });
    if (!split || !sceneImportsBoth || !leavesStayLeaves || cycles !== 0) {
      return { ok: false, reason: 'structure-receipt', diff: JSON.stringify({ lines, edges: Object.fromEntries(graph), cycles }) };
    }
    return { ok: true };
  },
}];
