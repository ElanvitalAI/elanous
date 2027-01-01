// CASE-REPAIR-CE780B55-23061-1-C3 — Retain cause=unknown when workerState is uninformative or live status read fails
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-CE780B55-23061-1-C3',
    title: 'Retain cause=unknown when workerState is uninformative or live status read fails',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'fleet-c3');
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

      const runCase = async (name: string, missionId: string, payload: Record<string, unknown> | null) => {
        const dir = join(root, name);
        mkdirSync(dir, { recursive: true });
        if (payload !== null) writeFileSync(join(statusDir, `${missionId}.json`), JSON.stringify(payload));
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

      // C3a: uninformative workerState (working, no reason) retains cause=unknown without workerState noise
      const working = await runCase('working', '00000000-0000-4000-8000-000000000201', {
        status: 'running', replies: [], workerState: { state: 'working' },
      });
      const workingEvt = working.events.find(e => e.kind === 'mission-cancelled');
      if (!workingEvt || workingEvt.cause !== 'unknown' || workingEvt.workerState !== undefined || workingEvt.workerReason !== undefined) {
        return simWorldFailure('uninformative working workerState should remain cause=unknown without workerState field', JSON.stringify(workingEvt));
      }
      if (!working.outcome?.reason?.includes('cause=unknown') || working.outcome.reason.includes('workerState=')) {
        return simWorldFailure('uninformative working outcome summary should retain cause=unknown without workerState', JSON.stringify(working.outcome));
      }

      // C3b: absent workerState retains cause=unknown
      const absent = await runCase('absent', '00000000-0000-4000-8000-000000000202', {
        status: 'running', replies: [],
      });
      const absentEvt = absent.events.find(e => e.kind === 'mission-cancelled');
      if (!absentEvt || absentEvt.cause !== 'unknown' || absentEvt.workerState !== undefined || absentEvt.workerReason !== undefined) {
        return simWorldFailure('absent workerState should remain cause=unknown without workerState field', JSON.stringify(absentEvt));
      }
      if (!absent.outcome?.reason?.includes('cause=unknown') || absent.outcome.reason.includes('workerState=')) {
        return simWorldFailure('absent workerState outcome summary should retain cause=unknown without workerState', JSON.stringify(absent.outcome));
      }

      // C3c: unreadable live status fails safely without cancelling or inventing a cause
      const unreadable = await runCase('unreadable', '00000000-0000-4000-8000-000000000203', null);
      if (unreadable.events.some(e => e.kind === 'mission-cancelled') || unreadable.batch?.state !== 'placed') {
        return simWorldFailure('unreadable live status should not cancel mission', JSON.stringify(unreadable));
      }

      ctx.recorder.event('deadline.worker_state.c3_verified', { working: true, absent: true, unreadable: true });
      return { ok: true };
    },
  },
];
