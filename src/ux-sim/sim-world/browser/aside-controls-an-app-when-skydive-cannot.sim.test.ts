import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './aside-controls-an-app-when-skydive-cannot.js';

for (const scene of simWorldScenarios) for (const seed of [1, 2]) test(`browser/${scene.id} seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'aside-app-scene-'));
  try { expect(await scene.run({ universeRoot: root, seed } as never)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
