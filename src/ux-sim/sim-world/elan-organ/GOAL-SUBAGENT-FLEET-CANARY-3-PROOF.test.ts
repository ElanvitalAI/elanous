import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { subagentCanaryScene } from './GOAL-SUBAGENT-FLEET-CANARY-3-PROOF.js';

for (const mode of ['pass', 'failure', 'substitute', 'missing'] as const) {
  test(`rail-installed subagent canary: ${mode}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'subagent-canary-'));
    try { await subagentCanaryScene(root, mode); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
}
