import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import type { DecidedPodAccountPolicy } from '../../../kit/resource-facts/llm-decide.js';
import { zaiSettingsFromConfig } from '../../../llm/zai-coding-plan.js';
import { normalizeFallbackChain } from '../../../oauth/fallback-chain.js';
import {
  buildPodConfigSnapshot,
  verifyPodConfigSnapshotEnvelope,
} from '../../../task-orchestrator/surfaces/pod-config-snapshot.js';
import { buildUserConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CFG-DEFAULT-HARNESS-GATES-5',
  title: 'Pod snapshots carry local defaults and the host budget decision',
  async run(ctx) {
    const config = buildUserConfig(join(ctx.universeRoot, 'absent-config.json'));
    const account = `sim-account-${ctx.seed}`;
    const staleAccount = `sim-stale-${ctx.seed}`;
    const accountPolicy: DecidedPodAccountPolicy = {
      revision: `sim-policy-${ctx.seed}`,
      phase: 'normal',
      routeOrder: [account],
      rotateAtPercent: { [account]: 80, [staleAccount]: 0 },
      skipped: [staleAccount],
      creditAccounts: [],
      quotaPolicy: 'fallback',
    };
    ctx.recorder.event('pod-snapshot:budget-decision', { ...accountPolicy });

    const snapshot = buildPodConfigSnapshot({
      ...config,
      llm: {
        ...config.llm,
        codexAccountOrder: [staleAccount],
        codexCreditAccounts: [staleAccount],
        codexQuotaPolicy: 'credits',
      },
    }, {
      steps: normalizeFallbackChain(config.llm.fallbackChain, config.llm.provider).chain,
      overage: zaiSettingsFromConfig(config.llm).overage,
      worktreeAddTimeoutSec: config.harness?.worktreeAddTimeoutSec ?? 1200,
      accountPolicy,
    });

    const verification = verifyPodConfigSnapshotEnvelope(snapshot.envelopeJson, snapshot.configJson);
    const child = JSON.parse(snapshot.configJson);
    const actual = {
      exposeGate: child.harness?.exposeGate,
      timeout: child.harness?.worktreeAddTimeoutSec,
      overage: child.llm?.zaiCodingPlan?.overage,
      order: child.llm?.codexAccountOrder,
      thresholds: child.llm?.codexAccountRotationThresholdPercentByAccount,
      credits: child.llm?.codexCreditAccounts,
      quota: child.llm?.codexQuotaPolicy,
      quotaSource: snapshot.sources['llm.codexQuotaPolicy'],
      verified: verification.ok,
      policy: verification.policy,
    };
    const expected = {
      exposeGate: 'warn',
      timeout: 1200,
      overage: 'stop',
      order: [account],
      thresholds: { [account]: 80, [staleAccount]: 0 },
      credits: [],
      quota: 'fallback',
      quotaSource: 'host-resource-facts',
      verified: true,
      policy: { pack: 'llm-accounts', ...accountPolicy },
    };
    ctx.recorder.event('pod-snapshot:observed', actual);
    if (!isDeepStrictEqual(actual, expected)) {
      return {
        ok: false,
        reason: 'pod-snapshot-contract-mismatch',
        diff: `Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}`,
      };
    }
    return { ok: true };
  },
}];
