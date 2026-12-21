import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('doorless RX scene is no longer unlisted and its missing expectation is caught', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'judge-rx-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'graph',
      only: 'JUDGE-UP-SCENE-RED-0-4-21', runDir, packRoot: worlds,
      expectFile: join(worlds, 'sim-world-expect.json'), expectBaseFile: null });
    expect(rows).toEqual([expect.objectContaining({ actual: 'pass', verdict: 'pass' })]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30000);
