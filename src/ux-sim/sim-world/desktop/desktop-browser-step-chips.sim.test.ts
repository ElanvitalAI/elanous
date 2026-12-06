import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-browser-step-chips.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('DESKTOP-BROWSER-STEP-CHIPS sim scenario runs green and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/desktop-browser-step-chips.yaml'), 'utf8');
  const expectJson = JSON.parse(
    readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/desktop-browser-step-chips.json'), 'utf8'),
  ) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: DESKTOP-BROWSER-STEP-CHIPS');
  expect(expectJson.entries?.['desktop/DESKTOP-BROWSER-STEP-CHIPS']?.expect).toBe('green');

  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-browser-step-chips-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.check').length).toBe(15);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
