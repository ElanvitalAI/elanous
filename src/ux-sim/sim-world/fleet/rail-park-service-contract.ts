// RAIL-PARK-SERVICE-ADAPTERS-1 — durable service receipts across rail transitions.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  reconcileRailParkReceipt,
  type RailParkReceipt,
  type RailParkWork,
} from '../../../kit/stage-ledger/rail-service-adapters.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-PARK-SERVICE-CONTRACT',
    title: 'Durable service receipts preserve work identity across rail transitions',
    async run(ctx) {
      const position = {
        schema: 'rail-park@1', service: 'mission-worker', workId: 'mission-12',
        startedVersion: 'build-before-install', epoch: 4, checkpointRef: 'checkpoints/mission-12/4',
      } as const;
      const parked: RailParkWork = { ...position, state: 'parked', receipt: null };
      const expectedIdentity = {
        schema: 'rail-park@1', service: 'mission-worker', workId: 'mission-12',
        startedVersion: 'build-before-install',
      } as const;
      const expectedPosition = { ...expectedIdentity, epoch: 4, checkpointRef: 'checkpoints/mission-12/4' } as const;
      const cases = [
        {
          receipt: { ...position, kind: 'terminal', resultRef: 'results/mission-12' },
          expected: {
            ...expectedIdentity, state: 'terminal', epoch: 4, checkpointRef: 'checkpoints/mission-12/4',
            receipt: { ...expectedPosition, kind: 'terminal', resultRef: 'results/mission-12' },
          },
        },
        {
          receipt: { ...position, kind: 'resume' },
          expected: {
            ...expectedIdentity, state: 'resumed', epoch: 5, checkpointRef: 'checkpoints/mission-12/4',
            receipt: { ...expectedPosition, kind: 'resume' },
          },
        },
        {
          receipt: { ...position, kind: 'requeue' },
          expected: {
            ...expectedIdentity, state: 'requeued', epoch: 5, checkpointRef: null,
            receipt: { ...expectedPosition, kind: 'requeue' },
          },
        },
      ] as const satisfies ReadonlyArray<{ receipt: RailParkReceipt; expected: RailParkWork }>;

      for (const { receipt, expected } of cases) {
        const result = reconcileRailParkReceipt(parked, receipt);
        const file = join(ctx.universeRoot, `${receipt.kind}.json`);
        await writeFile(file, JSON.stringify(result.work));
        const persisted = JSON.parse(await readFile(file, 'utf8')) as RailParkWork;
        const replay = reconcileRailParkReceipt(persisted, { ...receipt });
        const observed = { effect: result.effect, persisted, replayEffect: replay.effect, replayWork: replay.work };
        const target = { effect: 'applied', persisted: expected, replayEffect: 'duplicate', replayWork: expected };
        ctx.recorder.event('rail-park.reconcile', { kind: receipt.kind, ...observed });
        if (!isDeepStrictEqual(observed, target)) {
          return { ok: false, diff: `${receipt.kind}: expected ${JSON.stringify(target)}; observed ${JSON.stringify(observed)}` };
        }
      }
      return { ok: true };
    },
  },
];
