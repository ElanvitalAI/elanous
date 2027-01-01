import { expect, test } from 'bun:test';
import { actCause, heldBack, settleActs, type Door, type DoorStop } from './doors.js';
import type { ActRow } from './index.js';

const policy: DoorStop = { after: 2, probe_hours: 6, owner: 'TC', severity: 'P1' };
const door: Door = { act: 'wait-notice', cause: 'receiver-saturated TRAIN-MANAGER', times: 2, tried_at: '2026-12-23T15:24:00.000Z', all: true, prs: ['50715@', '47868@'] };
const act = (rc: number | null, out: string): ActRow => ({ act: 'wait-notice', class: 'train-queue', pr: 50715, head: '', host: null, owner: 'TRAIN-MANAGER', argv: [], rc, out });

test('a saturated door cannot resolve without a successful answer even after two probes', () => {
  const now = Date.parse('2026-12-24T04:24:00Z');
  expect(settleActs([door], [], now, policy)).toEqual([door]);
  expect(settleActs([door], [act(null, 'timeout')], now, policy).some(d => d.cause === door.cause)).toBe(true);
  expect(settleActs([door], [act(0, 'receiver saturated · digest only')], now, policy).some(d => d.cause === door.cause)).toBe(true);
  expect(settleActs([door], [act(0, 'posted')], now, policy)).toEqual([]);
});

test('a stopped saturated door stays open without a confirming attempt', () => {
  const door = { act: 'wait-notice', cause: 'receiver-saturated GATE-DESK', times: 2, tried_at: '2026-12-23T11:27:00.000Z', all: true, prs: ['49512@7457f67d8a51', '51113@7e439ed9e329'] };
  expect(settleActs([door], [], Date.parse('2026-12-24T00:00:00Z'), { after: 2, probe_hours: 6, owner: 'TC', severity: 'P1' })).toEqual([door]);
});

test('pregate-head review-must-open is a per-PR hold, not a broken door, and drains legacy stops', () => {
  const now = Date.parse('2026-12-30T05:00:00Z');
  const pregate = (pr: number, rc: ActRow['rc'], out: string): ActRow =>
    ({ act: 'pregate-head', class: 'stale-receipt', pr, head: 'a'.repeat(40), host: null, owner: 'GATE-DESK', argv: [], rc, out });
  const reviewHold = pregate(62553, 1, 'review-must-open: PR #62553 head ' + 'a'.repeat(40) + ' review FAIL must 1');
  expect(actCause(reviewHold)).toBeNull();
  expect(settleActs([], [reviewHold], now, policy)).toEqual([]);

  const legacyStopped: Door = {
    act: 'pregate-head',
    cause: 'review-must-open',
    times: 7,
    tried_at: '2026-12-30T00:00:00.000Z',
    all: false,
    prs: ['62553@aaaaaaaaaaaa'],
  };
  expect(heldBack([legacyStopped], [reviewHold, pregate(59421, undefined, '')], now + 60_000, policy).size).toBe(0);
  expect(settleActs([legacyStopped], [], now + 60_000, policy)).toEqual([]);
  expect(settleActs([], [pregate(59421, null, 'timeout')], now, policy).some(d => d.act === 'pregate-head' && d.cause === 'timeout')).toBe(true);
});
