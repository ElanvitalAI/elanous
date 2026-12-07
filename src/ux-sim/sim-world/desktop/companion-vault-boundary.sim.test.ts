import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack } from '../kernel.js';
import { runVaultBoundary, simWorldScenarios, type VaultBoundaryContext } from './companion-vault-boundary.js';

test('the vault-boundary scene exercises the real companion fill and snapshot tools', async () => {
  const [scenario] = simWorldScenarios;
  const pack = loadSimWorldPack('desktop', join(import.meta.dir, '../../worlds'));
  expect(pack.scenarios.some(({ id }) => id === scenario!.id)).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'companion-vault-boundary-'));
  const events: string[] = [];
  const context: VaultBoundaryContext = {
    universeRoot,
    recorder: { event: (name) => { events.push(name); } },
  };
  try {
    expect(await runVaultBoundary(context)).toEqual({ ok: true });
    expect(events).toEqual([
      'vault.consent-requested', 'vault.fill-verified', 'vault.fill-verified',
      'vault.consent-requested', 'vault.denial-verified', 'vault.outputs-verified',
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
