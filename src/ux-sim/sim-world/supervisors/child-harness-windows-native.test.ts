import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './child-harness-windows-native.js';

test('Windows child harness: literal paths, orphan abort, missing private runtime', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'capsule-win-'));
  try {
    for (const scene of simWorldScenarios) {
      const { rows } = await runSimWorldPackInProcess({
        world: 'supervisors', only: scene.id, seed: 1, engine: 'both', packRoot, runDir,
        expectFile: join(packRoot, 'expect/supervisors/child-harness-windows-native.json'), expectBaseFile: null,
      });
      // 출처: each scene runs under both registered execution engines.
      expect(rows.length).toBe(2);
      for (const row of rows) expect([row.actual, row.verdict, row.diffFirstLine].filter(Boolean)).toEqual(['pass', 'pass']);
    }
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000);
