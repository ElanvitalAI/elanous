import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const scene = 'GOAL-FU-MAIN-B7179EAD42ECE02FDA5D-PROOF';
const repo = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/supervisors/GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.sim.test.ts';
const names = [
  'all catalog verbs cross the real door with pinned cases and remote failure evidence',
  'L2 recipe host-loss stays red while remaining catalog verbs execute',
  'L2 recipe missing-success stays red while remaining catalog verbs execute',
];
const fixture = "    { verb: 'upload', args: { selector: '#file', path: '/synthetic/document.txt' } },\n";

function run(args: string[]) {
  const result = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' } });
  return { result, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Browser parity recovery: real focused test and removed-fixture regression',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    // This measures the checkout running the scene, not an unobserved future main merge.
    for (const name of names) {
      const green = run(['test', target, '-t', name]);
      if (green.result.status !== 0 || green.result.error || green.result.signal || !/^\s*1 pass\s*$/m.test(green.output) || !/^\s*0 fail\s*$/m.test(green.output)) {
        return { ok: false, reason: `Focused browser parity check did not pass: ${name}`, diff: green.output.slice(-8000) };
      }
      ctx.recorder.event('recovery.test', { checkout: 'current', name, passed: true });
    }

    // Mutate only a private copy; imports still use the real CLI and catalog from this checkout.
    const source = readFileSync(join(repo, 'src/ux-sim/sim-world/supervisors/GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.ts'), 'utf8');
    if (source.split(fixture).length !== 2) return { ok: false, reason: 'Expected exactly one upload fixture for mutation', diff: `Expected 1 upload fixture, found ${source.split(fixture).length - 1}` };
    const dir = mkdtempSync(join(tmpdir(), 'browser-parity-mutation-'));
    try {
      const mutated = source.replace(fixture, '')
        .replace("'commander'", JSON.stringify(import.meta.resolve('commander')))
        .replace("'../../../cli/browser-door.js'", JSON.stringify(pathToFileURL(join(repo, 'src/cli/browser-door.ts')).href))
        .replace("'../../../tool-runtime/desktop-browser-catalog.js'", JSON.stringify(pathToFileURL(join(repo, 'src/tool-runtime/desktop-browser-catalog.ts')).href))
        .replace("import type { SimWorldScenario } from '../types.js';", '');
      writeFileSync(join(dir, 'mutated.ts'), mutated);
      const testFile = join(dir, 'mutation.test.ts');
      writeFileSync(testFile, "import { test } from 'bun:test';\nimport { proveBrowserParity } from './mutated.ts';\ntest('missing upload fixture', () => proveBrowserParity(import.meta.dir));\n");
      const red = run(['test', testFile]);
      if (red.result.status !== 1 || red.result.error || red.result.signal || !/^\s*0 pass\s*$/m.test(red.output) || !/^\s*1 fail\s*$/m.test(red.output) || !red.output.includes('Pin valid CLI arguments for catalog verb: upload') || !red.output.includes('(fail) missing upload fixture')) {
        ctx.recorder.event('recovery.mutation-failed', { status: red.result.status, error: red.result.error?.message ?? null, output: red.output.slice(-8000) });
        return { ok: false, reason: 'Removing upload fixture did not reproduce the expected failure', diff: red.output.slice(-8000) };
      }
      ctx.recorder.event('recovery.mutation', { removed: 'upload fixture', failedAsExpected: true });
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
