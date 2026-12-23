import { Transpiler } from 'bun';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { exerciseRunner } from '../land/win-receipt-auto-runner.js';
import { seedRunnerRepo } from '../land/win-receipt-auto-runner-repo.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-WIN-RECEIPT-AUTO-RUNNER-9F8372';
const DIR = 'src/ux-sim/sim-world/land';
const SCENE = 'win-receipt-auto-runner.ts';
const REPO = 'win-receipt-auto-runner-repo.ts';
const REMOTE = 'win-receipt-auto-runner-remote.ts';
const FILES = [SCENE, REPO, REMOTE] as const;
type SplitFile = (typeof FILES)[number];

const transpiler = new Transpiler({ loader: 'ts' });
const stripExt = (p: string) => p.replace(/\.(?:[cm]?[jt]s|tsx?)$/, '');

export function lineCount(source: string): number {
  if (source.length === 0) return 0;
  return source.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

/** Local imports of the three split modules using TypeScript/JS AST syntax and resolved paths. */
export function edgesOf(fromFile: SplitFile, source: string): SplitFile[] {
  const fromDir = dirname(resolve('/', DIR, fromFile));
  const out = new Set<SplitFile>();
  for (const imp of transpiler.scanImports(source)) {
    if (!imp.path.startsWith('.')) continue;
    const target = stripExt(resolve(fromDir, imp.path));
    const hit = FILES.find(file => stripExt(resolve('/', DIR, file)) === target);
    if (hit) out.add(hit);
  }
  return [...out];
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

export function evaluateSplit(sources: Record<SplitFile, string>) {
  const lines = Object.fromEntries(FILES.map(file => [file, lineCount(sources[file])])) as Record<SplitFile, number>;
  const graph = new Map(FILES.map(file => [file, edgesOf(file, sources[file])]));
  const cycles = cyclesOf(graph);
  const sceneImportsBoth = graph.get(SCENE)?.includes(REPO) === true && graph.get(SCENE)?.includes(REMOTE) === true;
  const leavesStayLeaves = (graph.get(REPO)?.length ?? 1) === 0 && (graph.get(REMOTE)?.length ?? 1) === 0;
  const split = lines[SCENE] < 212 && lines[REPO] > 0 && lines[REMOTE] > 0;
  return {
    ok: split && sceneImportsBoth && leavesStayLeaves && cycles === 0,
    lines,
    edges: Object.fromEntries(graph) as Record<SplitFile, SplitFile[]>,
    cycles,
    sceneImportsBoth,
    leavesStayLeaves,
    split,
  };
}

function verifyDetectorCases(): string | null {
  const baseScene = `import { seedRunnerRepo } from './win-receipt-auto-runner-repo.js';\nimport { fakeRunnerRemote } from './win-receipt-auto-runner-remote.js';\n`;
  const base: Record<SplitFile, string> = {
    [SCENE]: baseScene,
    [REPO]: 'export function seedRunnerRepo() {}\n',
    [REMOTE]: 'export function fakeRunnerRemote() {}\n',
  };
  // 1) Comment-only import in a leaf must NOT be counted as an edge.
  const commentOnly = evaluateSplit({ ...base, [REPO]: "// import { fakeRunnerRemote } from './win-receipt-auto-runner-remote.js';\nexport const x = 1;\n" });
  if (!commentOnly.ok) return 'comment-only import was counted as a leaf edge';
  // 2) Various import forms from a leaf to another module MUST fail.
  const violations: Array<[string, string]> = [
    ['double-quoted', 'import { fakeRunnerRemote } from "./win-receipt-auto-runner-remote.js";'],
    ['multiline', "import {\n  fakeRunnerRemote,\n} from './win-receipt-auto-runner-remote.js';"],
    ['side-effect', "import './win-receipt-auto-runner-remote.js';"],
    ['dynamic', "export const load = () => import('./win-receipt-auto-runner-remote.js');"],
    ['re-export', 'export { fakeRunnerRemote } from "./win-receipt-auto-runner-remote.js";'],
  ];
  for (const [label, snippet] of violations) {
    if (evaluateSplit({ ...base, [REPO]: snippet }).ok) return `missed ${label} leaf import`;
  }
  // 3) 211 lines pass with or without trailing newline; 212 lines fail with or without trailing newline.
  for (const trailing of ['', '\n']) {
    const pass211 = evaluateSplit({ ...base, [SCENE]: baseScene + Array(211 - 2).fill('// line').join('\n') + trailing });
    if (!pass211.ok || pass211.lines[SCENE] !== 211) return `211 lines (trailing=${JSON.stringify(trailing)}) should pass`;
    const fail212 = evaluateSplit({ ...base, [SCENE]: baseScene + Array(212 - 2).fill('// line').join('\n') + trailing });
    if (fail212.ok || fail212.lines[SCENE] !== 212) return `212 lines (trailing=${JSON.stringify(trailing)}) should fail`;
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Windows receipt scene splits into a repo seed and a fake remote with no import cycle',
  async run(ctx) {
    const detectorIssue = verifyDetectorCases();
    if (detectorIssue) return { ok: false, reason: 'detector-self-check', diff: detectorIssue };
    const root = join(import.meta.dir, '..', '..', '..', '..');
    const read = (file: SplitFile) => readFileSync(join(root, DIR, file), 'utf8');
    const sources = Object.fromEntries(FILES.map(file => [file, read(file)])) as Record<SplitFile, string>;
    const evaluation = evaluateSplit(sources);
    ctx.recorder.event('win-receipt-structure-receipt', { seed: ctx.seed, ...evaluation });
    if (!evaluation.ok) {
      return { ok: false, reason: 'structure-receipt', diff: JSON.stringify({ lines: evaluation.lines, edges: evaluation.edges, cycles: evaluation.cycles }) };
    }
    const seeded = seedRunnerRepo(join(ctx.universeRoot, 'seed-check'));
    if ('git' in seeded || readFileSync(join(seeded.repo, seeded.file), 'utf8') !== 'dirty') {
      return { ok: false, reason: 'seed-repo-contract', diff: JSON.stringify({ keys: Object.keys(seeded) }) };
    }
    const runner = await exerciseRunner(join(ctx.universeRoot, 'runner'));
    ctx.recorder.event('win-receipt-runner-proof', runner);
    return { ok: true };
  },
}];
