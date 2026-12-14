import { expect, test } from 'bun:test';
import { existingLandRepair } from '../fleet-conductor/external-goal.js';
import { formLandRepairUnits } from './form-source.js';
import { loadOrgans } from './spec.js';

const spec = loadOrgans().find(organ => organ.name === 'land-repair')!.spec!;
const now = new Date('2026-12-14T05:15:00Z');
const head = '123456789abc123456789abc123456789abc1234';
const prefix = 'LAND-REPAIR-';

function repeatRefusals(prs: number[], at: string, claimed = false, progressAt?: string, receipt: string | null = null) {
  const cells = new Map(prs.map(pr => [`${prefix}${pr}`, { claimedAt: claimed ? '2026-12-14T03:40:00Z' : undefined }]));
  return formLandRepairUnits(spec, now, {
    rows: () => prs.map(pr => ({ pr, head, at, cls: 'review-must-fix', why: 'review failed', nextOwner: null })),
    laneTouched: () => new Set(),
    tried: () => new Set(),
    existingRepair: (pr, oid, current) => existingLandRepair(cells, {}, prefix, pr, oid, {
      now, windowMin: spec.form.repairProgressMin, headCommittedAt: current.headCommittedAt,
    }),
    idleRepair: pr => cells.has(`${prefix}${pr}`) ? `${prefix}${pr}` : undefined,
    greenReceipt: () => receipt,
    needsNewHead: cls => cls === 'review-must-fix',
    pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head, headCommittedAt: progressAt }),
  });
}

test('three unclaimed repair cells are adopted and form three units', async () => {
  const result = await repeatRefusals([51, 52, 53], '2026-12-14T05:05:00Z');
  expect(result).toMatchObject({ form: true, skipped: [], units: [{ id: '51' }, { id: '52' }, { id: '53' }] });
  expect(result.adopted).toEqual([
    { pr: 51, why: 'adopted from idle LAND-REPAIR-51' },
    { pr: 52, why: 'adopted from idle LAND-REPAIR-52' },
    { pr: 53, why: 'adopted from idle LAND-REPAIR-53' },
  ]);
});

test('a claimed but stalled repair adopts an aged FAIL below the floor', async () => {
  const result = await repeatRefusals([51], '2026-12-14T04:00:00Z', true, '2026-12-14T03:45:00Z');
  expect(result).toMatchObject({ form: true, units: [{ id: '51' }] });
  expect(result.reason).toContain('aged-fail override');
});

test('a recent head commit keeps a claimed repair owned', async () => {
  const result = await repeatRefusals([51], '2026-12-14T05:05:00Z', true, '2026-12-14T04:55:00Z');
  expect(result).toMatchObject({
    form: false, units: [], adopted: [], skipped: [{ pr: 51, why: 'repair already owned by LAND-REPAIR-51' }],
  });
});

test('a short-wait FAIL below the floor remains unformed', async () => {
  const result = await repeatRefusals([51], '2026-12-14T05:05:00Z');
  expect(result).toMatchObject({ form: false, units: [{ id: '51' }] });
});

test('one unresolved FAIL outside the formation window still forms', async () => {
  const result = await repeatRefusals([51], '2026-12-14T03:14:00Z');
  expect(result).toMatchObject({ form: true, units: [{ id: '51' }] });
  expect(result.reason).toContain('aged-fail override');
});

test('an out-of-window review FAIL forms despite a same-head GREEN receipt', async () => {
  const result = await repeatRefusals([51], '2026-12-14T03:14:00Z', false, undefined, '51-green');
  expect(result).toMatchObject({ form: true, units: [{ id: '51' }], skipped: [] });
  expect(result.reason).toContain('aged-fail override');
});
