import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canaryChecks, canaryChildEnv } from '../src/ux-sim/sim-world/supervisors/goal-case-repair-a7db0a37-3647-1-proof.js';

test('canary child receives its own explicit root even with stale parent provenance', async () => {
  const env = canaryChildEnv('/tmp/canary-child', { ...process.env, ELANOUS_STATE_DIR: '/tmp/parent', ELANOUS_STATE_DIR_SOURCE: 'derived' });
  const child = Bun.spawn([process.execPath, '-e', 'console.log(JSON.stringify([process.env.ELANOUS_STATE_DIR, process.env.ELANOUS_STATE_DIR_SOURCE]))'], { env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(exit).toBe(0);
  expect(stderr).toBe('');
  expect(JSON.parse(stdout)).toEqual(['/tmp/canary-child', 'explicit']);
});

test('canary row diagnostics reach the bash node without changing stdout or status', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-diagnostic-'));
  try {
    expect(await canaryChecks(root)).toEqual({
      'failed stdout': true, 'failed exit': true, 'failed graph diagnostic': true,
      'unmeasured stdout': true, 'unmeasured exit': true, 'unmeasured graph diagnostic': true,
      'passing stdout': true, 'passing exit and stderr': true, 'status unchanged': true,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
