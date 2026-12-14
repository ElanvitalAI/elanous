import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-side-hide.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('DESKTOP-SIDE-HIDE sim scene runs green (real CellShell · RightPanel · BrowserPane) and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/desktop-side-hide.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/desktop-side-hide.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: DESKTOP-SIDE-HIDE');
  expect(expectJson.entries?.['desktop/DESKTOP-SIDE-HIDE']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-side-hide-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.check').length).toBe(23);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
