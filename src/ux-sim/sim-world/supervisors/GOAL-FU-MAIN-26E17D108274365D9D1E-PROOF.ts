import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { proveBrowserParity } from './GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const dir = join(repo, 'src/ux-sim/sim-world/supervisors');
const testName = 'L2 recipe missing-success stays red while remaining catalog verbs execute';
const fixture = "    { verb: 'drag', args: { position: { x: 10, y: 20 }, to: { x: 30, y: 40 } } },\n";
const url = (path: string) => JSON.stringify(pathToFileURL(join(repo, path)).href);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-26E17D108274365D9D1E-PROOF',
  title: 'Missing-success parity and the removed drag fixture regression',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    // This enters the real parity CLI and uses only a synthetic remote transport.
    await proveBrowserParity(ctx.universeRoot, 'missing-success');
    ctx.recorder.event('parity.missing-success', { host: 'synthetic-windows', result: 'execution-failed', continued: true });

    const scratch = mkdtempSync(join(ctx.universeRoot, 'parity-mutation-'));
    try {
      const source = readFileSync(join(dir, 'GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.ts'), 'utf8');
      if (source.split(fixture).length !== 2) return simWorldFailure('Expected exactly one drag fixture for the disabling mutation');
      const mutated = source.replace(fixture, '')
        .replace("'commander'", JSON.stringify(import.meta.resolve('commander')))
        .replace("'../../../cli/browser-door.js'", url('src/cli/browser-door.ts'))
        .replace("'../../../tool-runtime/desktop-browser-catalog.js'", url('src/tool-runtime/desktop-browser-catalog.ts'))
        .replace("import type { SimWorldScenario } from '../types.js';", '');
      writeFileSync(join(scratch, 'mutated.ts'), mutated);
      const test = readFileSync(join(dir, 'GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.sim.test.ts'), 'utf8')
        .replace("'./GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.js'", "'./mutated.ts'")
        .replace("'commander'", JSON.stringify(import.meta.resolve('commander')))
        .replace("'../../../cli/browser-door.js'", url('src/cli/browser-door.ts'))
        .replace("'../../../cli/browser-parity.js'", url('src/cli/browser-parity.ts'))
        .replace("'../../../tool-runtime/desktop-browser-catalog.js'", url('src/tool-runtime/desktop-browser-catalog.ts'));
      const testFile = join(scratch, 'original.sim.test.ts');
      writeFileSync(testFile, test);
      const run = spawnSync(process.execPath, ['test', testFile, '-t', testName], { cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' } });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      if (run.error || run.signal || run.status !== 1 || !/^\s*0 pass\s*$/m.test(output) || !/^\s*1 fail\s*$/m.test(output) || !output.includes(`(fail) ${testName}`) || !output.includes('Pin valid CLI arguments for catalog verb: drag')) {
        return { ok: false, reason: 'Removing drag did not reproduce the pinned test failure', diff: output.slice(-8000) };
      }
      ctx.recorder.event('parity.mutation', { removed: 'drag', test: testName, status: 1, diagnostic: 'Pin valid CLI arguments for catalog verb: drag' });
      return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
