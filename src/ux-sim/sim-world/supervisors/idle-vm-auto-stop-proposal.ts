// SIM-WORLD supervisors · IDLE-VM-AUTO-STOP-PROPOSAL:
// Verifies 30m idle detection, protected exclusion, OP-only approval gate, and stop+restart ledger.
import { join } from 'node:path';
import {
  applyOpStopDecision,
  loadIdleVmStopPolicy,
  proposeIdleVmStops,
  readVmLifecycleLedger,
  recordVmRestart,
} from '../../../resource-ledger/idle-vm-stop-proposal.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadIdleVmStopPolicy();
  const statePath = join(ctx.universeRoot, 'proposals.json');
  const restartLedgerPath = join(ctx.universeRoot, 'vm-lifecycle.jsonl');
  const nowMs = 1_800_000_000_000 + ctx.seed * 60_000;

  const out = proposeIdleVmStops(
    [
      {
        vmId: `vm-burst-${ctx.seed}`,
        role: 'worker',
        running: true,
        activeWorkCount: 0,
        continuousIdleMs: policy.idleThresholdMs + 120_000,
        rateUsdPerHour: 1.25,
      },
      {
        vmId: 'vm-protected-core',
        role: 'worker',
        running: true,
        activeWorkCount: 0,
        continuousIdleMs: policy.idleThresholdMs * 3,
      },
    ],
    ['vm-protected-core'],
    nowMs,
    { policy, statePath },
  );

  const prop = out.proposed[0];
  if (!prop) {
    return { ok: false, reason: 'missing-proposal', diff: JSON.stringify(out) };
  }

  let unauthorizedRejected = false;
  try {
    await applyOpStopDecision({
      statePath,
      restartLedgerPath,
      proposalId: prop.proposalId,
      decision: 'approve',
      actor: 'NON-OP',
      nowMs: nowMs + 1_000,
      stopVm: async () => {},
      policy,
    });
  } catch {
    unauthorizedRejected = true;
  }

  const stopped: string[] = [];
  await applyOpStopDecision({
    statePath,
    restartLedgerPath,
    proposalId: prop.proposalId,
    decision: 'approve',
    actor: 'OP',
    nowMs: nowMs + 2_000,
    stopVm: async (id) => {
      stopped.push(id);
    },
    policy,
  });

  recordVmRestart({
    restartLedgerPath,
    vmId: prop.vmId,
    proposalId: prop.proposalId,
    actor: 'RES',
    reason: 'queue_surge',
    nowMs: nowMs + 600_000,
    policy,
  });

  const ledger = readVmLifecycleLedger(restartLedgerPath);
  const obs = {
    proposedCount: out.proposed.length,
    protectedExcluded: out.excluded.some(
      (e) => e.vmId === 'vm-protected-core' && e.reason === 'protected_list',
    ),
    unauthorizedRejected,
    stoppedMatches: stopped.length === 1 && stopped[0] === prop.vmId,
    ledgerActions: ledger.map((e) => e.action),
  };
  ctx.recorder.event('sup:idle-vm-auto-stop-proposal', obs);

  const want = {
    proposedCount: 1,
    protectedExcluded: true,
    unauthorizedRejected: true,
    stoppedMatches: true,
    ledgerActions: ['stopped', 'restarted'],
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'idle-vm-auto-stop-proposal-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-IDLE-VM-AUTO-STOP-PROPOSAL',
    title:
      'Idle VM stop proposals skip protected VMs, enforce OP approval before stopping, and record stop and restart events to the durable ledger',
    run: runScene,
  },
];
