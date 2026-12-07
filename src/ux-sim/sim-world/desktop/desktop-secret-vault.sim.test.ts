import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-secret-vault.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('DESKTOP-SECRET-VAULT sim scene runs green and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/desktop-secret-vault.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/desktop-secret-vault.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: DESKTOP-SECRET-VAULT');
  expect(expectJson.entries?.['desktop/DESKTOP-SECRET-VAULT']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-secret-vault-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
    expect(events.some((e) => e.name === 'desktop.secret_vault.verified')).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
