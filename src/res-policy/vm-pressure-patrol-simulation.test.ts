import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimulatedPressurePatrol } from './vm-pressure-patrol-simulation.js';
import { DurablePressureSimulation } from './vm-pressure-durable-simulation.js';
import type { PatrolRunDeps } from './patrol-run.js';

describe('isolated patrol simulation bridge', () => {
  test('real patrol snapshot drives durable simulation; no live side effects', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vm-patrol-bridge-'));
    const db = new DurablePressureSimulation(join(root, 'simulation.sqlite'));
    try {
      let now = Date.parse('2026-11-25T10:00:00Z');
      let effects = 0;
      const deps: PatrolRunDeps = {
        now: () => new Date(now), config: () => ({ mode: 'live', dormant: false, vmStartCommand: 'fake-start {host}' }),
        ledger: () => [], processTable: () => [], localHost: () => 'mshq', inflightDir: () => join(root, 'inflight'), alive: () => false,
        cloud: async () => [{ id: 'fake-aws1', name: 'aws1', state: 'stopped', protected: null }], credentials: async () => [],
        statePath: () => join(root, 'patrol.json'), applyReap: async () => { effects++; throw new Error('live reap'); },
        runVmCommand: () => { effects++; throw new Error('live VM'); }, recordDecision: () => { effects++; }, postCard: () => { effects++; }, releaseSchedules: () => [],
      };
      const signals = { pregateWaitMinutes: 11, landingQueue: 0, idleHands: 0, freeGateSlots: 1, spendMaxAgeMs: 300_000, hostPriority: ['aws1'], hourlyUsd: { aws1: 1 } };
      const evidence = () => ({ approval: { id: 'fixture', dayUtc: '2026-11-25', capUsd: 10 }, spend: { source: 'fixture', dayUtc: '2026-11-25', asOfMs: now, totalUsd: 0, includesStoppedVms: true } }); // 출처: #40724 simulation fixture — arbitrary approval, not an operational budget
      const first = await runSimulatedPressurePatrol(deps, db, signals, evidence());
      expect(first.simulation.running?.host).toBe('aws1');
      const repeated = await runSimulatedPressurePatrol(deps, db, signals, evidence());
      expect(repeated.simulation.ledger.filter(e => e.action === 'start')).toHaveLength(1);
      const clear = { ...signals, pregateWaitMinutes: 0 };
      await runSimulatedPressurePatrol(deps, db, clear, evidence());
      now += 30 * 60_000;
      const stopped = await runSimulatedPressurePatrol(deps, db, clear, evidence());
      expect(stopped.simulation.ledger.map(e => e.action)).toEqual(['start', 'stop']);
      expect(effects).toBe(0);
    } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
  });
});
