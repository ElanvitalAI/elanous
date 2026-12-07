import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ACP-LLM-PR2-SESSION is registered and passes through the SimKit kernel', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'acp-session-sim-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'guardian', stateRoot, runId: 'session-proof', seed: 1,
      engine: 'legacy', only: 'ACP-LLM-PR2-SESSION', isolate: 'inline', expectBaseFile: null,
    });
    expect(summary.scenarios).toHaveLength(1);
    expect(summary.scenarios[0]).toMatchObject({ actual: 'pass', expected: 'green' });
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 20_000);
