import { join } from 'node:path';
import { readPatrolState, runResPatrol, type PatrolRunDeps } from '../../../res-policy/patrol-run.js';
import { resolveResPolicy } from '../../../res-policy/policy.js';
import { guardianBoardLine } from '../../../res-policy/shadow-cards.js';
import { DurablePressureSimulation } from '../../../res-policy/vm-pressure-durable-simulation.js';
import { runSimulatedPressurePatrol } from '../../../res-policy/vm-pressure-patrol-simulation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VM-PRESSURE-AUTOSTART',
  title: 'Simulated pressure starts one VM and stops it when idle, while live patrol requires cost evidence',
  async run(ctx) {
    const policy = resolveResPolicy(undefined);
    const [vm] = policy.cloudHosts;
    if (!vm) return { ok: false, diff: 'Expected a paid burst host in world facts; observed none' };
    const gate = 'synthetic-gate';
    let now = new Date('2026-11-25T10:00:00Z');
    const commands: string[] = [];
    const patrolPath = join(ctx.universeRoot, 'patrol.json');
    const deps: PatrolRunDeps = {
      now: () => now,
      config: () => ({
        mode: 'live',
        vmStartCommand: 'fixture-start {host}',
        policy: { cloudHosts: [vm], preApprovedTestHosts: [gate] },
      }),
      ledger: () => [{
        event: 'host-readiness-heartbeat',
        at: now.toISOString(),
        heartbeat: {
          host: gate, at: now.toISOString(), sshAvailable: true, maintenance: false, gateProtected: false, tools: {},
          sample: { load1: policy.vm.startWhenLocalLoad1, loadPercent: 100, load15Percent: 100, memoryAvailablePercent: 50, rootDiskUsedPercent: 10, tmpDiskUsedPercent: 10 },
        },
      }],
      processTable: () => [],
      localHost: () => gate,
      inflightDir: () => join(ctx.universeRoot, 'inflight'),
      alive: () => false,
      cloud: async () => [{ id: 'synthetic-vm', name: vm, state: 'stopped', protected: null }],
      credentials: async () => [],
      statePath: () => patrolPath,
      applyReap: async () => { throw new Error('Unexpected process reaping'); },
      runVmCommand: command => { commands.push(command); return { status: 0, output: 'Synthetic actuator' }; },
      recordDecision: decision => ctx.recorder.event('live-decision', { synthetic: true, decision }),
      postCard: card => ctx.recorder.event('live-card', { synthetic: true, card }),
    };
    const live = await runResPatrol(deps);
    const row = live.vm.find(entry => entry.host === vm && entry.action === 'vm-start');
    const board = guardianBoardLine(readPatrolState(patrolPath), now);
    ctx.recorder.event('live-patrol', { synthetic: true, mode: live.mode, row, commands, board });
    if (live.mode !== 'live' || row?.verdict !== 'ask' || row.rule !== 'vm-start-safety-evidence-missing'
      || row.executed || commands.length || !board?.includes('not executed')) {
      return { ok: false, reason: 'Live patrol failed to record the refused paid start', diff: JSON.stringify({ mode: live.mode, row, commands, board }) };
    }

    const simulation = new DurablePressureSimulation(join(ctx.universeRoot, 'pressure.sqlite'));
    try {
      // Scenario inputs for #40724. Wait crosses the 10-minute trigger and the fixture
      // cap covers the two-hour reservation at the configured VM rate.
      const signals = {
        pregateWaitMinutes: 11, landingQueue: 0, idleHands: 0, freeGateSlots: 1,
        hourlyUsd: { [vm]: policy.vm.defaultHourlyUsd }, hostPriority: policy.cloudHosts,
        spendMaxAgeMs: 5 * 60_000, // #40724 simulation fixture uses a five-minute billing freshness window.
      };
      const evidence = () => {
        const dayUtc = now.toISOString().slice(0, 10);
        return {
          approval: { id: 'fixture-approval', dayUtc, capUsd: policy.vm.dailyBudgetUsd },
          spend: { source: 'fixture-billing', dayUtc, asOfMs: now.getTime(), totalUsd: 0, includesStoppedVms: true },
        };
      };
      const run = (wait: number) => runSimulatedPressurePatrol(deps, simulation, { ...signals, pregateWaitMinutes: wait }, evidence());
      const denied = await runSimulatedPressurePatrol(deps, simulation, signals, {});
      const first = await run(signals.pregateWaitMinutes);
      const repeated = await run(signals.pregateWaitMinutes);
      const cleared = await run(0);
      const idleDeadline = now.getTime() + policy.vm.stopAfterIdleMinutes * 60_000;
      now = new Date(idleDeadline - 1);
      const stillRunning = await run(0);
      now = new Date(idleDeadline);
      const stopped = await run(0);
      ctx.recorder.event('simulated-pressure', {
        synthetic: true, denied: denied.simulation, first: first.simulation, repeated: repeated.simulation,
        cleared: cleared.simulation, stillRunning: stillRunning.simulation, stopped: stopped.simulation,
      });
      const entries = stopped.simulation.ledger;
      if (denied.simulation.ledger.length || !denied.simulation.handoff) {
        return { ok: false, reason: 'Simulation failed to hand off when cost evidence was absent', diff: JSON.stringify(denied.simulation) };
      }
      if (first.simulation.running?.host !== vm || repeated.simulation.ledger.length !== 1 || stillRunning.simulation.running?.host !== vm
        || stopped.simulation.running || entries.length !== 2 || entries[0]?.action !== 'start' || entries[1]?.action !== 'stop'
        || entries[1].host !== vm || commands.length) {
        return { ok: false, reason: 'Expected one simulated start and one stop after idle', diff: JSON.stringify({ first: first.simulation, repeated: repeated.simulation, stillRunning: stillRunning.simulation, stopped: stopped.simulation, commands }) };
      }
      return { ok: true };
    } finally {
      simulation.close();
    }
  },
}];
