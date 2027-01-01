import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('spot preparation proof runs through the supervisor kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62110-'));
  const oldSession = process.env.ELANOUS_SESSION_ROOT;
  const oldState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  try {
    const row = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-62110-PROOF.json', 'utf8'));
    expect(row.entries['supervisors/GOAL-LAND-REPAIR-62110-PROOF'].expect).toBe('green');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-LAND-REPAIR-62110-PROOF', stateRoot: root, runId: 'land-repair-62110', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(scene => [scene.actual, scene.verdict, scene.diffFirstLine])).toEqual([['pass', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    if (oldSession === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSession;
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
