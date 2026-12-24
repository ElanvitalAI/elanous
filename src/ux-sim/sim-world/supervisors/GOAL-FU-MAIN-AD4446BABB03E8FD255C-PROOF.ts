import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-AD4446BABB03E8FD255C-PROOF';
const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.sim.test.ts';
const source = 'src/ux-sim/sim-world/supervisors/GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.ts';
const testName = 'L2 recipe host-loss stays red while remaining catalog verbs execute';
const repair = "    { verb: 'upload', args: { selector: '#file', path: '/synthetic/document.txt' } },\n";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Browser parity recovery runs the original check and detects removal of the upload fixture',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const run = spawnSync('bun', ['test', testFile, '--test-name-pattern', `^${testName}$`], {
      cwd: repo, encoding: 'utf8', timeout: 60_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    assert.equal(run.status, 0, `Original test did not pass: ${run.error ?? output}`);
    assert.match(output, /\b1 pass\b/);
    assert.match(output, /\b0 fail\b/);

    // Only the proof module is mutated, in the isolated universe; its other imports still resolve to the real code.
    const sourcePath = join(repo, source);
    const original = readFileSync(sourcePath, 'utf8');
    assert.equal(original.split(repair).length, 2, 'Expected exactly one upload fixture to remove');
    const mutated = original.replace(repair, '')
      .replace(/from '([^']+)'/g, (whole, spec: string) => {
        if (spec === 'commander') return `from '${import.meta.resolve('commander')}'`;
        return spec.startsWith('.') ? `from '${pathToFileURL(resolve(dirname(sourcePath), spec)).href}'` : whole;
      });
    const dir = join(ctx.universeRoot, 'mutation');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'proof.ts');
    writeFileSync(file, mutated);
    const proof = await import(pathToFileURL(file).href) as typeof import('./GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.js');
    await assert.rejects(proof.proveBrowserParity(dir, 'host-loss'), /Pin valid CLI arguments for catalog verb: upload/);
    ctx.recorder.event('browser.parity.recovery', { originalTestPasses: 1, removalDetected: true });
    return { ok: true };
  },
}];
