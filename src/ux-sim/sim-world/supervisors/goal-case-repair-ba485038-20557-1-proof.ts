// Exercise the real wind-down scene and kernel with one deliberately mismatched deep check.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { type SimWorldScenario } from '../types.js';

export async function mismatchSummary(root: string) {
  const id = 'GOAL-FIXED-SERVERS-WIND-DOWN-PROOF';
  const pack = join(root, 'pack');
  mkdirSync(pack, { recursive: true });
  writeFileSync(join(pack, 'sim-world-supervisors.yaml'), `schema: 1\nworld: supervisors\nscenarios:\n  - { id: ${id}, module: src/ux-sim/sim-world/supervisors/${id}.ts }\n`);
  const expected = join(root, 'expect.json');
  writeFileSync(expected, JSON.stringify({ schema: 1, entries: { [`supervisors/${id}`]: { expect: 'green', greenSince: 'test', reason: 'test' } } }));
  const original = assert.deepEqual;
  try {
    assert.deepEqual = ((actual: unknown, expectedValue: unknown, message?: string | Error) => {
      if (new Error().stack?.includes('GOAL-FIXED-SERVERS-WIND-DOWN-PROOF.ts')) {
        return original({ servers: ['observed-server'] }, { servers: ['expected-server'] }, message);
      }
      return original(actual, expectedValue, message);
    }) as typeof assert.deepEqual;
    const result = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'legacy', only: id,
      runDir: join(root, 'run'), packRoot: pack, expectFile: expected, expectBaseFile: null });
    return result.rows[0];
  } finally {
    assert.deepEqual = original;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-BA485038-20557-1-PROOF',
  title: 'Wind-down assertion failures name checks and values',
  async run(ctx) {
    const row = await mismatchSummary(join(ctx.universeRoot, 'mismatch'));
    assert.equal(row?.actual, 'fail');
    assert.ok(row.diffFirstLine?.includes('early'));
    assert.ok(row.diffFirstLine?.includes('expected-server'));
    assert.ok(row.diffFirstLine?.includes('observed-server'));
    assert.ok(!row.diffFirstLine?.includes('\n'));
    return { ok: true };
  },
}];
