import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './booth-studio-m1.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('BOOTH-STUDIO-M1 sim scene runs green and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/booth-studio-m1.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/booth-studio-m1.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: BOOTH-STUDIO-M1');
  expect(expectJson.entries?.['desktop/BOOTH-STUDIO-M1']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'booth-studio-m1-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.check').length).toBe(11);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
