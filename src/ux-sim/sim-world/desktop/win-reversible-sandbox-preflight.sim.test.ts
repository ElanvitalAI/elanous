import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './win-reversible-sandbox-preflight.js';
import { windowsSandboxConfig, runWindowsOfficeStep } from '../../../../apps/desktop/src/windows-office-job.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test.each([1, 2])(`${scene.id} seed %i`, async seed => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-office-'));
  try {
    const events: string[] = [];
    const result = await scene.run({ world: 'desktop', scenarioId: scene.id, seed, universeRoot, engine: 'legacy', random: () => 0,
      device() { throw Error('No live device'); },
      recorder: { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'] });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['office.preflight.result']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('Sandbox XML encodes folder data and never enables writable sharing', () => {
  const xml = windowsSandboxConfig('C:\\Input & fixtures');
  expect(xml).toContain('Input &amp; fixtures');
  expect(xml).toContain('<ReadOnly>true</ReadOnly>');
  expect(xml).toContain('<Networking>Disable</Networking>');
  for (const path of ['C:\\Input</HostFolder>', 'C:\\Input\nother', 'C:\\Input\\..\\Secrets', '\\\\server\\share']) {
    expect(() => windowsSandboxConfig(path)).toThrow();
  }
});

test('Unknown kinds fail closed before ledger or executor access', async () => {
  let touched = false;
  const c = await runWindowsOfficeStep({ id: 'fixture', kind: 'uncovered', inputHandle: 'fixture:bundle' }, {
    ledgerPath: 'unused', async executeReal() { touched = true; return true; },
  });
  expect(c.reason).toBe('unsupported-step');
  expect(touched).toBe(false);
});
