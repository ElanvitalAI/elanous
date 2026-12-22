import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

// supervisors/GOAL-M5-MISSION-AGENT-GROK-LIVE-PROOF reuses the registered scene.
// Process lifecycle edges are n/a: this tests mission routing with synthetic child events,
// not setsid, double-fork, sync-busy, reaper, Windows, or inherited-fd supervision.
test('Grok mission scene reaches completion and refuses auth failure on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'mission-grok-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'MISSION-AGENT-GROK', seed: 1,
      engine: 'both', expectBaseFile: null,
      expectFile: join(packRoot, 'expect/supervisors/mission-agent-grok.json'), runDir,
    });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
      'legacy:pass:pass', 'graph:pass:pass',
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
