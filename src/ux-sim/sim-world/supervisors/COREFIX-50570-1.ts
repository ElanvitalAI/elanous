import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { fleetMissionRoom, ledgerInflight, liveFleetSlots, liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { queueSignals } from '../../../kit/stage-slots/queues.js';
import type { SimWorldScenario } from '../types.js';

const host = (name: string, now: number): HostFact => {
  const gate = liveReadinessGate(now);
  const readiness = { verdict: 'ready' as const, at: new Date(now).toISOString(), failed: [],
    passed: ['repo_fresh', 'disk', ...gate.contract!.checks.keys()], repoLagH: 0 };
  return {
    host: name, roles: ['hand'], health: 'healthy', paid: false, paidApproved: false,
    hq: false, priority: 1, note: null, source: 'ledger',
    ncpu: 16, load1: 0, memAvailGb: 64, diskFreeMb: 100_000,
    loadAt: new Date(now).toISOString(), readiness, capability: healMeasurements(readiness, {}),
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50570-1',
  title: 'Adopted unended fleet batches count in queueSignals running and ledgerRunningGoals',
  async run({ universeRoot, recorder }) {
    mkdirSync(universeRoot, { recursive: true });
    const root = mkdtempSync(join(universeRoot, 'cf1-'));
    try {
      const now = Date.parse('2026-12-23T05:00:00Z');
      const at = new Date(now - 60_000).toISOString();
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        goals: { g3: { id: 'g3', status: 'verified', at } },
        batches: {
          b1: {
            id: 'b1', state: 'placed', host: 'h1', goals: ['g1', 'g2'], at,
            adopted: { cell: 'C1', branch: 'b1', checkout: '/tmp/c1', base: 'origin/main', seat: 'OP' },
          },
          b2: {
            id: 'b2', state: 'placed', host: 'h1', goals: ['g0'], at,
            adopted: { cell: 'C0', branch: 'b0', checkout: '/tmp/c0', base: 'origin/main', seat: 'OP', endedAt: at },
          },
        },
      }));
      const policy = liveStageSlotsPolicy();
      const sig = queueSignals(root, now, policy, null).find(s => s.stage === 'fleet-impl');
      assert.equal(sig?.running, 2, 'adopted batch without endedAt must count in running');
      const facts = [host('h1', now), host('h2', now)];
      const h1Free = fleetMissionRoom([facts[0]!], now, ledgerInflight(root)) - 2;
      const h2Free = fleetMissionRoom([facts[1]!], now, new Map());
      const slots = liveFleetSlots({ now, stateRoot: root, facts });
      assert.equal(slots.cap, Math.min(policy.stages['fleet-impl']!.ceiling, 2 + Math.max(0, h1Free) + h2Free));
      recorder.event('corefix.50570.1', { running: sig?.running, cap: slots.cap });
      return { ok: true as const };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
