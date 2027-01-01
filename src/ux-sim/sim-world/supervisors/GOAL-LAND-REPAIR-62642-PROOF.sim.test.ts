import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('recorder contract and terminal focus work together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62642-'));
  const oldSession = process.env.ELANOUS_SESSION_ROOT;
  const oldState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-LAND-REPAIR-62642-PROOF', stateRoot: root, runId: 'land-repair-62642', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(scene => [scene.actual, scene.verdict, scene.diffFirstLine])).toEqual([['pass', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    if (oldSession === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSession;
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
