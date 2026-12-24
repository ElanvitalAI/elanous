import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { verifyConductorRecovery } from './GOAL-FU-MAIN-04ACBA340B8B1A81DFEE-PROOF.js';

test('failed recovery capsule is placed again and harvested with an open PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try {
    expect(await verifyConductorRecovery(root)).toEqual({ host: 'second', pr: 321 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recovery proof passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'recovery-world-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'GOAL-FU-MAIN-04ACBA340B8B1A81DFEE-PROOF';
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      expectBaseFile: null, runId: id, stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60000);
