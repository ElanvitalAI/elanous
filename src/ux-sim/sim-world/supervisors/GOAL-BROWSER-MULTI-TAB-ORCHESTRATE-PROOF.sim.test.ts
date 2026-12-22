import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-MULTI-TAB-ORCHESTRATE-PROOF.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('GOAL-BROWSER-MULTI-TAB-ORCHESTRATE-PROOF reads three tabs concurrently into one result card', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/goal-browser-multi-tab-orchestrate-proof.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/goal-browser-multi-tab-orchestrate-proof.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: GOAL-BROWSER-MULTI-TAB-ORCHESTRATE-PROOF');
  expect(expectJson.entries?.['supervisors/GOAL-BROWSER-MULTI-TAB-ORCHESTRATE-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-multi-tab-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
