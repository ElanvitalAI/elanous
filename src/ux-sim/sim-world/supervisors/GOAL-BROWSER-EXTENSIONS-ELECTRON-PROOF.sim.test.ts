import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-EXTENSIONS-ELECTRON-PROOF.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('GOAL-BROWSER-EXTENSIONS-ELECTRON-PROOF installs the rank-1 CRX and refuses the rest', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/goal-browser-extensions-electron-proof.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/goal-browser-extensions-electron-proof.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: GOAL-BROWSER-EXTENSIONS-ELECTRON-PROOF');
  expect(expectJson.entries?.['supervisors/GOAL-BROWSER-EXTENSIONS-ELECTRON-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-extensions-electron-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
