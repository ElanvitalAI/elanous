import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

// Run the actual recovery regression and its adjacent boundaries in their own
// temporary fixtures. In particular, #53221 deliberately defers every automatic
// duplicate close: screen quietness alone is not evidence that work has stopped.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-59067-PROOF',
  title: 'HEAL recovery regression and sanity boundaries',
  async run(ctx) {
    const test = fileURLToPath(new URL('./GOAL-HEAL-SANITY-ACTS-PROOF.test.ts', import.meta.url));
    const result = spawnSync('bun', ['test', test], {
      encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    assert.ifError(result.error);
    assert.equal(result.status, 0, output);
    for (const name of [
      'HEAL sweep repairs userns supply',
      'HEAL rechecks the orphan identity and lease',
      'scheduled HEAL protects duplicates with unknown activity and leaves every duplicate open whose work is not known',
      'base ready cannot undo a sanity hold',
    ]) assert.ok(output.includes('(pass) ' + name), `missing passing test: ${name}\n${output}`);
    ctx.recorder.event('rebuild-pr-59067', { suite: 'GOAL-HEAL-SANITY-ACTS-PROOF', tests: 4 });
    return { ok: true };
  },
}];
