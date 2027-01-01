// CASE-REPAIR-CE780B55-23061-1-C4 — Preserve existing cancellation, deferred-cancellation, and shipping outcomes
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-CE780B55-23061-1-C4',
    title: 'Preserve existing cancellation, deferred-cancellation, and shipping outcomes',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'fleet-c4');
      const home = join(root, 'remote-home');
      const bin = join(home, '.local', 'share', 'elanous', 'bin');
      mkdirSync(bin, { recursive: true });
      const statusDir = join(home, 'statuses');
      mkdirSync(statusDir, { recursive: true });
      const eln = join(bin, 'eln');
      writeFileSync(eln, `#!/bin/sh
cmd="$1 $2"
id="$3"
if [ "$cmd" = "mission status" ]; then
  file="${statusDir}/\${id}.json"
  [ -f "$file" ] || exit 1
  cat "$file"
  exit 0
fi
if [ "$cmd" = "mission cancel" ]; then
  [ "$id" = "00000000-0000-4000-8000-000000000302" ] && exit 1
  echo '{"status":"cancelled"}'
  exit 0
fi
exit 1
`);
      chmodSync(eln, 0o755);
      const ssh = join(root, 'fake-ssh');
      writeFileSync(ssh, `#!/bin/sh\nHOME='${home}' /bin/sh -c "$2"\n`);
      chmodSync(ssh, 0o755);

      const fleetPolicy = loadFleetConductorPolicy();
      const simPolicy = { ...fleetPolicy, placement: { ...fleetPolicy.placement, sshArgv: [ssh] } };
      const placedAt = '2026-12-31T16:05:52.459Z';
      const lateNow = new Date(Date.parse(placedAt) + (simPolicy.yield.missionDeadlineMin + 1) * 60_000);

      const runCase = async (name: string, missionId: string, payload: Record<string, unknown>) => {
        const dir = join(root, name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(statusDir, `${missionId}.json`), JSON.stringify(payload));
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
          goals: { REPAIR: { id: 'REPAIR', kind: 'implement', title: 'REPAIR', version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: 'b', host: 'msb1', attempts: 0, at: placedAt, triedHosts: [] } },
          batches: { b: { id: 'b', at: placedAt, host: 'msb1', executionPath: 'mission', missionId, state: 'placed', goals: ['REPAIR'], account: null } },
        }));
        const live = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } }, { policy: simPolicy });
        const ports = {
          boards: () => [], throughput: () => ({ lands: null, target: null }), boardList: () => [],
          hosts: () => ['msb1'], proposalSnapshot: () => [], mail: () => true,
          readMission: live.ports.readMission, cancelMission: live.ports.cancelMission,
        } as unknown as ConductorPorts;
        await walkConductorGraph({ dir, policy: simPolicy, runId: `sim-${name}`, now: lateNow, ports });
        const ledger = readLedger({ dir });
        const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        return { batch: ledger.batches.b, outcome: ledger.batches.b?.outcomes?.[0], events };
      };

      // C4a: already cancelled mission preserves cancelled harvest outcome without emitting mission-cancelled
      const cancelled = await runCase('cancelled', '00000000-0000-4000-8000-000000000301', {
        status: 'cancelled',
      });
      if (cancelled.events.some(e => e.kind === 'mission-cancelled') || cancelled.batch?.state !== 'harvested' || cancelled.outcome?.class !== 'cancelled') {
        return simWorldFailure('existing cancelled mission outcome was not preserved', JSON.stringify(cancelled));
      }

      // C4b: deferred cancellation preserves mission-cancel-deferred and keeps batch placed
      const deferred = await runCase('deferred', '00000000-0000-4000-8000-000000000302', {
        status: 'running', replies: [], workerState: { state: 'stalled', reason: 'stuck' },
      });
      if (!deferred.events.some(e => e.kind === 'mission-cancel-deferred') || deferred.events.some(e => e.kind === 'mission-cancelled') || deferred.batch?.state !== 'placed') {
        return simWorldFailure('deferred cancellation was not preserved', JSON.stringify(deferred));
      }

      // C4c: shipping mission preserves shipping state and mission-ship-waits without cancelling
      const shipping = await runCase('shipping', '00000000-0000-4000-8000-000000000303', {
        status: 'running', shipmentWaiting: true, replies: [], workerState: { state: 'stalled', reason: 'ignored-while-shipping' },
      });
      if (!shipping.events.some(e => e.kind === 'mission-ship-waits') || shipping.events.some(e => e.kind === 'mission-cancelled') || shipping.batch?.state !== 'placed' || !shipping.batch?.shipping) {
        return simWorldFailure('shipping state was not preserved', JSON.stringify(shipping));
      }

      ctx.recorder.event('deadline.worker_state.c4_verified', { cancelled: true, deferred: true, shipping: true });
      return { ok: true };
    },
  },
];
