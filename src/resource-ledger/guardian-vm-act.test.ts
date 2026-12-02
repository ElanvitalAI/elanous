import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CloudVmAdapter, CloudVmHost, CloudVmState } from '../release-loop/cloud-vm-adapter.js';
import {
  isShadowGateSatisfied,
  runGuardianVmActTick,
  type GuardianCostDecisionRaise,
  type GuardianResEscalationMail,
  type GuardianShadowGateStatus,
} from './guardian-vm-act.js';

const GREEN_SHADOW_GATE: GuardianShadowGateStatus = {
  matchedDays: 3,
  sampleCount: 40,
  agreementRate: 0.98,
  missedCount: 0,
};

function makeFakeAdapter(
  states: Record<CloudVmHost, CloudVmState>,
  opts: { failHost?: CloudVmHost } = {},
): { adapter: CloudVmAdapter; calls: Array<{ action: 'start' | 'stop'; host: CloudVmHost }> } {
  const calls: Array<{ action: 'start' | 'stop'; host: CloudVmHost }> = [];
  const adapter: CloudVmAdapter = {
    async start(host) {
      calls.push({ action: 'start', host });
      if (opts.failHost === host) throw new Error(`start failed for ${host}`);
      states[host] = 'running';
    },
    async stop(host) {
      calls.push({ action: 'stop', host });
      if (opts.failHost === host) throw new Error(`stop failed for ${host}`);
      states[host] = 'stopped';
    },
    async status(host) {
      return { host, state: states[host] };
    },
  };
  return { adapter, calls };
}

