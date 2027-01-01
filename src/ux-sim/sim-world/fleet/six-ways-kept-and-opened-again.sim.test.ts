import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test.each(['SIX-WAYS-KEPT-AND-OPENED-AGAIN', 'SIX-WAYS-KEPT-AND-OPENED-AGAIN-REST-OPEN'])('saved debate scene %s passes in both engines', async scene => {
  const root = mkdtempSync(join(tmpdir(), 'six-ways-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'fleet', seed: 1, engine: 'both', only: scene,
      stateRoot: root, runId: 'saved-debate', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(({ engine, verdict }) => ({ engine, verdict }))).toEqual([
      { engine: 'legacy', verdict: 'pass' },
      { engine: 'graph', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
