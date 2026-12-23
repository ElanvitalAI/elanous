import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { takesSlot } from './graph-nodes.js';
import { claimSlotScene, openPrDedupScene } from '../../ux-sim/sim-world/supervisors/mission-harvest-claim-slot-dedup.js';

test('MISSION-HARVEST-CLAIM-NO-SLOT · 5 slots · 2 live batches ⊕ 3 done-claim missions → room 3 (was 0)', async () => {
  expect(await claimSlotScene(tmpdir())).toMatchObject({ before: 0, after: 3, cap: 5, placed: 2, ended: 3 });   // 출처: #47133 장면 — 12-17 06:56 msb1 실측 꼴(cap 5 · 지휘자 묶음 2 · done-claim 3)
});
test('MISSION-HARVEST-CLAIM-NO-SLOT · a running claimed mission keeps its slot', async () => {
  expect(await claimSlotScene(tmpdir(), { running: true })).toMatchObject({ after: 2, placed: 3, ended: 3 });
});
for (const via of ['ancestor', 'patch-id'] as const) {
  test(`MISSION-HARVEST-OPEN-PR-DEDUP · head in open PR (${via}) → linked · 0 new PRs`, async () => {
    const s = await openPrDedupScene(tmpdir(), via);
    expect(s).toMatchObject({ ships: 0, linked: 1, pr: 46946, status: 'done' });
    expect(s.evidence[0]).toContain('pr:#46946');
  });
}
test('MISSION-HARVEST-OPEN-PR-DEDUP · a failed PR read · an unreadable snapshot hold the harvest (no ship · read again)', async () => {
  expect(await openPrDedupScene(tmpdir(), 'error')).toMatchObject({ ships: 0, linked: 0, unread: 1, status: 'placed' });
  expect(await openPrDedupScene(tmpdir(), 'snapshot-error')).toMatchObject({ ships: 0, linked: 0, unread: 1, status: 'placed' });
  // the live shape (#47133 r1b): lenient openPrs = [] but the strict harvest read has no snapshot → still held
  expect(await openPrDedupScene(tmpdir(), 'strict-missing')).toMatchObject({ ships: 0, linked: 0, unread: 1, status: 'placed' });
});
test('MISSION-HARVEST-CLAIM-NO-SLOT · a mission resumed outside the conductor takes its slot again', async () => {
  expect(await claimSlotScene(tmpdir(), { resume: true })).toMatchObject({ after: 2, ended: 2 });
});
test('MISSION-HARVEST-OPEN-PR-DEDUP · head not in the PR · no PR naming the cell → ships as before', async () => {
  expect(await openPrDedupScene(tmpdir(), 'absent')).toMatchObject({ ships: 1, linked: 0 });
  expect(await openPrDedupScene(tmpdir(), 'no-candidate')).toMatchObject({ ships: 1, linked: 0 });
});
test('MISSION-HARVEST-CLAIM-NO-SLOT · takesSlot: ended adopted row frees · cleared endedAt (relaunch/resume) takes it again', () => {
  const row = { adopted: { cell: 'C', branch: 'b', checkout: '~/c', base: 'origin/main', seat: 'OP', endedAt: '2026-12-16T00:00:00Z' } };
  expect(takesSlot(row)).toBe(false);
  delete (row.adopted as { endedAt?: string }).endedAt;
  expect(takesSlot(row)).toBe(true);
  expect(takesSlot({})).toBe(true);
});
test('SHIP-WAITS-NOT-LOST · finished work that waits for its PR takes no slot', () => {
  expect(takesSlot({ shipping: true })).toBe(false);
});
