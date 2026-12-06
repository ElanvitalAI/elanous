import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

test('CLI chat, agent, and ask pass the selected user config to the real turn boundary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cli-config-source-'));
  try {
    const result = await runSimWorlds({
      worldId: 'cli', only: 'CLI-CHAT-AGENT-ASK-CONFIG-DRIFT', engine: 'legacy', seed: 1,
      stateRoot: root, runId: 'cli-config-source-test', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    const [scene] = result.scenarios;
    expect(scene, scene?.diffFirstLine ?? undefined).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
