import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) test(`rooms page speaks Korean (seed ${seed})`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'rooms-ko-'));
  try {
    const result = await runSimWorlds({ worldId: 'pwa', only: 'ROOMS-PAGE-SPEAKS-KOREAN', engine: 'legacy', seed, stateRoot, runId: `rooms-ko-${seed}`, isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 15000);
