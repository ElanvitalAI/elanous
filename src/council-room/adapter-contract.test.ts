import { expect, test } from 'bun:test';
import { checkRoomAdapter, renderWithAdapter, type RoomAdapter } from './adapter-contract.js';
import { buildRoomView } from './view.js';

const view = buildRoomView([{ speaker: 'TC', at: '2026-12-16T21:11:00Z', metrics: [{ name: 'queue', value: 2 }], prescription: 'review', owner: 'TC', stage: 'land' }],
  { mode: 'live', dimension: '3d', surface: 'pwa' });

test('only a permissive license attached as an adapter or plugin passes', () => {
  expect(checkRoomAdapter({ id: 'pixel-office', kind: 'adapter', license: 'MIT' })).toEqual({ ok: true });
  expect(checkRoomAdapter({ id: 'town', kind: 'plugin', license: 'Apache-2.0' })).toEqual({ ok: true });
  expect(checkRoomAdapter({ id: 'town', kind: 'plugin', license: 'GPL-3.0' })).toEqual({ ok: false, reason: 'license GPL-3.0 is not on the allow list' });
  expect(checkRoomAdapter({ id: 'town', kind: 'plugin', license: '' })).toEqual({ ok: false, reason: 'license (none) is not on the allow list' });
  expect(checkRoomAdapter({ id: 'town', kind: 'core' as never, license: 'MIT' }).ok).toBe(false);
});

test('an adapter receives view@1 it cannot mutate, and an unlicensed one is never called', () => {
  let called = 0;
  const ok: RoomAdapter = { id: 'pixel-office', kind: 'adapter', license: 'MIT', render: v => { called++; return v.turns.length; } };
  expect(renderWithAdapter(ok, view)).toBe(1);
  const greedy: RoomAdapter = { id: 'x', kind: 'adapter', license: 'MIT', render: v => { (v.turns as unknown[]).push('invented'); return 0; } };
  expect(() => renderWithAdapter(greedy, view)).toThrow();
  expect(view.turns).toHaveLength(1);
  const bad: RoomAdapter = { id: 'y', kind: 'plugin', license: 'AGPL-3.0', render: () => { called++; return 0; } };
  expect(() => renderWithAdapter(bad, view)).toThrow('council-room adapter y: license AGPL-3.0 is not on the allow list');
  expect(called).toBe(1);
});
