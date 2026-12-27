import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the scene checks launch isolation and the landing refusal', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'scene-row-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const scene = 'ONE-BAD-SCENE-ROW-STOPS-ONLY-ITSELF';
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root,
      packRoot, runId: 'scene-row', expectFile: join(packRoot, 'expect/supervisors/one-bad-scene-row-stops-only-itself.json'),
      expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
