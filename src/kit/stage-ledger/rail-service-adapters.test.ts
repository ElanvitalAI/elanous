import { describe, expect, test } from 'bun:test';
import {
  reconcileRailParkReceipt,
  type RailParkReceipt,
  type RailParkWork,
} from './rail-service-adapters.js';

const parked = {
  schema: 'rail-park@1',
  service: 'job-desk',
  workId: 'job-41',
  startedVersion: 'release-a',
  epoch: 7,
  checkpointRef: 'checkpoints/job-41/7',
  state: 'parked',
  receipt: null,
} as const satisfies RailParkWork;

const receiptForParked = {
  schema: 'rail-park@1',
  service: 'job-desk',
  workId: 'job-41',
  startedVersion: 'release-a',
  epoch: 7,
  checkpointRef: 'checkpoints/job-41/7',
} as const;

function reload<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('rail-park@1 service adapter contract', () => {
  const cases = [
    {
      receipt: { ...receiptForParked, kind: 'terminal', resultRef: 'results/job-41' },
      expected: {
        schema: 'rail-park@1', service: 'job-desk', workId: 'job-41', startedVersion: 'release-a',
        state: 'terminal', epoch: 7, checkpointRef: 'checkpoints/job-41/7',
        receipt: {
          schema: 'rail-park@1', service: 'job-desk', workId: 'job-41', startedVersion: 'release-a',
          kind: 'terminal', epoch: 7, checkpointRef: 'checkpoints/job-41/7', resultRef: 'results/job-41',
        },
      },
    },
    {
      receipt: { ...receiptForParked, kind: 'resume' },
      expected: {
        schema: 'rail-park@1', service: 'job-desk', workId: 'job-41', startedVersion: 'release-a',
        state: 'resumed', epoch: 8, checkpointRef: 'checkpoints/job-41/7',
        receipt: {
          schema: 'rail-park@1', service: 'job-desk', workId: 'job-41', startedVersion: 'release-a',
          kind: 'resume', epoch: 7, checkpointRef: 'checkpoints/job-41/7',
        },
      },
    },
    {
      receipt: { ...receiptForParked, kind: 'requeue' },
      expected: {
        schema: 'rail-park@1', service: 'job-desk', workId: 'job-41', startedVersion: 'release-a',
        state: 'requeued', epoch: 8, checkpointRef: null,
        receipt: {
          schema: 'rail-park@1', service: 'job-desk', workId: 'job-41', startedVersion: 'release-a',
          kind: 'requeue', epoch: 7, checkpointRef: 'checkpoints/job-41/7',
        },
      },
    },
  ] as const satisfies ReadonlyArray<{ receipt: RailParkReceipt; expected: RailParkWork }>;

  for (const { receipt, expected } of cases) {
    test(`persists work identity and applies ${receipt.kind} once across reload`, () => {
      const work = reload(parked);
      const result = reconcileRailParkReceipt(work, receipt);
      expect(result.effect).toBe('applied');
      expect(work).toEqual(parked);
      const persisted = reload(result.work);
      expect(persisted).toEqual(expected);
      const replay = reconcileRailParkReceipt(persisted, reload(receipt));
      expect(replay).toEqual({ effect: 'duplicate', work: expected });
      expect(replay.work).toBe(persisted);
    });
  }

  test('rejects receipts for a different service, work, starting version, epoch or checkpoint', () => {
    const receipt = { ...receiptForParked, kind: 'resume' } as const;
    for (const wrong of [
      { ...receipt, service: 'mission-worker' },
      { ...receipt, workId: 'job-42' },
      { ...receipt, startedVersion: 'release-b' },
      { ...receipt, epoch: 6 },
      { ...receipt, epoch: 8 },
      { ...receipt, checkpointRef: 'checkpoints/job-41/6' },
    ]) {
      expect(reconcileRailParkReceipt(parked, wrong)).toEqual({ effect: 'mismatch', work: parked });
    }
  });

  test('does not replace a settled receipt with a conflicting disposition or result', () => {
    const receipt = { ...receiptForParked, kind: 'terminal', resultRef: 'results/job-41' } as const;
    const { work } = reconcileRailParkReceipt(parked, receipt);
    expect(reconcileRailParkReceipt(work, { ...receipt, resultRef: 'results/other' }))
      .toEqual({ effect: 'conflict', work });
    expect(reconcileRailParkReceipt(work, { ...receiptForParked, kind: 'requeue' }))
      .toEqual({ effect: 'conflict', work });
  });
});
