import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

 test('terminal panel focus and real shell keyboard both work in the supervisor proof', async () => {
  const id = 'GOAL-LAND-REPAIR-62354-PROOF';
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62354-'));
  const oldSession = process.env.ELANOUS_SESSION_ROOT;
  const oldState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  try {
    const row = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-62354-PROOF.json', 'utf8'));
    expect(row.entries['supervisors/GOAL-LAND-REPAIR-62354-PROOF'].expect).toBe('green');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id, stateRoot: root, runId: 'land-repair-62354', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(scene => [scene.actual, scene.verdict, scene.diffFirstLine])).toEqual([['pass', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    if (oldSession === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSession;
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
