import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeInvestLedgerAdapt, simWorldScenarios } from './elan-organ-invest-ledger-adapt.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('ELAN-ORGAN-INVEST-LEDGER-ADAPT-1 records the origin/main YAML boundary through simCli', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'invest-ledger-adapt-'));
  tempDirs.push(configDir);
  const obs = await probeInvestLedgerAdapt(configDir);

  expect(obs.inputFailures.readError).toContain('EISDIR');
  expect(obs.inputFailures.emptyErrors).not.toEqual([]);
  expect(obs.declaredOrganLoaded).toBe(true);
  expect(obs.declaredCliExitCode).toBe(0);
  expect(obs.outOfCondition.unknownOrganRefused).toBe(true);
  expect(obs.outOfCondition.unknownOrganExitCode).not.toBe(0);
  expect(obs.loadedNames.includes('dev-mission')).toBe(true);
  expect(obs.loadedNames.includes('invest')).toBe(obs.investLoaded);

  // Print the actual observation rather than silently passing a RED baseline.
  console.log('invest-ledger-baseline', JSON.stringify(obs));

  if (obs.contractGreen) {
    expect(obs.verdict).toBe('GREEN');
    expect(obs.yamlPresent).toBe(true);
    expect(obs.investLoaded).toBe(true);
    expect(obs.investCliExitCode).toBe(0);
  } else {
    expect(obs.verdict).toBe('RED');
    expect(obs.yamlPresent).toBe(false);
    expect(obs.investLoaded).toBe(false);
    expect(obs.investCliExitCode).toBe(1);
    expect(obs.investCliStderr).toContain('no organ invest');
  }

  const events: Array<{ name: string }> = [];
  const scene = simWorldScenarios.find(row => row.id === 'ELAN-ORGAN-INVEST-LEDGER-ADAPT');
  expect(scene).toBeDefined();
  const outcome = await scene!.run({
    world: 'supervisors',
    scenarioId: 'ELAN-ORGAN-INVEST-LEDGER-ADAPT',
    seed: 1,
    engine: 'legacy',
    universeRoot: configDir,
    random: () => 0.5,
    device: () => { throw new Error('no devices'); },
    recorder: { event: (name: string) => events.push({ name }) } as never,
    readProduct: () => { throw new Error('Unexpected product read'); },
  });
  expect(events.map(row => row.name)).toEqual(['elan-organ-invest-ledger-adapt.baseline']);
  if (obs.contractGreen) {
    expect(outcome.ok).toBe(true);
  } else {
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe('baseline-red');
      expect(outcome.diff).toContain('verdict=RED');
      expect(outcome.diff).toContain('yaml=false');
      expect(outcome.diff).toContain('outside=true');
    }
  }
}, 120_000);
