import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { investCaptainContractGreen, probeInvestCaptain, simWorldScenarios } from './elan-organ-invest-captain.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('ELAN-ORGAN-INVEST-CAPTAIN-1', () => {
  test('probes real simCli, Jev site lookup, and HITL trade boundary in isolated --config-dir, preserves E1 equivalence, and records baseline-red without faking deferred Stage 5', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'invest-captain-'));
    tempDirs.push(configDir);

    const obs = await probeInvestCaptain(configDir, {
      id: 'invest-captain:test:c1',
      symbol: '005930',
      side: 'buy',
      qty: 1,
      reason: 'test probe',
      source: 'agent',
    });

    // Real CLI boundary (simCli -> elan organs --organ invest): missing organ refused cleanly
    expect(obs.investOrganExitCode).toBe(1);
    expect(obs.investOrganStderr).toContain('no organ invest');
    expect(obs.allOrgansExitCode).toBe(0);
    expect(obs.investOrganDeclared).toBe(false);
    expect(obs.hasInvestCaptainEntrypoint).toBe(false);
    expect(obs.declaredInvestJevSite).toBe(false);
    expect(obs.missingPaths.length).toBe(2);

    // Real C1 HITL / disarmed mandate / Jev site primitives on origin/main
    expect(obs.c1Primitives).toEqual({
      hitlWithoutExecutorState: 'REJECTED',
      hitlWithoutExecutorExecuted: false,
      hitlWithoutExecutorApprovals: 2,
      liveMandateAction: 'disarmed',
      liveMandateOrders: 0,
      jevCaptainSiteDeclared: false,
    });

    // E1: out-of-condition inputs preserve main fail-closed behavior identically
    expect(obs.e1OutOfCondition).toEqual({
      hitlDeniedState: 'REJECTED',
      hitlDeniedExecuted: false,
      hitlBlockedGateState: 'REJECTED',
      hitlBlockedGateExecuted: false,
      unknownOrganRefused: true,
      unknownJevSiteFallback: true,
    });

    // Deferred Stage 5 organ entrypoint cannot be faked as green
    expect(investCaptainContractGreen(obs)).toBe(false);

    const events: Array<{ name: string; data: unknown }> = [];
    const scene = simWorldScenarios.find(row => row.id === 'ELAN-ORGAN-INVEST-CAPTAIN');
    expect(scene).toBeDefined();
    const outcome = await scene!.run({
      world: 'supervisors',
      scenarioId: 'ELAN-ORGAN-INVEST-CAPTAIN',
      seed: 1,
      engine: 'legacy',
      universeRoot: configDir,
      random: () => 0.5,
      device: () => {
        throw new Error('no devices');
      },
      recorder: {
        event: (name: string, data?: Readonly<Record<string, unknown>>) => events.push({ name, data }),
      } as never,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe('baseline-red');
      expect(outcome.diff).toContain('investOrganDeclared=false');
    }
    expect(events.length).toBe(1);
  }, 60_000);
});
