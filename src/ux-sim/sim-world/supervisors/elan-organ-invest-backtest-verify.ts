import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { executeAggressiveFund } from '../../../domains/backtest-execute.js';
import { evaluateGate, isPaperEligible } from '../../../domains/backtest-gate.js';
import { computeOOSChecks, gateConfidence, summarizeOOS, type PaperFillRow } from '../../../domains/backtest-oos.js';
import type { ExperimentResult } from '../../../domains/backtest-store.js';
import { DEFAULT_MANDATE } from '../../../domains/trade-mandate.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const INVEST_ORGAN_YAML = join(REPO_ROOT, 'graphs/loop-agents/_organs/invest/organ.yaml');

export interface InvestBacktestVerifyObservation {
  readonly investOrganExitCode: number;
  readonly investOrganStderr: string;
  readonly allOrgansExitCode: number;
  readonly investOrganDeclared: boolean;
  readonly declaredOrganCount: number;
  readonly hasInvestVerifyEntrypoint: boolean;
  readonly c1Primitives: {
    readonly confirmedVerdict: string;
    readonly paperEligible: boolean;
    readonly oosIc: number;
    readonly oosConfidence: string;
    readonly liveExecuteAction: string;
    readonly liveExecuteOrders: number;
  };
  readonly e1OutOfCondition: {
    readonly rejectedVerdict: string;
    readonly rejectedPaperEligible: boolean;
    readonly unknownOrganRefused: boolean;
  };
  readonly missingPaths: readonly string[];
  readonly deferredReason: string;
}

export async function probeInvestBacktestVerify(
  configDir: string,
  params: {
    readonly confirmedSample: ExperimentResult;
    readonly rejectedSample: ExperimentResult;
    readonly oosFills: readonly PaperFillRow[];
    readonly forwardClose: number;
  },
): Promise<InvestBacktestVerifyObservation> {
  const missingOrganCli = await simCli(
    ['--config-dir', configDir, 'elan', 'organs', '--organ', 'invest', '--json'],
    {
      mode: 'spawn',
      stateRoot: configDir,
      configRoot: configDir,
      allowPaths: [['elan', 'organs']],
      timeoutMs: 30_000, // 출처: simCli default spawn timeout for isolated CLI verification
    },
  );
  const allOrgansCli = await simCli(
    ['--config-dir', configDir, 'elan', 'organs', '--json'],
    {
      mode: 'spawn',
      stateRoot: configDir,
      configRoot: configDir,
      allowPaths: [['elan', 'organs']],
      timeoutMs: 30_000, // 출처: simCli default spawn timeout for isolated CLI verification
    },
  );

  const declaredOrgans = allOrgansCli.exitCode === 0
    ? (JSON.parse(allOrgansCli.stdout.trim() || '[]') as Array<{ name?: string }>)
    : [];
  const investOrganDeclared = existsSync(INVEST_ORGAN_YAML)
    && declaredOrgans.some(row => row.name === 'invest');

  const confirmedGate = evaluateGate(params.confirmedSample);
  const rejectedGate = evaluateGate(params.rejectedSample);
  const oosChecks = computeOOSChecks([...params.oosFills], 5, () => params.forwardClose);
  const oosSummary = summarizeOOS(oosChecks);
  const confidence = gateConfidence(oosSummary);

  const liveGuard = await executeAggressiveFund(DEFAULT_MANDATE, {
    enabled: false,
    loadPromoted: () => [],
    readPositions: async () => [],
    priceOf: async () => 100,
  });

  const missingPaths = investOrganDeclared
    ? []
    : [
        'graphs/loop-agents/_organs/invest/organ.yaml (invest organ declaration deferred until Stage 5)',
        'ELAN-ORGAN-INVEST verify verb binding (backtest + runtime lookahead guard + OOS IC + HITL gate)',
      ];

  return {
    investOrganExitCode: missingOrganCli.exitCode,
    investOrganStderr: missingOrganCli.stderr.trim(),
    allOrgansExitCode: allOrgansCli.exitCode,
    investOrganDeclared,
    declaredOrganCount: declaredOrgans.length,
    hasInvestVerifyEntrypoint: investOrganDeclared,
    c1Primitives: {
      confirmedVerdict: confirmedGate.verdict,
      paperEligible: isPaperEligible(confirmedGate),
      oosIc: oosSummary.ic,
      oosConfidence: confidence.level,
      liveExecuteAction: liveGuard.action,
      liveExecuteOrders: liveGuard.orders,
    },
    e1OutOfCondition: {
      rejectedVerdict: rejectedGate.verdict,
      rejectedPaperEligible: isPaperEligible(rejectedGate),
      unknownOrganRefused: missingOrganCli.exitCode !== 0 && missingOrganCli.stderr.includes('no organ invest'),
    },
    missingPaths,
    deferredReason: 'docs/conductor/ELAN-ORGANS-PLAN.md §5: Stage 5 (ELAN-ORGAN-INVEST-BACKTEST-VERIFY) implementation is deferred until stock project resumes.',
  };
}

export function investVerifyContractGreen(obs: InvestBacktestVerifyObservation): boolean {
  return obs.investOrganDeclared
    && obs.hasInvestVerifyEntrypoint
    && obs.missingPaths.length === 0
    && obs.c1Primitives.paperEligible
    && obs.c1Primitives.liveExecuteAction === 'disarmed'
    && obs.c1Primitives.liveExecuteOrders === 0;
}

const DEFAULT_CONFIRMED_SAMPLE: ExperimentResult = {
  expId: 'exp:momentum-ts:2026-12-10:c1',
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
};

const DEFAULT_REJECTED_SAMPLE: ExperimentResult = {
  ...DEFAULT_CONFIRMED_SAMPLE,
  expId: 'exp:momentum-ts:2026-12-10:e1',
  pbo: 0.25,
  verdict: 'REJECTED',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-INVEST-BACKTEST-VERIFY',
  title: 'Invest organ backtest-verify probe keeps Stage 5 deferral honest on origin/main',
  async run(ctx) {
    const obs = await probeInvestBacktestVerify(ctx.universeRoot, {
      confirmedSample: DEFAULT_CONFIRMED_SAMPLE,
      rejectedSample: DEFAULT_REJECTED_SAMPLE,
      oosFills: [
        { expId: 'exp:momentum-ts:2026-12-10:c1', fromDate: '2026-12-01', symbol: 'AAA', pDecision: 100 },
        { expId: 'exp:momentum-ts:2026-12-10:c1', fromDate: '2026-12-02', symbol: 'BBB', pDecision: 100 },
      ],
      forwardClose: 105,
    });
    ctx.recorder.event('elan-organ-invest-backtest-verify.probe', { ...obs });
    if (investVerifyContractGreen(obs)) return { ok: true };
    return {
      ok: false,
      reason: 'baseline-red',
      diff: `investOrganDeclared=${obs.investOrganDeclared}; missing=${obs.missingPaths.join(' | ')}; liveAction=${obs.c1Primitives.liveExecuteAction}`,
    };
  },
}];
