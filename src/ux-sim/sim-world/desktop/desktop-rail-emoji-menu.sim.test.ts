import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-rail-emoji-menu.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('DESKTOP-RAIL-EMOJI-MENU sim scene runs green and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/desktop-rail-emoji-menu.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/desktop-rail-emoji-menu.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: DESKTOP-RAIL-EMOJI-MENU');
  expect(expectJson.entries?.['desktop/DESKTOP-RAIL-EMOJI-MENU']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-rail-emoji-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.check').length).toBe(9);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
