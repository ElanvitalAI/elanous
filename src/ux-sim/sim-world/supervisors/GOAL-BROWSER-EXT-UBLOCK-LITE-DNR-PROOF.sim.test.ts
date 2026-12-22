import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-EXT-UBLOCK-LITE-DNR-PROOF.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

for (const scenario of simWorldScenarios) test(scenario.id, async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/goal-browser-ext-ublock-lite-dnr-proof.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/goal-browser-ext-ublock-lite-dnr-proof.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain(`id: ${scenario.id}`);
  expect(expectJson.entries?.[`supervisors/${scenario.id}`]?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-extensions-electron-'));
  try {
    const outcome = await scenario.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
