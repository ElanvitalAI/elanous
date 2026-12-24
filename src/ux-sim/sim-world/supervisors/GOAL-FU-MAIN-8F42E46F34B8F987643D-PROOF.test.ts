import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('recovery scene is registered and runs both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-MAIN-8F42E46F34B8F987643D-PROOF', engine: 'both', seed: 1, stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(2);
    if (!result.ok) console.error(JSON.stringify(result.scenarios));
    expect(result.ok).toBe(true);
    for (const row of result.scenarios) expect(row).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('landing repair scene is registered and runs both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-54531-PROOF', engine: 'both', seed: 1, stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(2);
    if (!result.ok) console.error(JSON.stringify(result.scenarios));
    expect(result.ok).toBe(true);
    for (const row of result.scenarios) expect(row).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
