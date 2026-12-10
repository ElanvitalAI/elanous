import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runBrowserExtVaultBoundary, simWorldScenarios } from './browser-ext-vault-boundary.js';

function makeContext(prefix: string) {
  const universeRoot = mkdtempSync(join(tmpdir(), prefix));
  const events: string[] = [];
  const ctx = {
    universeRoot,
    recorder: { event: (name: string) => { events.push(name); } },
  } as unknown as SimWorldScenarioContext;
  return { universeRoot, events, ctx };
}

test('BROWSER-EXT-VAULT-BOUNDARY is registered in elan and proves consent + secret-safe outputs', async () => {
  const pack = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(({ id }) => id === 'BROWSER-EXT-VAULT-BOUNDARY')).toBe(true);

  const { universeRoot, events, ctx } = makeContext('vault-boundary-');
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      'vault.consent-prompted',
      'vault.consent-denied',
      'vault.consent-prompted',
      'vault.fill-executed',
      'vault.consent-prompted',
      'vault.site-scope-verified',
      'vault.outputs-clean',
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);

for (const [method, secret] of [
  ['warn', 'synth-alpha-user-3189'],
  ['error', 'synth-alpha-pass-7246!'],
] as const) {
  test(`detects ${method} output containing a credential and restores console`, async () => {
    const { universeRoot, ctx } = makeContext('vault-log-');
    const originalFetch = globalThis.fetch;
    const originalConsole = console[method];
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/v1/companion/fill')) console[method]('runtime diagnostic %s', secret);
      return originalFetch(input, init);
    }) as typeof fetch;
    try {
      expect(await runBrowserExtVaultBoundary(ctx)).toEqual({
        ok: false,
        reason: 'credential appeared in output',
        diff: 'credential boundary violated',
      });
      expect(console[method]).toBe(originalConsole);
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 30000);
}
