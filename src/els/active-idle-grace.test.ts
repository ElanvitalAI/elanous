import { expect, test } from 'bun:test';
import { activeIdleGraceMsFrom, createActiveIdleGrace, readActiveIdleGraceMs, ACTIVE_IDLE_GRACE_MS } from './active-idle-grace.js';
import { layoutSpaceList, spaceTabKey, type SpaceTabRow } from './space-tabs-view.js';

const row = (pane: string, state: string): SpaceTabRow => ({ pane, wsId: 'w', workspace: 'alpha', title: pane, state });
const plain = (line: string): string => line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

test('working → idle stays in the same journal row slot and Active only retains it for exactly 60 seconds', () => {
  let clock = 10_000;
  const grace = createActiveIdleGrace(() => clock);
  const initial = [row('p1', 'working'), row('p2', 'idle'), row('p3', 'working')];
  grace.observe(initial);
  const before = layoutSpaceList(initial, 'p1', 32, 16).lines.map(plain);
  const afterRows = [row('p1', 'idle'), row('p2', 'idle'), row('p3', 'working')];
  clock += 1_000;
  grace.observe(afterRows);
  const after = layoutSpaceList(afterRows, 'p1', 32, 16).lines.map(plain);
  const rowIndex = (lines: string[], pane: string) => lines.findIndex((line) => line.includes(pane));
  expect(rowIndex(after, 'p1')).toBe(rowIndex(before, 'p1'));
  expect(after[rowIndex(after, 'p1')]).toContain('⚪');

  const recent = new Set([spaceTabKey(afterRows[0]!)]);
  const filtered = layoutSpaceList(afterRows, 'p3', 32, 16, undefined, 0, [], undefined, 'grouped', undefined, undefined, new Map(), true, undefined, new Map(), recent).lines.map(plain);
  expect(filtered.some((line) => line.includes('p1'))).toBe(true);
  expect(filtered.find((line) => line.startsWith(' ◉ Active'))).toContain('2');

  clock += ACTIVE_IDLE_GRACE_MS - 1;
  grace.observe(afterRows);
  expect(grace.has(afterRows[0]!)).toBe(true);
  clock += 1;
  expect(grace.has(afterRows[0]!)).toBe(false);
  const expired = layoutSpaceList(afterRows, 'p3', 32, 16, undefined, 0, [], undefined, 'grouped', undefined, undefined, new Map(), true, undefined, new Map(), new Set()).lines.map(plain);
  expect(expired.some((line) => line.includes('p1'))).toBe(false);
});

test('a person-wait mark keeps its existing group priority while ordinary activity changes stay in journal order', () => {
  const waiting = { ...row('p2', 'idle'), seatState: 'WAITING_APPROVAL' as const };
  const rows = [row('p1', 'working'), waiting, row('p3', 'idle')];
  const before = layoutSpaceList(rows, 'p1', 32, 16).lines.map(plain);
  const after = layoutSpaceList([row('p1', 'idle'), waiting, row('p3', 'idle')], 'p1', 32, 16).lines.map(plain);
  const rowIndex = (lines: string[], pane: string) => lines.findIndex((line) => line.includes(pane));
  expect(rowIndex(before, 'p2')).toBeLessThan(rowIndex(before, 'p1'));
  expect(rowIndex(after, 'p2')).toBeLessThan(rowIndex(after, 'p1'));
  expect(rowIndex(before, 'p1')).toBe(rowIndex(after, 'p1'));
});

test('only an observed working → idle edge starts grace; a pane absent from a poll has no synthetic edge', () => {
  let clock = 0;
  const grace = createActiveIdleGrace(() => clock);
  const idle = row('p1', 'idle');
  grace.observe([idle]);
  expect(grace.has(idle)).toBe(false);
  grace.observe([row('p1', 'working')]);
  grace.observe([]);
  clock += 1;
  grace.observe([idle]);
  expect(grace.has(idle)).toBe(false);
});

test('active_idle_grace_ms loads 60_000 from graphs/policies/els-sidetab-order.yaml and rejects malformed packs', () => {
  expect(readActiveIdleGraceMs()).toBe(60_000);
  expect(() => activeIdleGraceMsFrom(null)).toThrow();
  expect(() => activeIdleGraceMsFrom({})).toThrow();
  expect(() => activeIdleGraceMsFrom({ active_idle_grace_ms: -1 })).toThrow();
});
