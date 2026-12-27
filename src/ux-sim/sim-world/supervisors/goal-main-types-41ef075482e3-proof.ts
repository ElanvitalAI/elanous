import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-41EF075482E3-PROOF',
  title: 'Rail fixture exposes its actual host',
  async run(ctx) {
    // Restrict the compiler to the two real source files: this checks the inferred
    // fixture shape without loading the repository-wide dependency graph.
    const fixture = 'src/ux-sim/sim-world/supervisors/GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.ts';
    const test = 'src/ux-sim/sim-world/supervisors/GOAL-INSTALL-ANY-TIME-PROOF.test.ts';
    const types = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '--noResolve', '--skipLibCheck', '--module', 'nodenext', '--moduleResolution', 'nodenext', '--target', 'esnext', '--types', 'bun', test, fixture], {
      cwd: repo, encoding: 'utf8', timeout: 60_000,
    });
    const diagnostics = types.stdout + types.stderr;
    assert.equal(types.status, 2, diagnostics || types.error?.message);
    // Other imports are intentionally unresolved; the fixture import must resolve.
    assert.match(diagnostics, /error TS2307:/);
    assert.doesNotMatch(diagnostics, /Cannot find module '.*GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF/);
    assert.doesNotMatch(diagnostics, /GOAL-INSTALL-ANY-TIME-PROOF\.test\.ts\([^\n]*error TS2339: Property 'host' does not exist/);
    ctx.recorder.event('rail.fixture.typecheck', { scope: 'two source files', unresolvedImports: true, missingHostErrors: 0 });
    const result = spawnSync(process.execPath, ['test', 'src/ux-sim/sim-world/supervisors/GOAL-INSTALL-ANY-TIME-PROOF.test.ts', '-t', 'an ask for an older commit does not take the place of an open ask that contains it; asked on purpose it does'], {
      cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output || result.error?.message);
    assert.match(output, /\b1 pass\b/);
    assert.match(output, /\b0 fail\b/);
    ctx.recorder.event('rail.fixture.test', { passed: 1 });
    return { ok: true };
  },
}];
