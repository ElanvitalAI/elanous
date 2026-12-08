// GUARDIAN-ORGANS-FOUR-HOST-RECOVER — Unresponsive hosts produce a host-recover action record and fire-receipt within one tick.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  runGuardianHostRecoverTick,
  type HostProbeSnapshot,
} from '../../../kit/elan-organ/guardian-host-recover.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-ORGANS-FOUR-HOST-RECOVER',
    title: 'An unresponsive host fires host-recover within one tick',
    async run(ctx) {
      const root = join(ctx.universeRoot, `guardian-host-recover-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const actionsPath = join(root, 'actions.jsonl');
      const receiptsPath = join(root, 'fire-receipts.jsonl');
      writeFileSync(actionsPath, '');
      writeFileSync(receiptsPath, '');

      const nowMs = Date.UTC(2026, 11, 8, 11, 0, 0) + ctx.seed * 60_000;
      const downHost = `worker-s${ctx.seed}`;
      const hqHost = `hq-s${ctx.seed}`;
      const healthyHost = `healthy-s${ctx.seed}`;
      const hosts: HostProbeSnapshot[] = [
        { host: downHost, reachable: false, unreachableSinceMs: nowMs - 15 * 60_000, reason: 'ssh timeout' },
        { host: hqHost, reachable: false, unreachableSinceMs: nowMs - 15 * 60_000, hq: true, reason: 'hq protect' },
        { host: healthyHost, reachable: true },
      ];

      const recovered: string[] = [];
      const tick = runGuardianHostRecoverTick(
        { hosts, nowMs, unreachableAfterMs: 10 * 60_000 },
        {
          recoverHost: (host) => {
            recovered.push(host.host);
            return { ok: true, line: `host-recover ${host.host}` };
          },
          recordAction: (entry) => { appendFileSync(actionsPath, `${JSON.stringify(entry)}\n`); },
          recordReceipt: (entry) => { appendFileSync(receiptsPath, `${JSON.stringify(entry)}\n`); },
        },
      );

      const recordedActions = readFileSync(actionsPath, 'utf8').trim().split('\n').filter(Boolean)
        .map((l) => JSON.parse(l) as { action: string; target: string; ok: boolean });
      const recordedReceipts = readFileSync(receiptsPath, 'utf8').trim().split('\n').filter(Boolean)
        .map((l) => JSON.parse(l) as { action: string; target: string; ok: boolean });

      const actual = {
        recovered,
        recoveredHosts: tick.recoveredHosts,
        skippedHosts: tick.skippedHosts,
        failures: tick.failures,
        outcomes: tick.outcomes.map((o) => [o.action, o.target, o.ok, o.actionRecorded, o.receiptRecorded]),
        actions: recordedActions.map((a) => [a.action, a.target, a.ok]),
        receipts: recordedReceipts.map((r) => [r.action, r.target, r.ok]),
      };
      const expected = {
        recovered: [downHost],
        recoveredHosts: [downHost],
        skippedHosts: [healthyHost],
        failures: [],
        outcomes: [
          ['host-recover', downHost, true, true, true],
          ['host-recover', hqHost, false, true, true],
        ],
        actions: [
          ['host-recover', downHost, true],
          ['host-recover', hqHost, false],
        ],
        receipts: [
          ['host-recover', downHost, true],
          ['host-recover', hqHost, false],
        ],
      };

      ctx.recorder.event('guardian.host-recover', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 2,
        completed: 1,
        hints: 0,
        tasks: 2,
        timeMs: 10,
      });

      return isDeepStrictEqual(actual, expected)
        ? { ok: true }
        : { ok: false, diff: JSON.stringify({ expected, actual }) };
    },
  },
];
