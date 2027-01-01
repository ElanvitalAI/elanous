import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holdCanaryProbe } from '../../worker/canary-probe-hold.js';
import { spawnHand, type SpawnDeps } from './live.js';
import { loadHandSpawnPolicy, loadHandsModels } from './index.js';

test('hand spawn names a canary hold and leaves other hosts alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-canary-'));
  const release = holdCanaryProbe(root, 'held-host', Date.now() + 60_000);
  const deps = { canaryRoot: root, now: Date.now, log() {} } as unknown as SpawnDeps;
  const run = (host: string) => spawnHand({ host, model: 'not-a-model' }, loadHandSpawnPolicy(), loadHandsModels(), deps, () => '', () => '');
  try {
    const held = await run('held-host');
    expect(held.outcome).toBe('refused');
    expect(held.line).toContain('canary probe hold');
    const other = await run('other-host');
    expect(other.line).not.toContain('canary probe hold');
    release();
    const after = await run('held-host');
    expect(after.line).not.toContain('canary probe hold');
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});
