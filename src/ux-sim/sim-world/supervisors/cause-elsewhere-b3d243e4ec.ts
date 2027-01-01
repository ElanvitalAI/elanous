// The shipped relay-placement tests must carry the login evidence their Codex expectation needs.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-B3D243E4EC',
  title: 'Account pin fixtures carry account-specific sign-in evidence',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', 'src/kit/fleet-conductor/account-pin-relay.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.equal(result.status, 0, `relay fixture tests failed: ${output} ${result.error ?? ''}`);
    assert.match(output, /\b7 pass\b/, 'all seven existing relay placement tests must run');
    assert.match(output, /\b0 fail\b/, 'no relay placement test may fail');
    return { ok: true as const };
  },
}];
