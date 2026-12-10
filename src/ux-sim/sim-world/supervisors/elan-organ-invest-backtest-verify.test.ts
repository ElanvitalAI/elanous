import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { investVerifyContractGreen, probeInvestBacktestVerify, simWorldScenarios } from './elan-organ-invest-backtest-verify.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('ELAN-ORGAN-INVEST-BACKTEST-VERIFY-1', () => {
  test('probes real simCli and backtest domain primitives in isolated --config-dir, preserves E1 equivalence, and records baseline-red without faking deferred Stage 5', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'invest-backtest-verify-'));
    tempDirs.push(configDir);

    const obs = await probeInvestBacktestVerify(configDir, {
      confirmedSample: {
        expId: 'exp:test:c1',
        ts: '2026-12-10T00:00:00.000Z',
        roi: 0.25,
        sharpe: 2.1,
        mdd: -0.05,
        calmar: 5.0,
        trades: 12,
        consistency: 1.4,
        subwindowPositive: 3,
        wfWinRate: 0.6,
        wfMeanSharpe: 1.8,
        cpcvPaths: 10,
        cpcvMeanSharpe: 1.7,
        cpcvPositivePct: 0.95,
        dsr: 1.2,
        pbo: 0.02,
        wrcPass: true,
        prebullRobust: true,
        slippageBps: 5,
        costAdjustedSharpe: 1.5,
        verdict: 'CONFIRMED',
      },
      rejectedSample: {
        expId: 'exp:test:e1',
        ts: '2026-12-10T00:00:00.000Z',
        roi: 0.25,
        sharpe: 2.1,
        mdd: -0.05,
        calmar: 5.0,
        trades: 12,
        consistency: 1.4,
        subwindowPositive: 3,
        wfWinRate: 0.6,
        wfMeanSharpe: 1.8,
        cpcvPaths: 10,
        cpcvMeanSharpe: 1.7,
        cpcvPositivePct: 0.95,
        dsr: 1.2,
        pbo: 0.25,
        wrcPass: true,
        prebullRobust: true,
        slippageBps: 5,
        costAdjustedSharpe: 1.5,
        verdict: 'REJECTED',
      },
      oosFills: [
        { expId: 'exp:test:c1', fromDate: '2026-12-01', symbol: 'AAA', pDecision: 100 },
        { expId: 'exp:test:c1', fromDate: '2026-12-02', symbol: 'BBB', pDecision: 100 },
      ],
      forwardClose: 105,
    });

    // Real CLI boundary (simCli -> elan organs --organ invest): missing organ refused cleanly
    expect(obs.investOrganExitCode).toBe(1);
    expect(obs.investOrganStderr).toContain('no organ invest');
    expect(obs.allOrgansExitCode).toBe(0);
    expect(obs.investOrganDeclared).toBe(false);
    expect(obs.hasInvestVerifyEntrypoint).toBe(false);
    expect(obs.missingPaths.length).toBe(2);

    // Real backtest/OOS/HITL primitives present in origin/main
    expect(obs.c1Primitives).toEqual({
      confirmedVerdict: 'CONFIRMED',
      paperEligible: true,
      oosIc: 1,
      oosConfidence: 'unknown',
      liveExecuteAction: 'disarmed',
      liveExecuteOrders: 0,
    });

    // E1: out-of-condition inputs preserve main behavior identically
    expect(obs.e1OutOfCondition).toEqual({
      rejectedVerdict: 'REJECTED',
      rejectedPaperEligible: false,
      unknownOrganRefused: true,
    });

    // Deferred Stage 5 organ entrypoint cannot be faked as green
    expect(investVerifyContractGreen(obs)).toBe(false);

    const events: Array<{ name: string; data: unknown }> = [];
    const scene = simWorldScenarios.find(row => row.id === 'ELAN-ORGAN-INVEST-BACKTEST-VERIFY');
    expect(scene).toBeDefined();
    const outcome = await scene!.run({
      world: 'supervisors',
      scenarioId: 'ELAN-ORGAN-INVEST-BACKTEST-VERIFY',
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
