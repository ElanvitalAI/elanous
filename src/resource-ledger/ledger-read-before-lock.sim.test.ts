import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../ux-sim/simkit/pack-ref.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

test('PR #51487 scene is discoverable and proves the ledger boundaries on both engines', async () => {
  const id = 'REBUILD-PR-51487-PROOF';
  expect(resolveSimKitPackRef(`supervisors/${id}`).scenes).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'ledger-before-lock-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      stateRoot: root, runId: 'rebuild-51487', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
