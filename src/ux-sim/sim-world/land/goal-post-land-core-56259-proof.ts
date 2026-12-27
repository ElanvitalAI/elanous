// GOAL-POST-LAND-CORE-56259-PROOF — verify the real Bun test entry point selects the isolated port test.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const testFile = resolve(import.meta.dir, '../../../..', 'src/nexus/api/http-server.test.ts');
const occupiedTest = 'skips a candidate that already answers and binds the next port';

function runFocusedTest(pattern: string, home: string) {
  return spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', pattern], {
    cwd: resolve(import.meta.dir, '../../../..'),
    env: { ...process.env, HOME: home, TMPDIR: home },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-56259-PROOF',
  title: 'Selecting the occupied-port test runs the real isolated suite',
  async run(ctx) {
    const selected = runFocusedTest(occupiedTest, ctx.universeRoot);
    const selectedOutput = `${selected.stdout}\n${selected.stderr}`;
    const c1 = selected.status === 0
      && selectedOutput.includes(`(pass) startNexusHttpServer port occupancy probe > ${occupiedTest}`)
      && selectedOutput.includes('1 pass')
      && !selectedOutput.includes(`(skip) startNexusHttpServer port occupancy probe > ${occupiedTest}`);
    ctx.recorder.event('port-selection.c1', { status: selected.status, pass: c1 });

    const unchanged = runFocusedTest('test universe starts without probing its port', ctx.universeRoot);
    const unchangedOutput = `${unchanged.stdout}\n${unchanged.stderr}`;
    const e1 = unchanged.status === 0
      && unchangedOutput.includes('(pass) test universe starts without probing its port')
      && unchangedOutput.includes('1 pass');
    ctx.recorder.event('port-selection.e1', { status: unchanged.status, pass: e1 });

    if (!c1) return { ok: false, diff: 'C1: real test-name selection did not pass the occupied-port test' };
    if (!e1) return { ok: false, diff: 'E1: unrelated test selection changed its result' };
    return { ok: true };
  },
}];
