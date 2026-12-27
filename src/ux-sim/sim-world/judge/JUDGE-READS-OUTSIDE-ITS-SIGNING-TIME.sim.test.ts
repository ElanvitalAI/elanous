import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './JUDGE-READS-OUTSIDE-ITS-SIGNING-TIME.js';

const id = 'JUDGE-READS-OUTSIDE-ITS-SIGNING-TIME';

test('ready cells are signed before slow scene readings on two seeds and both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'judge-reading-outside-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'judge-reading-outside', worldId: 'judge', only: id, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.every(row => row.verdict === 'pass')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
