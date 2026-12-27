import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './studio-from-the-market-rest-u1.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('STUDIO-FROM-THE-MARKET-REST-U1 sim scene runs green and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/studio-from-the-market-rest-u1.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/studio-from-the-market-rest-u1.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: STUDIO-FROM-THE-MARKET-REST-U1');
  expect(expectJson.entries?.['desktop/STUDIO-FROM-THE-MARKET-REST-U1']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'studio-from-the-market-rest-u1-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'studio.check').length).toBe(14);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
