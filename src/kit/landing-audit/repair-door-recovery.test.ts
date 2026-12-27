import { expect, test } from 'bun:test';
import { heldBack, settleActs, type Door, type DoorStop } from './doors.js';
import type { ActRow } from './index.js';

const p: DoorStop = { after: 2, probe_hours: 6, owner: 'TC', severity: 'P1' };
const hour = 3_600_000, start = Date.parse('2026-12-23T13:24:00Z');
const door: Door = { act: 'repair-goal', cause: 'timeout', times: 2, tried_at: new Date(start).toISOString(), all: true, prs: ['49508@21990978ccd4', '51307@8f94f671a964'] };
const act = (pr: number, head: string, rc: number | null | undefined, out = ''): ActRow => ({ class: 'pregate-red', act: 'repair-goal', pr, head, host: null, owner: 'TC', argv: [], rc, out });
const a = (rc: number | null | undefined, out = '') => act(49508, '21990978ccd4' + 'a'.repeat(28), rc, out);

test('repair timeout stays open on silence, different failures and unrelated success; a successful held PR closes it', () => {
  expect(settleActs([door], [], start + 13 * hour, p)).toEqual([door]);
  expect(settleActs([door], [a(undefined)], start + 13 * hour, p)).toEqual([door]);
  expect(settleActs([door], [act(1, 'a'.repeat(40), 0)], start + 13 * hour, p)).toEqual([door]);
  const changed = settleActs([door], [a(2, 'refused')], start + 6 * hour, p);
  expect(changed.find(d => d.cause === 'timeout')?.tried_at).toBe(new Date(start + 6 * hour).toISOString());
  expect(heldBack(changed, [a(undefined)], start + 6 * hour + 1, p).size).toBe(1);
  expect(settleActs(changed, [a(0, 'routed')], start + 12 * hour, p).some(d => d.cause === 'timeout')).toBe(false);
});

test('global repair pause clears when a six-hour probe succeeds after tracked heads disappear', () => {
  const initial = settleActs([], [a(null), act(51307, '8f94f671a964' + 'b'.repeat(28), null)], start, p);
  const stopped = settleActs(initial, [a(null), act(51307, '8f94f671a964' + 'b'.repeat(28), null)], start + hour, p);
  expect(stopped).toEqual([{ ...door, tried_at: new Date(start + hour).toISOString() }]);
  const probe = act(70000, 'c'.repeat(40), undefined);
  const other = act(49508, 'f'.repeat(40), undefined);
  expect(heldBack(stopped, [probe, other], start + 7 * hour - 1, p).size).toBe(2);
  const held = heldBack(stopped, [probe, other], start + 7 * hour, p);
  expect(held.has(probe)).toBe(false);
  expect(held.has(other)).toBe(true);
  const recovered = settleActs(stopped, [{ ...probe, rc: 0, out: 'routed' }], start + 7 * hour, p);
  expect(recovered).toEqual([]);
  expect(heldBack(recovered, [probe, other], start + 7 * hour, p).size).toBe(0);
});

test('an all-PR repair saturation clears after the probe window only for its receiver', () => {
  const saturated: Door = { act: 'repair-goal', cause: 'receiver-saturated TC', times: 2, tried_at: new Date(start).toISOString(), all: true, prs: ['49508@21990978ccd4'] };
  const otherPr = act(70000, 'c'.repeat(40), 0, 'routed');
  const otherOwner = { ...otherPr, owner: 'GATE-DESK' };
  expect(settleActs([saturated], [otherPr], start + 13 * hour, p)).toEqual([]);
  expect(settleActs([saturated], [otherOwner], start + 13 * hour, p)).toEqual([saturated]);
});
