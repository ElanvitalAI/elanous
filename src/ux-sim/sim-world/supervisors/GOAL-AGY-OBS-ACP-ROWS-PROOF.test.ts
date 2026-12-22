import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const id of ['GOAL-AGY-OBS-ACP-ROWS-PROOF', 'AGY-OBS-ACP-ROWS-QUOTA', 'AGY-OBS-ACP-ROWS-CRASH'])
test(id + ': ACP outcomes survive the logs door in the three-turn, quota and crash scenes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acp-outcomes-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      stateRoot: root, runId: 'acp-outcomes', isolate: 'inline', expectBaseFile: null,
    });
    if (!result.ok) console.error(JSON.stringify(result.scenarios));
    expect(result.scenarios.map(row => row.verdict)).toEqual(['pass', 'pass']);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000); // Source: existing ACP wire scene timeout (ops/acp-sdk-upgrade-v2.test.ts).
