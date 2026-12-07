import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { DurablePressureSimulation, type CostEvidence, type ObservedInput } from './vm-pressure-durable-simulation.js';

const time = Date.parse('2026-11-28T00:00:00Z');
const base: ObservedInput = { nowMs: time, pregateWaitMinutes: 15, landingQueue: 0, idleHands: 0, freeGateSlots: 1, spendMaxAgeMs: 300_000, hostPriority: ['aws1', 'aws2', 'gcp1'], stopped: ['aws1'], hourlyUsd: { aws1: 1 } };
const evidence: CostEvidence = { approval: { id: 'approved-1', dayUtc: '2026-11-28', capUsd: 10 }, spend: { source: 'complete-billing', includesStoppedVms: true, dayUtc: '2026-11-28', asOfMs: time, totalUsd: 3 } }; // 출처: #40724 simulation fixture — arbitrary approval, not an operational budget
function temp() { const dir = mkdtempSync(join(tmpdir(), 'vm-pressure-sim-')); return { dir, path: join(dir, 'state.sqlite') }; }

describe('durable pressure simulation (never starts real VMs)', () => {
  test('persists two ledger rows across restart, with board evidence', () => {
    const t = temp();
    try {
      let sim = new DurablePressureSimulation(t.path);
      let state = sim.poll(base, evidence);
      expect(state.ledger.map(x => x.action)).toEqual(['start']);
      expect(sim.board(state)).toContain('aws1 · pregate wait 15 min · $1.00/h');
      sim.close(); sim = new DurablePressureSimulation(t.path);
      state = sim.poll({ ...base, nowMs: time + 120_000 }, evidence);
      expect(state.ledger).toHaveLength(1);
      sim.poll({ ...base, nowMs: time + 180_000, pregateWaitMinutes: 0 }, evidence);
      state = sim.poll({ ...base, nowMs: time + 1_980_000, pregateWaitMinutes: 0 }, evidence);
      expect(state.ledger.map(x => x.action)).toEqual(['start', 'stop']);
      expect(sim.board(state)).toContain('stopped');
      expect(sim.board(state)).toContain('$0.55');
      sim.close();
    } finally { rmSync(t.dir, { recursive: true, force: true }); }
  });
  test('missing, stale, wrong-day, or over-cap evidence hands off without starting', () => {
    for (const ev of [{}, { ...evidence, approval: undefined }, { ...evidence, spend: undefined }, { ...evidence, spend: { ...evidence.spend!, includesStoppedVms: false } }, { ...evidence, spend: { ...evidence.spend!, includesStoppedVms: undefined } }, { ...evidence, spend: { ...evidence.spend!, asOfMs: time - 300_001 } }, { ...evidence, spend: { ...evidence.spend!, dayUtc: '2026-11-27' } }, { ...evidence, spend: { ...evidence.spend!, totalUsd: 9 } }]) {
      const sim = new DurablePressureSimulation(':memory:');
      const state = sim.poll(base, ev);
      expect(state.ledger).toEqual([]); expect(state.handoff).toContain('RES'); sim.close();
    }
  });
  test('parallel independent processes commit one start', async () => {
    const t = temp();
    try {
      // Initialize schema before spawning independent writers to isolate concurrent ticks.
      new DurablePressureSimulation(t.path).close();
      const script = `import { DurablePressureSimulation } from ${JSON.stringify(import.meta.dir + '/vm-pressure-durable-simulation.ts')}; const s=new DurablePressureSimulation(process.argv[1]); s.poll(${JSON.stringify(base)},${JSON.stringify(evidence)}); s.close();`;
      const workers = Array.from({ length: 8 }, () => Bun.spawn([process.execPath, '-e', script, t.path], { stdout: 'pipe', stderr: 'pipe' }));
      for (const worker of workers) { const stderr = await new Response(worker.stderr).text(); expect([await worker.exited, stderr]).toEqual([0, '']); }
      const sim = new DurablePressureSimulation(t.path);
      expect(sim.poll(base, evidence).ledger.map(x => x.action)).toEqual(['start']); sim.close();
    } finally { rmSync(t.dir, { recursive: true, force: true }); }
  });
  test('reservations survive stop and restart; stale billing cannot fund a second start', () => {
    const t = temp();
    try {
      const limited: CostEvidence = { ...evidence, approval: { ...evidence.approval!, capUsd: 5 } };
      let sim = new DurablePressureSimulation(t.path);
      expect(sim.poll(base, limited).running).toBeDefined();
      sim.poll({ ...base, nowMs: time + 1, pregateWaitMinutes: 0 }, limited);
      sim.poll({ ...base, nowMs: time + 1_800_001, pregateWaitMinutes: 0 }, limited);
      sim.close();
      sim = new DurablePressureSimulation(t.path);
      const later = time + 1_800_002;
      const refreshed = { ...limited, spend: { ...limited.spend!, asOfMs: later } };
      const denied = sim.poll({ ...base, nowMs: later }, refreshed);
      expect(denied.running).toBeUndefined();
      expect(denied.ledger.map(x => x.action)).toEqual(['start', 'stop']);
      expect(denied.handoff).toContain('RES');
      sim.close();
    } finally { rmSync(t.dir, { recursive: true, force: true }); }
  });
  test('billing high-water and conservative cent rounding fail closed', () => {
    const sim = new DurablePressureSimulation(':memory:');
    const cap = { ...evidence, approval: { ...evidence.approval!, capUsd: 5 } };
    sim.poll({ ...base, pregateWaitMinutes: 0 }, { ...cap, spend: { ...cap.spend!, totalUsd: 4 } });
    expect(sim.poll(base, { ...cap, spend: { ...cap.spend!, totalUsd: 0 } }).running).toBeUndefined();
    sim.close();
    const rounding = new DurablePressureSimulation(':memory:');
    const state = rounding.poll({ ...base, hourlyUsd: { aws1: 0.501 } }, { ...cap, spend: { ...cap.spend!, totalUsd: 3.99 } });
    expect(state.running).toBeUndefined(); expect(state.handoff).toContain('RES'); rounding.close();
  });
  test('running reservation carries into next UTC day even without evidence', () => {
    const sim = new DurablePressureSimulation(':memory:');
    const end = time + 86_400_000 - 1;
    sim.poll({ ...base, nowMs: end }, { ...evidence, spend: { ...evidence.spend!, asOfMs: end } });
    sim.poll({ ...base, nowMs: end + 1, pregateWaitMinutes: 0 }, {});
    const later = end + 1_800_002;
    const nextDay: CostEvidence = { approval: { id: 'next', dayUtc: '2026-11-29', capUsd: 2 }, spend: { source: 'billing', dayUtc: '2026-11-29', asOfMs: later, totalUsd: 0, includesStoppedVms: true } };
    sim.poll({ ...base, nowMs: later, pregateWaitMinutes: 0 }, nextDay);
    expect(sim.poll({ ...base, nowMs: later }, nextDay).running).toBeUndefined();
    sim.close();
  });
  test('malformed evidence and unsafe amounts do not start', () => {
    for (const ev of [
      { ...evidence, approval: { ...evidence.approval!, id: 42 } },
      { ...evidence, spend: { ...evidence.spend!, source: null } },
      { ...evidence, approval: { ...evidence.approval!, capUsd: Number.MAX_VALUE } },
    ]) {
      const sim = new DurablePressureSimulation(':memory:');
      expect(sim.poll(base, ev as unknown as CostEvidence).running).toBeUndefined(); sim.close();
    }
    const sim = new DurablePressureSimulation(':memory:');
    expect(() => sim.poll({ ...base, nowMs: Infinity }, evidence)).toThrow('invalid clock'); sim.close();
  });
  test('corruption and clock regression fail closed instead of resetting', () => {
    const t = temp();
    try {
      const sim = new DurablePressureSimulation(t.path); sim.poll(base, evidence);
      expect(() => sim.poll({ ...base, nowMs: time - 1 }, evidence)).toThrow(); sim.close();
      const db = new Database(t.path); db.exec("UPDATE simulation SET state='not-json'"); db.close();
      const resumed = new DurablePressureSimulation(t.path); expect(() => resumed.poll(base, evidence)).toThrow(); resumed.close();
    } finally { rmSync(t.dir, { recursive: true, force: true }); }
  });
});
