// PREGATE-TSC-OVERLAY-JSON-IMPORT — Changed typecheck overlay resolves relative JSON imports
// A gate-host universe: a PR changes an exported type in src/graph-v2/lower.ts, which pulls in an importer whose JSON sits under plugins/.
// The real buildOverlay assembles the changed-tsc overlay and the real tsc checks it; literals pin the verdicts (#45383 · #45384).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildOverlay } from '../../../../scripts/land/tsc-dts-overlay.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

const TSC = resolve(import.meta.dir, '../../../../node_modules/typescript/bin/tsc');
const IMPORTER = 'src/graph-runner/app-build/s2-declaration-rules.ts';
const HEAD = "import type { Lowered } from '../../graph-v2/lower.js';\nimport rules from '../../../plugins/elanous-app-build/graph/s2-declaration-rules.json' with { type: 'json' };\nexport const S2: Lowered = rules;\n";

function gate(universeRoot: string, name: string, importer: string): { status: number | null; codes: string[] } {
  const root = mkdtempSync(join(universeRoot, `${name}-`));
  const tree = join(root, 'tree');
  const files: Record<string, string> = {
    'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', resolveJsonModule: true, strict: true, skipLibCheck: true, noEmit: true, types: [] }, include: ['src/**/*.ts'] }),
    'src/graph-v2/lower.ts': 'export type Lowered = { name: string; steps: number; label?: string };\n',
    [IMPORTER]: importer,
    'plugins/elanous-app-build/graph/s2-declaration-rules.json': '{"name":"s2","steps":3}\n',
  };
  for (const [file, body] of Object.entries(files)) { mkdirSync(dirname(join(tree, file)), { recursive: true }); writeFileSync(join(tree, file), body); }
  mkdirSync(join(tree, 'node_modules'));
  mkdirSync(join(root, 'cache'));
  spawnSync('git', ['init', '-q'], { cwd: tree });
  spawnSync('git', ['add', '.'], { cwd: tree });
  const policy = loadTscRadiusPolicy();
  policy.dts.dir = join(root, 'overlays');
  const ov = buildOverlay(tree, { dir: join(root, 'cache'), main: 'base', kind: 'reuse', extraRoots: [], ms: 0 }, ['src/graph-v2/lower.ts', IMPORTER], policy);
  const run = spawnSync(process.execPath, [TSC, '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
  return { status: run.status, codes: [...new Set(run.stdout.match(/TS\d+/g) ?? [])] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PREGATE-TSC-OVERLAY-JSON-IMPORT',
    title: 'Changed typecheck overlay resolves relative JSON imports',
    async run(ctx) {
      const clean = gate(ctx.universeRoot, 'clean', HEAD);
      const broken = gate(ctx.universeRoot, 'broken', `${HEAD}export const bad: number = rules.name;\n`);
      ctx.recorder.event('overlay.verdicts', { clean, broken });
      const actual = JSON.stringify({ clean, broken });
      const expected = JSON.stringify({ clean: { status: 0, codes: [] }, broken: { status: 2, codes: ['TS2322'] } });
      return actual === expected
        ? { ok: true }
        : { ok: false, diff: `expected ${expected} got ${actual}`, reason: 'overlay verdict differs from a full tsc for a pulled-in JSON importer' };
    },
  },
];
