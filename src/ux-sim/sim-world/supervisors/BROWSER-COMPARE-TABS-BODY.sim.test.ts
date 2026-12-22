import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './BROWSER-COMPARE-TABS-BODY.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('BROWSER-COMPARE-TABS-BODY transfers visible body prices and tables, masks secrets and refuses unread tabs', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/browser-compare-tabs-body.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/browser-compare-tabs-body.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: BROWSER-COMPARE-TABS-BODY');
  expect(expectJson.entries?.['supervisors/BROWSER-COMPARE-TABS-BODY']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-multi-tab-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
