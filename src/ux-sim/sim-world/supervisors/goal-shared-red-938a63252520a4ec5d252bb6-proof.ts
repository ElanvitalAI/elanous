import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CENSUS_TEST = 'src/core-turn/route-pin-origin-census.test.ts';
const CENSUS_CHECK = 'every production runCoreTurn caller is in the census and carries its origin (new caller → RED)';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-938A63252520A4EC5D252BB6-PROOF',
  title: 'Every production runCoreTurn caller is censused with its origin',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const test = Bun.spawn([process.execPath, 'test', CENSUS_TEST], {
      cwd: repo,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      test.exited,
      new Response(test.stdout).text(),
      new Response(test.stderr).text(),
    ]);
    const output = `${stdout}\n${stderr}`;
    // C1: the real shared census test must report its literal contract check as passed.
    if (exit !== 0 || !output.includes(`(pass) ${CENSUS_CHECK}`)) {
      return simWorldFailure(output, 'route-pin-census');
    }
    ctx.recorder.event('route-pin-census.checked', { check: CENSUS_CHECK, exit });
    return { ok: true };
  },
}];
