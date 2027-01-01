import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-fu-recovery-5e131f8785d18a5c1df2-23172-proof.js';
import { runSimWorlds } from '../kernel.js';
import { snapshotFs } from '../../../worker/capsule-snapshot-posix.js';

test('harvest strips started-from capsule prefix before recording fleet:outcome failure lines', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'proof', recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('land repair proof runs both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-66489-PROOF',
      stateRoot: root, runId: 'land-repair-66489', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { snapshotFs.remove(root); }
}, 60_000); // source: #66489
