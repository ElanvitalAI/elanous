// Explicitly invoked simulation bridge. It cannot dispatch a VM operation: patrol is
// always dry-run and this module contains no provider actuator. Fixture evidence is
// not authority to run a paid VM and this bridge is not enabled by default patrol.
import { runResPatrol, type PatrolRunDeps, type PatrolRunResult } from './patrol-run.js';
import { DurablePressureSimulation, type CostEvidence, type ObservedInput } from './vm-pressure-durable-simulation.js';
import type { State } from './vm-pressure-simulation.js';

export type SimulationSignals = Omit<ObservedInput, 'nowMs' | 'stopped'>;
export interface SimulatedPatrolResult { patrol: PatrolRunResult; simulation: State }

/** Run the real patrol observation path against caller-supplied isolated dependencies,
 * feeding its stopped inventory into the durable simulation. Inputs must be fixtures;
 * no values are inferred for unmeasured queue, load duration, pricing, or budget. */
export async function runSimulatedPressurePatrol(
  deps: PatrolRunDeps, simulation: DurablePressureSimulation,
  signals: SimulationSignals, evidence: CostEvidence,
): Promise<SimulatedPatrolResult> {
  let state: State | undefined;
  const patrol = await runResPatrol({
    ...deps,
    // Protect even if the patrol implementation changes its dry-run behavior.
    runVmCommand: () => { throw new Error('simulation forbids VM command'); },
    applyReap: async () => { throw new Error('simulation forbids process reaping'); },
    recordDecision: () => { throw new Error('simulation forbids live decision writes'); },
    postCard: () => { throw new Error('simulation forbids live cards'); },
    simulationObserver: (now, snapshot) => {
      const stopped = snapshot.vms.filter(vm => vm.state === 'stopped').map(vm => vm.host);
      state = simulation.poll({ ...signals, nowMs: now.getTime(), stopped }, evidence);
    },
  }, { dryRun: true });
  if (!state) throw new Error('patrol did not provide a simulation snapshot');
  return { patrol, simulation: state };
}
