import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runResPatrol, type PatrolRunDeps } from './patrol-run.js';
import { guardianBoardLine } from './shadow-cards.js';

// This harness injects the actuator at the real patrol's existing dependency seam.
// No subprocess, cloud provider, real configuration, or simulated policy is used.
describe('actual patrol with virtual clock and fake actuator', () => {
  test('pressure fails closed; independently observed idle VM stops after policy timeout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'res-real-patrol-fake-'));
    try {
      let now = Date.parse('2026-11-25T10:00:00Z');
      let vmState: 'running' | 'stopped' = 'stopped';
      let localLoad = 72;
      const calls: string[] = [];
      const decisions: any[] = [];
      const deps: PatrolRunDeps = {
        now: () => new Date(now),
        config: () => ({ mode: 'live', dormant: false, vmStartCommand: 'fake-start {host}', vmStopCommand: 'fake-stop {host}', policy: { preApprovedTestHosts: ['msb1'], cloudHosts: ['aws1'] } }),
        ledger: () => ['msb1', 'aws1'].map((host) => ({
          event: 'host-readiness-heartbeat' as const, at: new Date(now).toISOString(),
          heartbeat: { host, at: new Date(now).toISOString(), sshAvailable: true, maintenance: false, gateProtected: false, tools: {}, sample: { loadPercent: 10, load15Percent: 10, memoryAvailablePercent: 50, rootDiskUsedPercent: 50, tmpDiskUsedPercent: 50, load1: host === 'msb1' ? localLoad : 0.5 } },
        })),
        processTable: () => [], localHost: () => 'mshq', inflightDir: () => join(root, 'no-inflight'), alive: () => false,
        cloud: async () => [{ id: 'fake-aws1', name: 'aws1', state: vmState, protected: null }],
        credentials: async () => [], statePath: () => join(root, 'state.json'),
        applyReap: async () => { throw new Error('unexpected reap'); },
        runVmCommand: (command) => { calls.push(command); if (command === 'fake-stop aws1') vmState = 'stopped'; else throw new Error('unexpected command'); return { status: 0, output: 'fake' }; },
        recordDecision: (row) => { decisions.push(row); }, postCard: () => {}, releaseSchedules: () => [],
      };
      const blocked = await runResPatrol(deps);
      expect(blocked.vm).toContainEqual(expect.objectContaining({ host: 'aws1', action: 'vm-start', verdict: 'ask', executed: false }));
      expect(calls).toEqual([]);
      expect(guardianBoardLine(JSON.parse(readFileSync(deps.statePath(), 'utf8')), deps.now())).toContain('not executed');
      // Model an independently observed running machine, not a successful patrol start.
      vmState = 'running'; localLoad = 0;
      await runResPatrol(deps);
      now += 29 * 60_000;
      await runResPatrol(deps);
      expect(calls).toEqual([]);
      now += 60_000;
      const stopped = await runResPatrol(deps);
      expect(stopped.vm).toContainEqual(expect.objectContaining({ host: 'aws1', action: 'vm-stop', verdict: 'allow', executed: true }));
      expect(calls).toEqual(['fake-stop aws1']);
      expect(guardianBoardLine(JSON.parse(readFileSync(deps.statePath(), 'utf8')), deps.now())).toContain('vm-stop aws1');
      await runResPatrol(deps);
      expect(calls).toEqual(['fake-stop aws1']);
      expect(decisions).not.toHaveLength(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
