import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('host sanity replay survives a slow source and isolates a stalled retirement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-check-slow-source-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12230843-4432AD7E-2612230459', stateRoot: root,
      runId: 'slow-source', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]?.verdict).toBe('pass');
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #65232 — allow the real scene's bounded provider replay to finish.
}, 30000);
