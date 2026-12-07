import { describe, expect, test } from 'bun:test';
import { FakeClock, FakePressureRuntime, FakeVmActuator } from '../../src/res-policy/vm-pressure-fake-runtime.js';
import { boardLine } from '../../src/res-policy/vm-pressure-simulation.js';
import type { CostEvidence } from '../../src/res-policy/vm-pressure-durable-simulation.js';

const time = Date.parse('2026-11-28T00:00:00Z');
const pressure = { pregateWaitMinutes: 15, landingQueue: 0, idleHands: 0, freeGateSlots: 1, spendMaxAgeMs: 300_000, hostPriority: ['aws1', 'aws2', 'gcp1'], stopped: ['aws1', 'aws2', 'gcp1'] as const, hourlyUsd: { aws1: 1, aws2: 1, gcp1: 1 } };
const evidence: CostEvidence = { approval: { id: 'approved', dayUtc: '2026-11-28', capUsd: 10 }, spend: { source: 'complete-billing', includesStoppedVms: true, dayUtc: '2026-11-28', asOfMs: time, totalUsd: 3 } }; // 출처: #40724 simulation fixture — arbitrary approval, not an operational budget
describe('fake VM pressure runtime (no real VM actuator)', () => {
  test('one start, board reason and cost, one stop, two ledger rows despite repeats', () => {
    const clock = new FakeClock(time);
    const actuator = new FakeVmActuator();
    const runtime = new FakePressureRuntime(clock, actuator);
    runtime.poll(pressure, evidence);
    runtime.poll(pressure, evidence);
    expect(actuator.calls.map(x => x.action)).toEqual(['start']);
    expect(boardLine(runtime.state)).toContain('aws1 · pregate wait 15 min · $1.00/h');
    const healthy = { ...pressure, pregateWaitMinutes: 0 };
    runtime.poll(healthy, evidence);
    clock.advance(30 * 60_000 - 1);
    runtime.poll(healthy, evidence);
    expect(actuator.calls.map(x => x.action)).toEqual(['start']);
    clock.advance(1);
    runtime.poll(healthy, evidence);
    runtime.poll(healthy, evidence);
    expect(actuator.calls.map(x => x.action)).toEqual(['start', 'stop']);
    expect(runtime.state.ledger.map(x => x.action)).toEqual(['start', 'stop']);
    expect(boardLine(runtime.state)).toContain('aws1 stopped · pregate wait 15 min · $0.50');
  });
  test('virtual 15-minute pregate wait and 30-minute clear produce one pair of cost rows', () => {
    const clock = new FakeClock(time);
    const actuator = new FakeVmActuator();
    const runtime = new FakePressureRuntime(clock, actuator);
    for (let minute = 0; minute <= 15; minute++) { // 출처: #40724 simulation fixture — simulate fifteen minutes of waiting
      const ev = { ...evidence, spend: { ...evidence.spend!, asOfMs: clock.nowMs } };
      runtime.poll({ ...pressure, pregateWaitMinutes: minute }, ev);
      if (minute < 11) expect(actuator.calls).toHaveLength(0); // 출처: #40724 simulation fixture — strict ten-minute pressure threshold
      clock.advance(60_000);
    }
    expect(actuator.calls.map(c => c.action)).toEqual(['start']);
    expect(boardLine(runtime.state)).toContain('aws1 · pregate wait 11 min · $1.00/h');
    const clear = { ...pressure, pregateWaitMinutes: 0 };
    runtime.poll(clear, evidence);
    clock.advance(30 * 60_000);
    runtime.poll(clear, evidence);
    runtime.poll(clear, evidence);
    expect(actuator.calls.map(c => c.action)).toEqual(['start', 'stop']);
    expect(runtime.state.ledger.map(row => row.action)).toEqual(['start', 'stop']);
    expect(runtime.state.ledger[1]!.costUsd).toBeCloseTo(35 / 60);
    expect(boardLine(runtime.state)).toContain('aws1 stopped · pregate wait 11 min · $0.58');
  });
  test('missing approval, exceeded cap, missing or stale spend never start and hand off once', () => {
    const cases: CostEvidence[] = [{}, { ...evidence, approval: undefined }, { ...evidence, spend: undefined },
      { ...evidence, spend: { ...evidence.spend!, totalUsd: 9 } },
      { ...evidence, spend: { ...evidence.spend!, asOfMs: time - 300_001 } }];
    for (const ev of cases) {
      const actuator = new FakeVmActuator();
      const runtime = new FakePressureRuntime(new FakeClock(time), actuator);
      runtime.poll(pressure, ev);
      runtime.poll(pressure, ev);
      expect(actuator.calls).toHaveLength(0);
      expect(runtime.handoffs).toHaveLength(1);
      expect(runtime.handoffs[0]).toContain('RES');
    }
  });
});
