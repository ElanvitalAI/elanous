import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('browser voice promise retains sound and recognition guards', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'browser-voice-repair-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: SIM_WORLD_PACK_ROOT,
      only: 'PROMISE-KEPT-BROWSER-VOICE-COMMAND-BROWSER', seed: 1, engine: 'legacy',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/promise-kept-browser-voice-command-browser.json'),
      expectBaseFile: null, runDir,
    });
    expect(output.rows.map(({ actual, verdict, diffFirstLine }) => ({ actual, verdict, diffFirstLine }))).toEqual([
      { actual: 'pass', verdict: 'pass', diffFirstLine: null },
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30000);
