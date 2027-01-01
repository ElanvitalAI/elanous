// 칸: GOAL-POST-LAND-CORE-65213-PROOF · SCENE-AUTHOR-B2ED4AEDD75449056D311C0C
// Reviewed #65213: exercise the shipped ratchet in an isolated source tree with synthetic simulation and production files.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/self-implement/stages/old-path-ratchet.test.ts';
const title = 'the old stage chain and the engine switch are gone from production sources';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-65213-PROOF',
  title: 'Historical simulation evidence does not hide executable legacy self-implement paths',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ratchet-repo');
    // Mirror only directory structure that needs a synthetic leaf; all product code remains the shipped code.
    function mirror(dir: string, open: readonly string[]) {
      mkdirSync(join(root, dir), { recursive: true });
      for (const name of readdirSync(join(repo, dir))) {
        const relative = join(dir, name);
        if (open.includes(relative)) mirror(relative, open);
        else if (relative === testFile) copyFileSync(join(repo, relative), join(root, relative));
        else symlinkSync(join(repo, relative), join(root, relative));
      }
    }
    mirror('src', ['src/self-implement', 'src/self-implement/stages']);
    // Replace the mirrored ux-sim link with an isolated directory, without touching the real checkout.
    const fs = await import('node:fs');
    fs.unlinkSync(join(root, 'src/ux-sim'));
    const sim = join(root, 'src/ux-sim/sim-world/synthetic');
    mkdirSync(sim, { recursive: true });
    symlinkSync(join(repo, 'scripts'), join(root, 'scripts'));
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
    const fixture = join(sim, 'evidence.ts');
    const production = join(root, 'src/synthetic.ts');
    const cases = [
      ['historical data', "const evidence = { engine: 'legacy' }; const names = ['runLegacyLandLoop'];", '', 0],
      ['executable loop', 'runLegacyLandLoop();', '', 1],
      ['variable engine selection', "const opts = { engine: 'legacy' }; runSelfImplement(opts);", '', 1],
      ['alias engine selection', "const opts = { engine: 'legacy' }; const alias = opts; runSelfImplement(alias);", '', 1],
      ['executable engine selection', "runSelfImplement({ engine: 'legacy' });", '', 1],
      ['production loop remains forbidden', '', 'runLegacyLandLoop();', 1],
      ['production engine remains forbidden', '', "const options = { engine: 'legacy' };", 1],
      ['production driver remains forbidden', '', 'runLegacy' + 'Driver();', 1],
    ] as const;
    const errors: string[] = [];
    for (const [label, source, prodSource, expected] of cases) {
      writeFileSync(fixture, source);
      writeFileSync(production, prodSource);
      // source: src/self-implement/stages/old-path-ratchet.test.ts (cold module preload budget).
      const result = spawnSync(process.execPath, ['test', join(root, testFile), '-t', title], { cwd: root, encoding: 'utf8', timeout: 120_000 });
      const output = `${result.stdout}\n${result.stderr}`;
      ctx.recorder.event('ratchet-case', { label, status: result.status, signal: result.signal });
      const expectedFile = prodSource ? 'src/synthetic.ts' : 'src/ux-sim/sim-world/synthetic/evidence.ts';
      if (result.status !== expected || !output.includes(expected === 0 ? '1 pass' : '(fail) old path = 0 (legacy code absent) > ' + title) || (expected !== 0 && !output.includes(expectedFile))) {
        errors.push(`${label}: expected exit ${expected} and the named test result, observed ${result.status}: ${output.slice(-2000)}`);
      }
    }
    return errors.length ? simWorldFailure(errors.join('\n')) : { ok: true };
  },
}];
