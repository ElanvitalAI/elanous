import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { guardianBoardLine } from './shadow-cards.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RES_POLICY, decideResAction } from './policy.js';
import { FakeClock, FakePressureRuntime, FakeVmActuator } from './vm-pressure-fake-runtime.js';
import { boardLine } from './vm-pressure-simulation.js';
import { runResPatrol, type PatrolRunDeps } from './patrol-run.js';

function fakeWorld() {
  const root = mkdtempSync(join(tmpdir(), 'vm-pressure-live-safety-'));
  const commands: string[] = [];
  const now = new Date('2026-11-25T10:00:00.000Z');
  const deps: PatrolRunDeps = {
    now: () => now,
    config: () => ({ mode: 'live', dormant: false, vmStartCommand: 'fake-start {host}',
      policy: { preApprovedTestHosts: ['msb1'], cloudHosts: ['aws1'] } }),
    ledger: () => [{ event: 'host-readiness-heartbeat', at: '2026-11-25T09:58:00.000Z', heartbeat: { host: 'msb1', at: '2026-11-25T09:58:00.000Z', sshAvailable: true, maintenance: false, gateProtected: false, tools: {}, sample: { loadPercent: 700, load15Percent: 600, memoryAvailablePercent: 5, rootDiskUsedPercent: 50, tmpDiskUsedPercent: 50, load1: 72 } } }],
    processTable: () => [], localHost: () => 'mshq', inflightDir: () => join(root, 'missing'), alive: () => false,
    cloud: async () => [{ id: 'fake-aws1', name: 'aws1', state: 'stopped', protected: null }],
    credentials: async () => [], statePath: () => join(root, 'state.json'),
    applyReap: async () => ({ ok: true, detail: 'fake' }),
    runVmCommand: (command) => { commands.push(command); return { status: 0, output: 'fake' }; },
    recordDecision: () => {}, postCard: () => {},
  };
  return { deps, commands };
}

describe('live patrol paid start fail closed', () => {
  test('spend alone is never approval or a complete billing snapshot', () => {
    for (const spentTodayUsd of [0, NaN, 30]) {
      expect(decideResAction(DEFAULT_RES_POLICY, { kind: 'vm-start', host: 'aws1', pressure: true, spentTodayUsd })).toMatchObject({ verdict: 'ask', rule: 'vm-start-safety-evidence-missing' });
    }
  });
  test('actual live patrol asks and never calls fake command with unknown approval and spend', async () => {
    const { deps, commands } = fakeWorld();
    const result = await runResPatrol(deps);
    expect(result.mode).toBe('live');
    expect(result.vm).toContainEqual(expect.objectContaining({ host: 'aws1', action: 'vm-start', verdict: 'ask', executed: false }));
    expect(commands).toEqual([]);
    const state = JSON.parse(readFileSync(deps.statePath(), 'utf8'));
    const line = guardianBoardLine(state, deps.now());
    expect(line).toContain('vm-start aws1');
    expect(line).toContain('not executed');
    expect(line).toContain('spend estimate');
  });
  test('concurrent live patrols cannot start without atomic reservation', async () => {
    const { deps, commands } = fakeWorld();
    const results = await Promise.all([runResPatrol(deps), runResPatrol(deps)]);
    expect(results.map((r) => r.vm[0]?.verdict)).toEqual(['ask', 'ask']);
    expect(commands).toEqual([]);
  });
});

test('patrol ticks drive isolated fake pressure simulation, never a paid actuator', async () => {
  const { deps, commands } = fakeWorld();
  const clock = new FakeClock(Date.parse('2026-11-25T10:00:00Z'));
  const actuator = new FakeVmActuator();
  const sim = new FakePressureRuntime(clock, actuator);
  let wait = 15;
  let observations = 0;
  const simulatedDeps: PatrolRunDeps = { ...deps, now: () => new Date(clock.nowMs), simulationObserver: (now, snapshot) => {
    observations++;
    expect(now.getTime()).toBe(clock.nowMs);
    expect(snapshot.vms).not.toHaveLength(0);
    sim.poll({ pregateWaitMinutes: wait, landingQueue: 0, idleHands: 0, freeGateSlots: 1, spendMaxAgeMs: 300_000, hostPriority: ['aws1', 'aws2', 'gcp1'], stopped: ['aws1'], hourlyUsd: { aws1: 1 } }, {
      approval: { id: 'simulation-only', dayUtc: '2026-11-25', capUsd: 10 }, // 출처: #40724 simulation fixture — arbitrary approval, not an operational budget
      spend: { source: 'simulation-only', dayUtc: '2026-11-25', asOfMs: clock.nowMs, totalUsd: 0, includesStoppedVms: true },
    });
  }};
  await runResPatrol(simulatedDeps); await runResPatrol(simulatedDeps);
  expect(actuator.calls.map(x => x.action)).toEqual(['start']);
  expect(boardLine(sim.state)).toContain('aws1 · pregate wait 15 min · $1.00/h');
  wait = 0; clock.advance(120_000); await runResPatrol(simulatedDeps);
  clock.advance(30 * 60_000); await runResPatrol(simulatedDeps); await runResPatrol(simulatedDeps);
  expect(observations).toBe(5);
  expect(actuator.calls.map(x => x.action)).toEqual(['start', 'stop']);
  expect(sim.state.ledger.map(x => x.action)).toEqual(['start', 'stop']);
  expect(boardLine(sim.state)).toContain('aws1 stopped');
  expect(commands).toEqual([]);
});
