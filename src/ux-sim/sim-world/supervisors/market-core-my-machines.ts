// SIM-WORLD supervisors · MARKET-CORE-MY-MACHINES (0.4.9 P1):
// Verifies consumer "Connect My Machine" admission (sanitize -> 1 real trial task -> admit -> disconnect)
// with fail-closed rejection on sanitize/trial failure and zero internal seat/HQ assumptions across 5 seeds.
import { join } from 'node:path';
import {
  connectMyMachine,
  disconnectMyMachine,
  listMyMachines,
} from '../../../machines/my-machines.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMarketCoreMyMachines(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `my-machines-${ctx.engine}-${ctx.seed}`);
  const machineId = `user-box-${ctx.seed}`;

  // 1. Internal seat name rejected fail-closed
  const rejectedSeat = await connectMyMachine({ id: `HAND-0${ctx.seed}`, stateRoot });
  if (rejectedSeat.ok) return fail('internal-seat-accepted', rejectedSeat);

  // 2. Trial failure prevents admission
  const failedTrial = await connectMyMachine(
    { id: `unready-${ctx.seed}`, platform: 'linux', workspaceDir: join(stateRoot, 'w-fail'), stateRoot },
    {
      runTrialTask: () => ({
        ok: false,
        taskId: `trial-fail-${ctx.seed}`,
        durationMs: 5,
        exitCode: 1,
        summary: 'trial failed',
        reason: 'simulated failure',
      }),
    },
  );
  if (failedTrial.ok || listMyMachines(stateRoot).length !== 0) {
    return fail('failed-trial-admitted', failedTrial);
  }

  // 3. Valid consumer machine passes sanitize -> 1 real trial task -> admit
  const admitted = await connectMyMachine({
    id: machineId,
    platform: ctx.seed % 2 === 0 ? 'linux' : 'macos',
    workspaceDir: join(stateRoot, 'work', machineId),
    stateRoot,
  });
  if (!admitted.ok || admitted.stage !== 'admitted' || admitted.trial?.exitCode !== 0) {
    return fail('admission-failed', admitted);
  }

  const list = listMyMachines(stateRoot);
  if (list.length !== 1 || list[0]!.id !== machineId) {
    return fail('ledger-mismatch', list);
  }

  // 4. Clean disconnect removes the machine
  const disconnected = disconnectMyMachine(machineId, stateRoot);
  if (!disconnected.removed || listMyMachines(stateRoot).length !== 0) {
    return fail('disconnect-failed', disconnected);
  }

  ctx.recorder.event('market:my-machines', {
    seed: ctx.seed,
    engine: ctx.engine,
    admittedId: machineId,
    trialExit: admitted.trial!.exitCode,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MARKET-CORE-MY-MACHINES-ADMIT',
    title: 'MARKET-CORE-MY-MACHINES enforces sanitize -> 1 real trial task -> admit with zero internal seat/HQ assumptions',
    run: runMarketCoreMyMachines,
  },
];
