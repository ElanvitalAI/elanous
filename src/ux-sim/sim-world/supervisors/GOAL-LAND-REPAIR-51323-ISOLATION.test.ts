import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

test('landing admission simulation does not depend on the host git checkout', () => {
  const childTimeoutMs = 30_000; // not-policy: bound the child test
  const result = spawnSync(process.execPath, [
    'test', join(import.meta.dir, 'GOAL-LAND-REPAIR-51323-PROOF.sim.test.ts'),
  ], { env: { ...process.env, PATH: '/nonexistent' }, encoding: 'utf8', timeout: childTimeoutMs });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stderr).toContain('1 pass');
}, 40_000);
