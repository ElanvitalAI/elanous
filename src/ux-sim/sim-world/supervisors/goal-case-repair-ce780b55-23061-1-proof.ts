// GOAL-CASE-REPAIR-CE780B55-23061-1-PROOF — Carry live workerState and reason into deadline-cancellation diagnostics
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-CE780B55-23061-1-PROOF',
    title: 'Carry live workerState and reason into deadline-cancellation diagnostics',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'fleet-worker-state');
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
  [ "$id" = "00000000-0000-4000-8000-000000000005" ] && exit 1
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

      // W1 + C1: stalled with raw/oversized secret reason, no replies
      const oversized = 'waiting on lock; token=sk-proj-abcdefghijklmnopqrstuvwxyz123456\n' + 'x'.repeat(200);
      const stalled = await runCase('stalled', '00000000-0000-4000-8000-000000000001', {
        status: 'running', replies: [], workerState: { state: 'stalled', reason: oversized },
      });
      const stalledEvt = stalled.events.find(e => e.kind === 'mission-cancelled');
      if (!stalledEvt || stalledEvt.cause !== 'unknown' || stalledEvt.workerState !== 'stalled' || !stalledEvt.workerReason) {
        return simWorldFailure('stalled workerState missing or promoted to cause', JSON.stringify(stalledEvt));
      }
      if (stalledEvt.workerReason.length > 120 || stalledEvt.workerReason.includes('abcdefghijklmnopqrstuvwxyz123456') || stalledEvt.workerReason.includes(';') || stalledEvt.workerReason.includes('\n')) {
        return simWorldFailure('stalled workerReason not bounded and sanitized', JSON.stringify(stalledEvt));
      }
      if (!stalled.outcome?.reason?.includes('cause=unknown; workerState=stalled; workerReason=') || stalled.outcome.reason.includes('abcdefghijklmnopqrstuvwxyz123456')) {
        return simWorldFailure('stalled outcome summary missing bounded sanitized evidence', JSON.stringify(stalled.outcome));
      }

      // W1 + C1: needs-approval with reason, no replies
      const approval = await runCase('approval', '00000000-0000-4000-8000-000000000002', {
        status: 'running', replies: [], workerState: { state: 'needs-approval', reason: 'allow command execution' },
      });
      const approvalEvt = approval.events.find(e => e.kind === 'mission-cancelled');
      if (!approvalEvt || approvalEvt.cause !== 'unknown' || approvalEvt.workerState !== 'needs-approval' || approvalEvt.workerReason !== 'allow command execution') {
        return simWorldFailure('needs-approval workerState missing or promoted to cause', JSON.stringify(approvalEvt));
      }
      if (!approval.outcome?.reason?.includes('cause=unknown; workerState=needs-approval; workerReason=allow command execution')) {
        return simWorldFailure('needs-approval outcome summary missing evidence', JSON.stringify(approval.outcome));
      }

      // W2: uninformative workerState (working, no reason) remains cause=unknown without workerState noise
      const uninformative = await runCase('working', '00000000-0000-4000-8000-000000000003', {
        status: 'running', replies: [], workerState: { state: 'working' },
      });
      const uninfEvt = uninformative.events.find(e => e.kind === 'mission-cancelled');
      if (!uninfEvt || uninfEvt.cause !== 'unknown' || uninfEvt.workerState !== undefined || uninfEvt.workerReason !== undefined) {
        return simWorldFailure('uninformative workerState should remain cause=unknown without workerState field', JSON.stringify(uninfEvt));
      }
      if (!uninformative.outcome?.reason?.includes('cause=unknown') || uninformative.outcome.reason.includes('workerState=')) {
        return simWorldFailure('uninformative outcome summary should retain cause=unknown without workerState', JSON.stringify(uninformative.outcome));
      }

      // W2: unreadable live status does not cancel
      const unreadable = await runCase('unreadable', '00000000-0000-4000-8000-000000000004', null);
      if (unreadable.events.some(e => e.kind === 'mission-cancelled') || unreadable.batch?.state !== 'placed') {
        return simWorldFailure('unreadable live status should not cancel mission', JSON.stringify(unreadable));
      }

      // W3: deferred cancellation and shipping preservation
      const deferred = await runCase('deferred', '00000000-0000-4000-8000-000000000005', {
        status: 'running', replies: [], workerState: { state: 'stalled', reason: 'stuck' },
      });
      if (!deferred.events.some(e => e.kind === 'mission-cancel-deferred') || deferred.batch?.state !== 'placed') {
        return simWorldFailure('deferred cancellation was not preserved', JSON.stringify(deferred));
      }

      const shipping = await runCase('shipping', '00000000-0000-4000-8000-000000000006', {
        status: 'running', shipmentWaiting: true, replies: [], workerState: { state: 'stalled', reason: 'ignored-while-shipping' },
      });
      if (shipping.events.some(e => e.kind === 'mission-cancelled') || shipping.batch?.state !== 'placed' || !shipping.batch?.shipping) {
        return simWorldFailure('shipping state was not preserved', JSON.stringify(shipping));
      }

      ctx.recorder.event('deadline.worker_state.verified', { stalled: true, approval: true, unknown: true, unreadable: true, deferred: true, shipping: true });
      return { ok: true };
    },
  },
];
