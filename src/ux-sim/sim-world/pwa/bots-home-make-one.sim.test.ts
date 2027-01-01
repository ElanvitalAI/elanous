import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 5]) test(`BOTS-HOME-MAKE-ONE seed ${seed}`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'bots-home-'));
  try {
    const result = await runSimWorlds({ worldId: 'pwa', only: 'BOTS-HOME-MAKE-ONE', engine: 'legacy', seed, stateRoot, runId: `bots-home-${seed}`, isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ expected: 'green', actual: 'pass', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 15_000);
