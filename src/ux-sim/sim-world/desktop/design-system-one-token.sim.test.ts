import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './design-system-one-token.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('DESIGN-SYSTEM-ONE-TOKEN sim scene runs green over three seeds and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/design-system-one-token.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/design-system-one-token.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: DESIGN-SYSTEM-ONE-TOKEN');
  expect(expectJson.entries?.['desktop/DESIGN-SYSTEM-ONE-TOKEN']?.expect).toBe('green');
  for (const seed of [1, 7, 42]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'design-one-token-'));
    const events: Array<{ name: string; data: Record<string, unknown> }> = [];
    try {
      const outcome = await simWorldScenarios[0]!.run({ seed, universeRoot, recorder: { event: (name: string, data: Record<string, unknown>) => events.push({ name, data }) } } as never);
      if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
      expect(outcome).toEqual({ ok: true });
      // 8 checks per seed × 3 seeds
      expect(events.filter((e) => e.name === 'design.one-token.check').length).toBe(24);
      const observed = events.find((e) => e.name === 'design.one-token.observed')?.data as { systems: string[]; failed: number };
      expect(observed.failed).toBe(0);
      expect(new Set(observed.systems).size).toBe(3); // 7919 is prime → three consecutive seeds pick three different systems
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
});
