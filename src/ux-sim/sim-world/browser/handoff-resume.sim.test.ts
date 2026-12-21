import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './handoff-resume.js';

for (const seed of [1, 2]) test('Browser handoff seed ' + seed, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'handoff-resume-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'browser',
      seed,
      engine: 'legacy',
      only: simWorldScenarios[0]!.id,
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser/handoff-resume.json'),
      expectBaseFile: null,
    });
    expect(result.rows.map(row => row.diffFirstLine ?? row.verdict)).toEqual(['pass']);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 15000);
