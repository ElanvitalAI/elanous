import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runResPatrol, type PatrolRunDeps } from './patrol-run.js';
import { FakeClock, FakePressureRuntime, FakeVmActuator } from './vm-pressure-fake-runtime.js';
import type { Host } from './vm-pressure-simulation.js';

// Test-only bridge: actual patrol observations drive the isolated model. Neither the
// synthetic evidence nor this translation is a production authorization boundary.
test('patrol snapshot drives fake pressure and recovery without a paid command', async () => {
  const root = mkdtempSync(join(tmpdir(), 'patrol-snapshot-fake-'));
  try {
    const clock = new FakeClock(Date.parse('2026-11-25T10:00:00Z'));
    const actuator = new FakeVmActuator();
    const fake = new FakePressureRuntime(clock, actuator);
    let load = 0;
    let commands = 0;
    const deps: PatrolRunDeps = {
      now: () => new Date(clock.nowMs),
      config: () => ({ mode: 'live', dormant: false, vmStartCommand: 'fake-start {host}',
      policy: { preApprovedTestHosts: ['msb1'], cloudHosts: ['aws1'] } }),
      ledger: () => [{ event: 'host-readiness-heartbeat', at: new Date(clock.nowMs).toISOString(), heartbeat: {
        host: 'msb1', at: new Date(clock.nowMs).toISOString(), sshAvailable: true, maintenance: false, gateProtected: false, tools: {},
        sample: { loadPercent: 0, load15Percent: 0, memoryAvailablePercent: 50, rootDiskUsedPercent: 50, tmpDiskUsedPercent: 50, load1: load },
      } }],
      processTable: () => [], localHost: () => 'mshq', inflightDir: () => join(root, 'missing'), alive: () => false,
      cloud: async () => [{ id: 'fake-aws1', name: 'aws1', state: 'stopped', protected: null }],
      credentials: async () => [], statePath: () => join(root, 'state.json'),
      applyReap: async () => { throw new Error('unexpected reap'); },
      runVmCommand: () => { commands++; throw new Error('unexpected paid command'); },
      recordDecision: () => {}, postCard: () => {}, releaseSchedules: () => [],
      simulationObserver: (now, snapshot) => {
        const measuredLoad = snapshot.hosts.find(h => h.host === 'msb1')?.load1 ?? 0;
        const stopped = snapshot.vms.filter(v => v.state === 'stopped' && v.host === 'aws1').map(v => v.host as Host);
        fake.poll({ pregateWaitMinutes: 0, loadRatio: measuredLoad / 40, loadHighMinutes: 10,
          landingQueue: 0, idleHands: 0, freeGateSlots: 1, spendMaxAgeMs: 300_000, hostPriority: ['aws1'], stopped, hourlyUsd: { aws1: 1 } }, {
          approval: { id: 'fixture-only', dayUtc: '2026-11-25', capUsd: 10 }, // 출처: #40724 simulation fixture — arbitrary approval, not an operational budget
          spend: { source: 'fixture-only', dayUtc: '2026-11-25', asOfMs: now.getTime(), totalUsd: 0, includesStoppedVms: true },
        });
      },
    };
    await runResPatrol(deps);
    expect(actuator.calls).toHaveLength(0);
    load = 50;
    const actual = await runResPatrol(deps);
    expect(actual.vm).toContainEqual(expect.objectContaining({ action: 'vm-start', verdict: 'ask', executed: false }));
    expect(actuator.calls.map(c => c.action)).toEqual(['start']);
    load = 0;
    await runResPatrol(deps);
    clock.advance(30 * 60_000);
    await runResPatrol(deps);
    expect(actuator.calls.map(c => c.action)).toEqual(['start', 'stop']);
    expect(commands).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
