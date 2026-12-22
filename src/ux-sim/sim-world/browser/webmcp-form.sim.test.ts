import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './webmcp-form.js';

for (const { id } of simWorldScenarios) test(id, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'webmcp-form-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'browser',
      seed: 1,
      engine: 'legacy',
      only: id,
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser/webmcp-form.json'),
      expectBaseFile: null,
    });
    expect(result.rows.map(row => row.diffFirstLine ?? row.verdict)).toEqual(['pass']);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 15000);
