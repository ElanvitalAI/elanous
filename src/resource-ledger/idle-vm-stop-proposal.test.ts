import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyOpStopDecision,
  loadIdleVmStopPolicy,
  proposeIdleVmStops,
  readVmLifecycleLedger,
  recordVmRestart,
  type VmActivityObservation,
} from './idle-vm-stop-proposal.js';

describe('IDLE-VM-AUTO-STOP-PROPOSAL', () => {
  test('loads declarative YAML policy with 30m threshold, OP approver, and protected roles', () => {
    const policy = loadIdleVmStopPolicy();
    expect(policy.cellId).toBe('IDLE-VM-AUTO-STOP-PROPOSAL');
    expect(policy.idleThresholdMs).toBe(1_800_000);
    expect(policy.approverSeat).toBe('OP');
    expect(policy.requireOpApproval).toBe(true);
    expect(policy.protectedRoles).toContain('hq');
  });

  test('proposes stops only for unprotected VMs idle >= 30m, enforces OP approval, and logs stop + restart', async () => {
    const policy = loadIdleVmStopPolicy();
    const dir = mkdtempSync(join(tmpdir(), 'idle-vm-stop-'));
    const statePath = join(dir, 'proposals.json');
    const restartLedgerPath = join(dir, 'vm-lifecycle.jsonl');
    const t0 = 1_795_000_000_000;

    const observations: VmActivityObservation[] = [
      {
        vmId: 'vm-idle-candidate',
        role: 'worker',
        running: true,
        activeWorkCount: 0,
        continuousIdleMs: policy.idleThresholdMs + 60_000,
        rateUsdPerHour: 1.5,
      },
      {
        vmId: 'vm-protected-name',
        role: 'worker',
        running: true,
        activeWorkCount: 0,
        continuousIdleMs: policy.idleThresholdMs * 2,
      },
      {
        vmId: 'vm-hq-role',
        role: 'hq',
        running: true,
        activeWorkCount: 0,
        continuousIdleMs: policy.idleThresholdMs * 2,
      },
      {
        vmId: 'vm-busy',
        role: 'worker',
        running: true,
        activeWorkCount: 2,
        continuousIdleMs: policy.idleThresholdMs * 2,
      },
      {
        vmId: 'vm-fresh-idle',
        role: 'worker',
        running: true,
        activeWorkCount: 0,
        continuousIdleMs: 300_000,
      },
    ];

    try {
      const out = proposeIdleVmStops(observations, ['vm-protected-name'], t0, {
        policy,
        statePath,
      });
      expect(out.proposed).toHaveLength(1);
      const prop = out.proposed[0]!;
      expect(prop.vmId).toBe('vm-idle-candidate');
      expect(prop.oneLinePrompt).toContain('OP approve:');
      expect(out.excluded.map((e) => `${e.vmId}:${e.reason}`)).toEqual([
        'vm-protected-name:protected_list',
        'vm-hq-role:protected_role',
        'vm-busy:active_work',
        'vm-fresh-idle:below_idle_threshold',
      ]);

      // Repeat within cooldown suppresses duplicate proposal.
      const dup = proposeIdleVmStops(observations, ['vm-protected-name'], t0 + 60_000, {
        policy,
        statePath,
      });
      expect(dup.proposed).toHaveLength(0);
      expect(dup.excluded).toContainEqual({ vmId: 'vm-idle-candidate', reason: 'cooldown_active' });

      // Non-OP actor cannot approve stop (fail-closed).
      const stoppedVms: string[] = [];
      await expect(
        applyOpStopDecision({
          statePath,
          restartLedgerPath,
          proposalId: prop.proposalId,
          decision: 'approve',
          actor: 'SEAT-ROGUE',
          nowMs: t0 + 120_000,
          stopVm: async (id) => {
            stoppedVms.push(id);
          },
          policy,
        }),
      ).rejects.toThrow('not authorized approver');
      expect(stoppedVms).toHaveLength(0);

      // OP approval executes stop and records to lifecycle ledger.
      const approved = await applyOpStopDecision({
        statePath,
        restartLedgerPath,
        proposalId: prop.proposalId,
        decision: 'approve',
        actor: 'OP',
        nowMs: t0 + 130_000,
        stopVm: async (id) => {
          stoppedVms.push(id);
        },
        policy,
      });
      expect(approved.status).toBe('stopped');
      expect(stoppedVms).toEqual(['vm-idle-candidate']);

      // Subsequent restart is automatically recorded in the same ledger.
      recordVmRestart({
        restartLedgerPath,
        vmId: 'vm-idle-candidate',
        proposalId: prop.proposalId,
        actor: 'RES',
        reason: 'burst_demand_returned',
        nowMs: t0 + 900_000,
        policy,
      });

      const ledger = readVmLifecycleLedger(restartLedgerPath);
      expect(ledger.map((e) => `${e.vmId}:${e.action}:${e.actor}`)).toEqual([
        'vm-idle-candidate:stopped:OP',
        'vm-idle-candidate:restarted:RES',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
