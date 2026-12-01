// SIM-WORLD supervisors · INFRA-GATE-POOL-ZERO-PRECHECK:
// Verifies live kubectl Pod count measurement on gate hosts refuses entry when 1 residual Pod remains even if podTarget=0,
// fails closed on probe error, allows entry at 0 active Pods, and persists all verdicts to the durable JSONL ledger.
import { join } from 'node:path';
import {
  checkGateHostPodPoolZero,
  loadGatePoolZeroPrecheckPolicy,
  readGatePoolZeroLedger,
} from '../../../../scripts/release-loop/gate-batch-safe.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadGatePoolZeroPrecheckPolicy();
  const ledgerPath = join(ctx.universeRoot, 'gate-pool-zero.jsonl');
  const nowMs = 1_800_000_000_000 + ctx.seed * 60_000;
  const gateHost = `gate-host-${ctx.seed}`;

  const denied = checkGateHostPodPoolZero({
    gateHost,
    declaredPodTarget: 0,
    nowMs,
    ledgerPath,
    policy,
    kubectl: () => ({
      status: 0,
      stderr: '',
      stdout: JSON.stringify({
        items: [
          {
            metadata: { name: `stray-pod-${ctx.seed}`, namespace: 'workers' },
            spec: { nodeName: gateHost },
            status: { phase: 'Running' },
          },
        ],
      }),
    }),
  });

  const probeErr = checkGateHostPodPoolZero({
    gateHost,
    declaredPodTarget: 0,
    nowMs: nowMs + 1_000,
    ledgerPath,
    policy,
    kubectl: () => ({ status: 1, stdout: '', stderr: 'apiserver unreachable' }),
  });

  const allowed = checkGateHostPodPoolZero({
    gateHost,
    declaredPodTarget: 0,
    nowMs: nowMs + 2_000,
    ledgerPath,
    policy,
    kubectl: () => ({
      status: 0,
      stderr: '',
      stdout: JSON.stringify({ items: [] }),
    }),
  });

  const ledger = readGatePoolZeroLedger(ledgerPath);
  const obs = {
    deniedStatus: `${denied.allowed}:${denied.reasonCode}:${denied.residualPodCount}`,
    probeErrStatus: `${probeErr.allowed}:${probeErr.reasonCode}:${String(probeErr.residualPodCount)}`,
    allowedStatus: `${allowed.allowed}:${allowed.reasonCode}:${allowed.residualPodCount}`,
    ledgerCodes: ledger.map((e) => e.reasonCode),
  };
  ctx.recorder.event('sup:infra-gate-pool-zero-precheck', obs);

  const want = {
    deniedStatus: 'false:residual_pods_detected:1',
    probeErrStatus: 'false:kubectl_probe_failed:null',
    allowedStatus: 'true:gate_pool_zero_verified:0',
    ledgerCodes: [
      'residual_pods_detected',
      'kubectl_probe_failed',
      'gate_pool_zero_verified',
    ],
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'infra-gate-pool-zero-precheck-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-INFRA-GATE-POOL-ZERO-PRECHECK',
    title:
      'Gate pool precheck rejects entry when 1 residual Pod exists despite podTarget=0, fails closed on probe errors, and logs reasons to the ledger',
    run: runScene,
  },
];
