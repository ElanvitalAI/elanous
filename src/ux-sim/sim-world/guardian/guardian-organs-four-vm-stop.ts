// GUARDIAN-ORGANS-FOUR-VM-STOP — A running cloud VM stops before its draining lease closes (GUARDIAN-ORGANS-FOUR-1).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runGuardianVmStopTick } from '../../../kit/elan-organ/guardian-vm-stop.js';
import type { CloudState, LeaseLike } from '../../../kit/res-organs/index.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-ORGANS-FOUR-VM-STOP',
    title: 'A running cloud VM stops before its draining lease closes',
    async run(ctx) {
      const root = join(ctx.universeRoot, `guardian-vm-stop-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const actionsPath = join(root, 'actions.jsonl');
      const receiptsPath = join(root, 'fire-receipts.jsonl');
      writeFileSync(actionsPath, '');
      writeFileSync(receiptsPath, '');

      const nowMs = Date.UTC(2026, 11, 8, 8, 0, 0) + ctx.seed * 60_000;
      const staleAt = new Date(nowMs - 40 * 60_000).toISOString();
      const leases: LeaseLike[] = [
        { id: `L-run-${ctx.seed}`, host: 'cloud-vm-a', state: 'draining', requester: 'GATE-DESK', requestedAt: staleAt, startedAt: staleAt, ttlMin: 60, note: 'stop exit 3' },
        { id: `L-stopped-${ctx.seed}`, host: 'cloud-vm-b', state: 'draining', requester: 'GATE-DESK', requestedAt: staleAt, startedAt: staleAt, ttlMin: 60, note: 'drained' },
      ];
      const cloud = new Map<string, CloudState>([
        ['cloud-vm-a', 'running'],
        ['cloud-vm-b', 'stopped'],
      ]);

      const tick = runGuardianVmStopTick(
        { leases, cloud, nowMs, drainStaleMin: 30 },
        {
          stopVm: (host) => ({ ok: true, cloudAfter: 'stopped', line: `stopped ${host}` }),
          closeLease: (lease) => ({ ok: true, line: `closed ${lease.id}` }),
          recordAction: (entry) => { appendFileSync(actionsPath, `${JSON.stringify(entry)}\n`); },
          recordReceipt: (entry) => { appendFileSync(receiptsPath, `${JSON.stringify(entry)}\n`); },
        },
      );

      const recordedActions = readFileSync(actionsPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { action: string; target: string; ok: boolean });
      const recordedReceipts = readFileSync(receiptsPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { action: string; target: string; ok: boolean });

      const actual = {
        stoppedHosts: tick.stoppedHosts,
        closedLeases: tick.closedLeases,
        failures: tick.failures,
        outcomes: tick.outcomes.map((o) => [o.action, o.host, o.ok, o.actionRecorded, o.receiptRecorded]),
        actions: recordedActions.map((a) => [a.action, a.target, a.ok]),
        receipts: recordedReceipts.map((r) => [r.action, r.target, r.ok]),
      };
      const expected = {
        stoppedHosts: ['cloud-vm-a'],
        closedLeases: [`L-run-${ctx.seed}`, `L-stopped-${ctx.seed}`],
        failures: [],
        outcomes: [
          ['vm-stop', 'cloud-vm-a', true, true, true],
          ['lease-close', 'cloud-vm-a', true, true, true],
          ['lease-close', 'cloud-vm-b', true, true, true],
        ],
        actions: [
          ['vm-stop', 'cloud-vm-a', true],
          ['lease-close', `L-run-${ctx.seed}`, true],
          ['lease-close', `L-stopped-${ctx.seed}`, true],
        ],
        receipts: [
          ['vm-stop', 'cloud-vm-a', true],
          ['lease-close', `L-run-${ctx.seed}`, true],
          ['lease-close', `L-stopped-${ctx.seed}`, true],
        ],
      };

      ctx.recorder.event('guardian.vm-stop', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 3,
        completed: 3,
        hints: 0,
        tasks: 3,
        timeMs: 15,
      });

      return isDeepStrictEqual(actual, expected)
        ? { ok: true, reason: 'vm-stop and lease-close completed within one tick with separate outcomes' }
        : { ok: false, diff: JSON.stringify({ expected, actual }), reason: 'guardian vm-stop contract mismatch' };
    },
  },
];
