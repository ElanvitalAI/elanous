import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('supervisors/FIXED-SERVER-GETS-THE-TIP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fixed-server-tip-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'FIXED-SERVER-GETS-THE-TIP', stateRoot: root, runId: 'tip', expectBaseFile: join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/FIXED-SERVER-GETS-THE-TIP.json'), isolate: 'inline' });
    expect(result.scenarios).toEqual([expect.objectContaining({ verdict: 'pass' })]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
