import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyProjectRelations } from '../ux-sim/sim-world/project/relate-impact.js';

test('project relation tool indexes and refreshes cited dependencies in a test universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'project-relations-'));
  try { await verifyProjectRelations(root, true); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
