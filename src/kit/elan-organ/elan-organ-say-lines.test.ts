import { expect, test } from 'bun:test';
import { organEvents, elanEvents } from './events.js';

const spec = { id: 'demo', title: 'Demo', goal: 'Work', members: [] } as never;
const ctx = { spec, gen: 1, at: 'now', seq0: 0, slotRole: () => 'design' };
test('every emitted move and live fact has a readable single line', () => {
  const moves = ['elect', 'split', 'stage', 'run', 'reap', 'bind', 'unit.blocked'].map(kind => ({ kind, by: 'captain', slot: 's', units: ['u'], why: 'waiting\nfor review', shadow: false })) as never;
  const lines = [...organEvents(moves, ctx), ...elanEvents([
    { kind: 'ended', slot: 's', elan: 'e', role: 'design', units: ['u'], verdict: 'failed', reason: 'no response' },
    { kind: 'refused', slot: 's', role: 'design', by: 'door', why: 'permission denied' },
  ], ctx)];
  for (const line of lines) {
    expect(typeof line.say).toBe('string');
    expect(line.say?.trim()).not.toBe('');
    expect(line.say).not.toMatch(/[\r\n]/);
  }
  expect(lines.slice(-3).map(line => line.say)).toEqual([
    'node failed — u: no response.',
    'signal sent — s: permission denied.',
    'member left — s: permission denied.',
  ]);
});
