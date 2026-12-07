import { join } from 'node:path';
import { defaultHqMovePorts, runHqMoveGraph, type HqMoveDirection, type PromoteRunner } from '../../../hq/promote.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const CELL = 'HQ-HANDBACK-DIRECTION-BUG';
const PREFLIGHT_NODE = 'a0-preflight';

interface MoveCase {
  readonly direction: HqMoveDirection;
  readonly dryRun: boolean;
  readonly reachable: boolean;
  readonly expectedMeasurement: string;
}

async function checkMove(ctx: SimWorldScenarioContext, move: MoveCase): Promise<boolean> {
  const target = 'sim-target';
  const commands: Array<{ host: string; script: string }> = [];
  let leaseReads = 0;
  const runner: PromoteRunner = {
    lease() {
      leaseReads += 1;
      return { holder: target, generation: 1, expired: false };
    },
    run(host, script) {
      commands.push({ host, script });
      return { status: move.reachable ? 0 : 255, stdout: '', stderr: move.reachable ? '' : 'simulated target offline' };
    },
  };

  ctx.recorder.event('hq.move.target', { direction: move.direction, dryRun: move.dryRun, reachable: move.reachable });
  const result = await runHqMoveGraph({
    to: target,
    direction: move.direction,
    dryRun: move.dryRun,
    apply: !move.dryRun,
    runsRoot: join(ctx.universeRoot, move.direction),
    ports: defaultHqMovePorts(runner),
  });
  const [{ nodeId, status, measurement } = {}] = result.receipts;
  const pass = !result.ok && !result.rolledBack && result.path.join('/') === `${PREFLIGHT_NODE}/failed`
    && result.receipts.length === 1 && nodeId === PREFLIGHT_NODE && status === 'failed'
    && measurement?.includes(move.expectedMeasurement) === true
    && leaseReads === 0 && commands.length === 1 && commands[0]?.host === target && commands[0]?.script === 'true';
  ctx.recorder.event('hq.move.guard', {
    direction: move.direction, dryRun: result.dryRun, path: result.path,
    nodeId, status, measurement, leaseReads, commands, pass,
  });
  return pass;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'HQ move rejects handback and stops offline dry-runs at A0',
  async run(ctx) {
    const handback = await checkMove(ctx, {
      direction: 'handback', dryRun: false, reachable: true, expectedMeasurement: 'use hq promote --planned',
    });
    const offlineDryRun = await checkMove(ctx, {
      direction: 'promote', dryRun: true, reachable: false, expectedMeasurement: 'unreachable: simulated target offline',
    });
    const pass = handback && offlineDryRun;
    ctx.recorder.event('done-when', { cell: CELL, synthetic: true, pass, handback, offlineDryRun });
    if (pass) return { ok: true };
    const diff = handback ? 'Offline dry-run did not stop at A0 after the reachability probe'
      : 'Reachable handback did not stop at A0 after the reachability probe';
    return { ok: false, diff, reason: diff };
  },
}];
