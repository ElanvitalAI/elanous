import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { executeAggressiveFund } from '../../../domains/backtest-execute.js';
import { runTradeHitl, type TradeIntent } from '../../../domains/trade-hitl.js';
import { DEFAULT_MANDATE } from '../../../domains/trade-mandate.js';
import { BUILTIN_JEV_SITES_FILE, jevSite, readJevSites } from '../../../kit/jev-decide/sites.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const INVEST_ORGAN_YAML = join(REPO_ROOT, 'graphs/loop-agents/_organs/invest/organ.yaml');

export interface InvestCaptainObservation {
  readonly investOrganExitCode: number;
  readonly investOrganStderr: string;
  readonly allOrgansExitCode: number;
  readonly investOrganDeclared: boolean;
  readonly declaredOrganCount: number;
  readonly hasInvestCaptainEntrypoint: boolean;
  readonly declaredInvestJevSite: boolean;
  readonly c1Primitives: {
    readonly hitlWithoutExecutorState: string;
    readonly hitlWithoutExecutorExecuted: boolean;
    readonly hitlWithoutExecutorApprovals: number;
    readonly liveMandateAction: string;
    readonly liveMandateOrders: number;
    readonly jevCaptainSiteDeclared: boolean;
  };
  readonly e1OutOfCondition: {
    readonly hitlDeniedState: string;
    readonly hitlDeniedExecuted: boolean;
    readonly hitlBlockedGateState: string;
    readonly hitlBlockedGateExecuted: boolean;
    readonly unknownOrganRefused: boolean;
    readonly unknownJevSiteFallback: boolean;
  };
  readonly missingPaths: readonly string[];
  readonly deferredReason: string;
}

const DEFAULT_INTENT: TradeIntent = {
  id: 'invest-captain:2026-12-10:c1',
  symbol: '005930',
  side: 'buy',
  qty: 1,
  reason: 'ELAN-ORGAN-INVEST-CAPTAIN probe',
  source: 'agent',
};

export async function probeInvestCaptain(
  configDir: string,
  intent: TradeIntent = DEFAULT_INTENT,
): Promise<InvestCaptainObservation> {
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

  const jevTable = readJevSites([BUILTIN_JEV_SITES_FILE]);
  const captainJev = jevSite('invest-captain', jevTable);

  // C1: Agent/auto HITL path omits executor -> refused even after 2 approvals; live mandate stays disarmed.
  const hitlWithoutExecutor = await runTradeHitl(intent, {
    verifyGate: async () => ({ gate: 'CLEARED' }),
    requestApproval: async () => ({ approved: true, channel: 'pushcut' }),
  });
  const liveMandate = await executeAggressiveFund(DEFAULT_MANDATE, {
    enabled: false,
    loadPromoted: () => [],
    readPositions: async () => [],
    priceOf: async () => 100,
  });

  // E1: Out-of-condition inputs preserve origin/main fail-closed behavior identically.
  let deniedExecutorCalled = false;
  const hitlDenied = await runTradeHitl(intent, {
    verifyGate: async () => ({ gate: 'CLEARED' }),
    requestApproval: async () => ({ approved: false, channel: 'pushcut' }),
    executor: async () => {
      deniedExecutorCalled = true;
      return { filled: true, detail: 'unexpected' };
    },
  });
  const hitlBlockedGate = await runTradeHitl(intent, {
    verifyGate: async () => ({ gate: 'BLOCKED', detail: 'market closed' }),
    requestApproval: async () => ({ approved: true, channel: 'pushcut' }),
    executor: async () => ({ filled: true, detail: 'unexpected' }),
  });

  const missingPaths = [
    ...(investOrganDeclared
      ? []
      : ['graphs/loop-agents/_organs/invest/organ.yaml (invest organ declaration deferred until Stage 5)']),
    ...(captainJev.declared
      ? []
      : ['graphs/policies/jev-sites.yaml#invest-captain (captain closed-choice Jev site deferred until Stage 5)']),
  ];

  return {
    investOrganExitCode: missingOrganCli.exitCode,
    investOrganStderr: missingOrganCli.stderr.trim(),
    allOrgansExitCode: allOrgansCli.exitCode,
    investOrganDeclared,
    declaredOrganCount: declaredOrgans.length,
    hasInvestCaptainEntrypoint: investOrganDeclared && captainJev.declared,
    declaredInvestJevSite: captainJev.declared,
    c1Primitives: {
      hitlWithoutExecutorState: hitlWithoutExecutor.state,
      hitlWithoutExecutorExecuted: hitlWithoutExecutor.executed,
      hitlWithoutExecutorApprovals: hitlWithoutExecutor.approvals.length,
      liveMandateAction: liveMandate.action,
      liveMandateOrders: liveMandate.orders,
      jevCaptainSiteDeclared: captainJev.declared,
    },
    e1OutOfCondition: {
      hitlDeniedState: hitlDenied.state,
      hitlDeniedExecuted: hitlDenied.executed || deniedExecutorCalled,
      hitlBlockedGateState: hitlBlockedGate.state,
      hitlBlockedGateExecuted: hitlBlockedGate.executed,
      unknownOrganRefused: missingOrganCli.exitCode !== 0 && missingOrganCli.stderr.includes('no organ invest'),
      unknownJevSiteFallback: !captainJev.declared && Object.keys(captainJev.questions).length === 0,
    },
    missingPaths,
    deferredReason: 'docs/conductor/ELAN-ORGANS-PLAN.md §5: Stage 5 (ELAN-ORGAN-INVEST-CAPTAIN) implementation is deferred until stock project resumes.',
  };
}

export function investCaptainContractGreen(obs: InvestCaptainObservation): boolean {
  return obs.investOrganDeclared
    && obs.hasInvestCaptainEntrypoint
    && obs.declaredInvestJevSite
    && obs.missingPaths.length === 0
    && obs.c1Primitives.hitlWithoutExecutorState === 'REJECTED'
    && obs.c1Primitives.hitlWithoutExecutorExecuted === false
    && obs.c1Primitives.liveMandateAction === 'disarmed'
    && obs.c1Primitives.liveMandateOrders === 0;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-INVEST-CAPTAIN',
  title: 'Invest organ captain probe keeps Stage 5 deferral honest on origin/main',
  async run(ctx) {
    const obs = await probeInvestCaptain(ctx.universeRoot);
    ctx.recorder.event('elan-organ-invest-captain.probe', { ...obs });
    if (investCaptainContractGreen(obs)) return { ok: true };
    return {
      ok: false,
      reason: 'baseline-red',
      diff: `investOrganDeclared=${obs.investOrganDeclared}; declaredInvestJevSite=${obs.declaredInvestJevSite}; missing=${obs.missingPaths.join(' | ')}`,
    };
  },
}];
