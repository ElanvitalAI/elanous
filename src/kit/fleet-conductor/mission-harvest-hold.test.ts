import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { expiredHarvest } from '../../ux-sim/sim-world/supervisors/harvest-respect-hold.js';

test('expired claim · [hold] in title or first body line blocks GREEN', async () => {
  expect((await expiredHarvest(tmpdir(), '[hold] work', '', true)).writes).toEqual([]);
  expect((await expiredHarvest(tmpdir(), 'work', 'wait [hold]\r\ntext', false)).writes).toEqual([]);
});
test('expired claim · ready --undo stays draft', async () => {
  expect((await expiredHarvest(tmpdir(), 'work', '', true)).writes).toEqual([]);
});
test('expired claim · ready GREEN queues unless this head was dropped', async () => {
  expect((await expiredHarvest(tmpdir(), 'work', 'ok\n[hold]', false, '111111111111')).writes).toEqual(['46915|p1']);
  expect((await expiredHarvest(tmpdir(), 'work', '', false, 'abcdef123456')).writes).toEqual([]);
});

test('stacked draft · merged parent and fresh GREEN allow one ready and enqueue', async () => {
  expect(await expiredHarvest(tmpdir(), 'work', '', true, undefined, 'stacked')).toEqual({ writes: ['ready', '46915|p1'], reasons: [] });
});
test('stacked draft · converted_to_draft after ready stops pending lane retries', async () => {
  expect(await expiredHarvest(tmpdir(), 'work', '', true, undefined, 'undo')).toEqual({ writes: ['ready', 'lane failed'], reasons: ['converted_to_draft'] });
});

for (const mode of ['existing', 'legacy', 'existing-stack'] as const) {
  test(`expired claim · ${mode} draft without harvest provenance stays off the lane`, async () => {
    expect(await expiredHarvest(tmpdir(), 'work', '', true, undefined, mode)).toEqual({
      writes: [], reasons: ['draft-without-harvest-ready-record'],
    });
  });
}

for (const [mode, initialDraft, reason] of [
  ['old-lane', true, 'draft-without-harvest-ready-record'],
  ['old-ready', false, 'converted_to_draft'],
  ['old-stack', true, 'draft-without-harvest-ready-record'],
] as const) {
  test(`pre-upgrade ledger · ${mode} survives legacy ship without ready or enqueue`, async () => {
    expect(await expiredHarvest(tmpdir(), 'work', '', initialDraft, undefined, mode)).toEqual({
      writes: [], reasons: [reason],
    });
  });
}
