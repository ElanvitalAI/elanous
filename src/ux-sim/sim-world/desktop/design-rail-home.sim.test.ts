import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './design-rail-home.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('DESIGN-RAIL-HOME sim scene runs green over three seeds and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/design-rail-home.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/design-rail-home.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: DESIGN-RAIL-HOME');
  expect(expectJson.entries?.['desktop/DESIGN-RAIL-HOME']?.expect).toBe('green');
  for (const seed of [1, 7, 42]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'design-rail-home-'));
    const events: Array<{ name: string; data: Record<string, unknown> }> = [];
    try {
      const outcome = await simWorldScenarios[0]!.run({ seed, universeRoot, recorder: { event: (name: string, data: Record<string, unknown>) => events.push({ name, data }) } } as never);
      if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
      expect(outcome).toEqual({ ok: true });
      // 6 rail/page checks + 7 per seed × 3 + new canvas + offline + 2 Check-tab checks
      expect(events.filter((e) => e.name === 'design.rail-home.check').length).toBe(31);
      expect(events.find((e) => e.name === 'design.rail-home.observed')?.data).toMatchObject({ seeds: 3, seedsGreen: 3, failed: 0 });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
});