describe('GUARDIAN-VM-ACT (S3 direct VM start/stop under shadow gate, freeze phases, 1-per-tick, 2x RES escalation)', () => {
  test('synthetic night-low stops aws2 once with converge-receipt; re-running tick performs 0 actions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'guardian-vm-act-'));
    const ledgerPath = join(dir, 'converge-receipts.jsonl');
    const states: Record<CloudVmHost, CloudVmState> = {
      aws1: 'stopped',
      aws2: 'running',
      aws3: 'stopped',
      gcp2: 'stopped',
    };
    const { adapter, calls } = makeFakeAdapter(states);
    try {
      const counts = new Map<string, number>();
      const first = await runGuardianVmActTick({
        tickId: 'night-1',
        now: new Date('2026-12-02T03:00:00.000Z'),
        phase: 'night-low',
        shadowGate: GREEN_SHADOW_GATE,
        desired: [{ host: 'aws2', desiredState: 'stopped', paid: true }],
        observed: [{ host: 'aws2', state: states.aws2 }],
        adapter,
        unconvergedCounts: counts,
        ledgerPath,
      });

      expect(first.kind).toBe('converge-receipt');
      expect(first.actionsTaken).toEqual([{ host: 'aws2', action: 'stop', outcome: 'applied' }]);
      expect(calls).toEqual([{ action: 'stop', host: 'aws2' }]);
      expect(states.aws2).toBe('stopped');

      const second = await runGuardianVmActTick({
        tickId: 'night-2',
        now: new Date('2026-12-02T03:05:00.000Z'),
        phase: 'night-low',
        shadowGate: GREEN_SHADOW_GATE,
        desired: [{ host: 'aws2', desiredState: 'stopped', paid: true }],
        observed: [{ host: 'aws2', state: states.aws2 }],
        adapter,
        unconvergedCounts: counts,
        ledgerPath,
      });

      expect(second.actionsTaken).toHaveLength(0);
      expect(second.skippedReason).toBe('already-converged');
      expect(calls).toHaveLength(1);
      expect(counts.size).toBe(0);

      const lines = readFileSync(ledgerPath, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('synthetic gate-window freeze phase records diffs only and performs 0 VM actions', async () => {
    const states: Record<CloudVmHost, CloudVmState> = {
      aws1: 'stopped',
      aws2: 'running',
      aws3: 'stopped',
      gcp2: 'stopped',
    };
    const { adapter, calls } = makeFakeAdapter(states);

    const receipt = await runGuardianVmActTick({
      tickId: 'freeze-1',
      phase: 'gate-window',
      shadowGate: GREEN_SHADOW_GATE,
      desired: [{ host: 'aws2', desiredState: 'stopped', paid: true }],
      observed: [{ host: 'aws2', state: 'running' }],
      adapter,
    });

    expect(receipt.freezePhase).toBe(true);
    expect(receipt.diffs).toHaveLength(1);
    expect(receipt.actionsTaken).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(receipt.skippedReason).toBe('freeze-phase:gate-window');
  });

  test('executes at most one VM action per tick and blocks actions when shadow gate is unmet', async () => {
    const states: Record<CloudVmHost, CloudVmState> = {
      aws1: 'stopped',
      aws2: 'running',
      aws3: 'running',
      gcp2: 'stopped',
    };
    const { adapter, calls } = makeFakeAdapter(states);

    const blocked = await runGuardianVmActTick({
      tickId: 'shadow-unmet',
      phase: 'dev-normal',
      shadowGate: { matchedDays: 2, sampleCount: 20, agreementRate: 0.99, missedCount: 0 },
      desired: [{ host: 'aws2', desiredState: 'stopped' }],
      observed: [{ host: 'aws2', state: 'running' }],
      adapter,
    });
    expect(isShadowGateSatisfied({ matchedDays: 2, sampleCount: 20, agreementRate: 0.99, missedCount: 0 })).toBe(false);
    expect(blocked.actionsTaken).toHaveLength(0);
    expect(blocked.skippedReason).toBe('shadow-gate-unmet');

    const onePerTick = await runGuardianVmActTick({
      tickId: 'one-action',
      phase: 'dev-normal',
      shadowGate: GREEN_SHADOW_GATE,
      desired: [
        { host: 'aws2', desiredState: 'stopped' },
        { host: 'aws3', desiredState: 'stopped' },
      ],
      observed: [
        { host: 'aws2', state: 'running' },
        { host: 'aws3', state: 'running' },
      ],
      adapter,
    });
    expect(onePerTick.diffs).toHaveLength(2);
    expect(onePerTick.actionsTaken).toHaveLength(1);
    expect(calls).toEqual([{ action: 'stop', host: 'aws2' }]);
  });

  test('halts and notifies RES after 2 unconverged diffs, and raises CEO decision on over-cap paid VM start', async () => {
    const states: Record<CloudVmHost, CloudVmState> = {
      aws1: 'stopped',
      aws2: 'running',
      aws3: 'stopped',
      gcp2: 'stopped',
    };
    const { adapter, calls } = makeFakeAdapter(states, { failHost: 'aws2' });
    const counts = new Map<string, number>();
    const resMails: GuardianResEscalationMail[] = [];
    const decisions: GuardianCostDecisionRaise[] = [];

    await runGuardianVmActTick({
      tickId: 'unconv-1',
      phase: 'dev-normal',
      shadowGate: GREEN_SHADOW_GATE,
      desired: [{ host: 'aws2', desiredState: 'stopped' }],
      observed: [{ host: 'aws2', state: 'running' }],
      adapter,
      unconvergedCounts: counts,
      onResEscalate: (mail) => { resMails.push(mail); },
    });
    expect(resMails).toHaveLength(0);

    await runGuardianVmActTick({
      tickId: 'unconv-2',
      phase: 'dev-normal',
      shadowGate: GREEN_SHADOW_GATE,
      desired: [{ host: 'aws2', desiredState: 'stopped' }],
      observed: [{ host: 'aws2', state: 'running' }],
      adapter,
      unconvergedCounts: counts,
      onResEscalate: (mail) => { resMails.push(mail); },
    });
    expect(resMails).toHaveLength(1);
    expect(resMails[0]?.to).toBe('RES');
    expect(resMails[0]?.subject).toContain('[수호자] 미수렴');

    const halted = await runGuardianVmActTick({
      tickId: 'unconv-3',
      phase: 'dev-normal',
      shadowGate: GREEN_SHADOW_GATE,
      desired: [{ host: 'aws2', desiredState: 'stopped' }],
      observed: [{ host: 'aws2', state: 'running' }],
      adapter,
      unconvergedCounts: counts,
      onResEscalate: (mail) => { resMails.push(mail); },
    });
    expect(halted.actionsTaken).toHaveLength(0);
    expect(calls).toHaveLength(2);

    const fifteenUsd = 15;
    const overCap = await runGuardianVmActTick({
      tickId: 'cost-cap-1',
      phase: 'dev-normal',
      shadowGate: GREEN_SHADOW_GATE,
      desired: [{ host: 'aws3', desiredState: 'running', paid: true, estimatedHourlyUsd: 8 }],
      observed: [{ host: 'aws3', state: 'stopped' }],
      adapter,
      currentHourlyUsd: 10,
      phaseHourlyCapUsd: fifteenUsd,
      onRaiseDecision: (d) => { decisions.push(d); },
    });
    expect(overCap.actionsTaken).toHaveLength(0);
    expect(overCap.skippedReason).toBe('cost-cap-exceeded');
    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.category).toBe('cost');
    expect(decisions[0]?.host).toBe('aws3');
  });
});
