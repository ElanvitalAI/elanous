import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { prodInstanceRoot, resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-automations-logon.js';

function safeTmpBase(): string {
  return isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir();
}

test('WIN-AUTOMATIONS-LOGON scenes exercise real Windows logon install and platform dispatch without touching the operating ledger', async () => {
  const universeRoot = mkdtempSync(join(safeTmpBase(), 'win-automations-logon-world-'));
  const fakeHome = mkdtempSync(join(safeTmpBase(), 'win-automations-logon-home-'));
  const savedEnv = {
    HOME: process.env.HOME,
    ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
    ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE,
    ELANOUS_CONFIG_DIR: process.env.ELANOUS_CONFIG_DIR,
  };
  const homeSpy = spyOn(os, 'homedir').mockReturnValue(fakeHome);
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    process.env.HOME = fakeHome;
    delete process.env.ELANOUS_STATE_DIR;
    delete process.env.ELANOUS_STATE_DIR_SOURCE;
    delete process.env.ELANOUS_CONFIG_DIR;
    resetEffectiveInstanceRoot();

    const operatingLedger = resourceLedgerPath(prodInstanceRoot(fakeHome));
    expect(resourceLedgerPath()).toBe(operatingLedger);
    expect(existsSync(operatingLedger)).toBe(false);

    for (const scenario of simWorldScenarios) {
      const result = await scenario.run({
        world: 'desktop',
        scenarioId: scenario.id,
        engine: 'legacy',
        seed: 1,
        universeRoot: join(universeRoot, scenario.id),
        random: () => 0,
        device: () => { throw new Error('no device'); },
        readProduct: () => { throw new Error('Unexpected product read'); },
        recorder,
      });
      expect(result).toEqual({ ok: true });
    }
    expect(events).toEqual(['windows.logon.installed', 'windows.logon.edges']);
    expect(existsSync(operatingLedger)).toBe(false);
  } finally {
    homeSpy.mockRestore();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEffectiveInstanceRoot();
    rmSync(universeRoot, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
