import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { HANDLE_JOOSUNG_PERSONAL_SPACE_SCENE } from './handle-joosung-personal-space-1121.js';

setDefaultTimeout(120_000);
test('HANDLE-JOOSUNG-PERSONAL-SPACE-1121 walks the whole member journey in the member-journey world for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-personal-space-'));
  try {
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({ worldId: 'member-journey', stateRoot: root, runId: `personal-space-${seed}`,
        only: HANDLE_JOOSUNG_PERSONAL_SPACE_SCENE, seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      if (!summary.ok) throw new Error(JSON.stringify(summary.scenarios));
      expect(summary).toMatchObject({ ok: true, counts: { pass: 1 } });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
