import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const root = resolve(import.meta.dir, '../../../..');
test('registered scene executes the synthetic webchat journey on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'webchat-handoff-scene-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: join(root, 'src/ux-sim/worlds'),
      only: 'WEBCHAT-SESSION-HANDOFF', seed: 1, engine: 'both',
      expectFile: join(root, 'src/ux-sim/worlds/expect/supervisors/webchat-session-handoff.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
      'legacy:pass:pass', 'graph:pass:pass',
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30000);
