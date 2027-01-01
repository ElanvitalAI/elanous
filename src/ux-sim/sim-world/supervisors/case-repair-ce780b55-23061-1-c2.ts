// CASE-REPAIR-CE780B55-23061-1-C2 — Retain bounded sanitized workerState and reason in deadline-cancellation diagnostics
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-CE780B55-23061-1-C2',
    title: 'Retain bounded sanitized workerState and reason in deadline-cancellation diagnostics',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'fleet-c2');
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

      // C2a: stalled with raw/oversized secret reason, no replies
      const oversizedStalled = '\u001b[31mwaiting on lock\u001b[0m; token=sk-proj-abcdefghijklmnopqrstuvwxyz123456\n' + 'x'.repeat(200);
      const stalled = await runCase('stalled', '00000000-0000-4000-8000-000000000101', {
        status: 'running', replies: [], workerState: { state: 'stalled', reason: oversizedStalled },
      });
      const stalledEvt = stalled.events.find(e => e.kind === 'mission-cancelled');
      if (!stalledEvt || stalledEvt.cause !== 'unknown' || stalledEvt.workerState !== 'stalled' || !stalledEvt.workerReason) {
        return simWorldFailure('stalled workerState missing or promoted to cause', JSON.stringify(stalledEvt));
      }
      // source: #66313
      if (stalledEvt.workerReason.length > 120 || stalledEvt.workerReason.includes('abcdefghijklmnopqrstuvwxyz123456') || stalledEvt.workerReason.includes(';') || stalledEvt.workerReason.includes('\n') || stalledEvt.workerReason.includes('\u001b')) {
        return simWorldFailure('stalled workerReason not bounded and sanitized', JSON.stringify(stalledEvt));
      }
      if (!stalled.outcome?.reason?.includes('cause=unknown; workerState=stalled; workerReason=') || stalled.outcome.reason.includes('abcdefghijklmnopqrstuvwxyz123456')) {
        return simWorldFailure('stalled outcome summary missing bounded sanitized evidence', JSON.stringify(stalled.outcome));
      }

      // C2b: needs-approval with raw/oversized secret reason, no replies
      const oversizedApproval = '\u001b[33mallow command\u001b[0m; key=sk-proj-approvalsecret9876543210abcdef\n' + 'y'.repeat(200);
      const approval = await runCase('approval', '00000000-0000-4000-8000-000000000102', {
        status: 'running', replies: [], workerState: { state: 'needs-approval', reason: oversizedApproval },
      });
      const approvalEvt = approval.events.find(e => e.kind === 'mission-cancelled');
      if (!approvalEvt || approvalEvt.cause !== 'unknown' || approvalEvt.workerState !== 'needs-approval' || !approvalEvt.workerReason) {
        return simWorldFailure('needs-approval workerState missing or promoted to cause', JSON.stringify(approvalEvt));
      }
      // source: #66313
      if (approvalEvt.workerReason.length > 120 || approvalEvt.workerReason.includes('approvalsecret9876543210abcdef') || approvalEvt.workerReason.includes(';') || approvalEvt.workerReason.includes('\n') || approvalEvt.workerReason.includes('\u001b')) {
        return simWorldFailure('needs-approval workerReason not bounded and sanitized', JSON.stringify(approvalEvt));
      }
      if (!approval.outcome?.reason?.includes('cause=unknown; workerState=needs-approval; workerReason=') || approval.outcome.reason.includes('approvalsecret9876543210abcdef')) {
        return simWorldFailure('needs-approval outcome summary missing bounded sanitized evidence', JSON.stringify(approval.outcome));
      }

      ctx.recorder.event('deadline.worker_state.c2_verified', { stalled: true, approval: true });
      return { ok: true };
    },
  },
];
