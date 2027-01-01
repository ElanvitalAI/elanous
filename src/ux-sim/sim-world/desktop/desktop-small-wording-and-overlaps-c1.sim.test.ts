import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-small-wording-and-overlaps-c1.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('DESKTOP-SMALL-WORDING-AND-OVERLAPS-C1 measures all eight Korean desktop areas', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/desktop-small-wording-and-overlaps-c1.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/desktop-small-wording-and-overlaps-c1.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: DESKTOP-SMALL-WORDING-AND-OVERLAPS-C1');
  expect(expectJson.entries?.['desktop/DESKTOP-SMALL-WORDING-AND-OVERLAPS-C1']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-small-wording-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    // source: #66325
    expect(events.filter((event) => event.name === 'desktop.check').length).toBe(8);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
