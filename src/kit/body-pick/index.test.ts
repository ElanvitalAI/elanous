import { expect, test } from 'bun:test';
import { BodyRoomLedger, pickLightestBody, type BodyOffer } from './index.js';

const bodies: BodyOffer[] = [
  { kind: 'subagent', rank: 0, tools: ['read'], available: true, memoryMb: 2, seats: 1 },
  { kind: 'child-harness', rank: 1, tools: ['read', 'review'], available: true, memoryMb: 4, seats: 1 },
];

test('picks the lightest capable body without naming a kind', () => {
  expect(pickLightestBody(bodies, { tools: ['read'], memoryMb: 1, seats: 1 }, { memoryMb: 4, seats: 1 })).toMatchObject({ status: 'picked', body: { kind: 'subagent' }, reason: 'lightest-capable: subagent' });
  expect(pickLightestBody(bodies, { tools: ['review'], memoryMb: 1, seats: 1 }, { memoryMb: 4, seats: 1 }).body?.kind).toBe('child-harness');
});

test('waits when the capable body has no room and allows unrelated work to continue', () => {
  expect(pickLightestBody(bodies, { tools: ['read'], memoryMb: 3, seats: 1 }, { memoryMb: 2, seats: 1 })).toMatchObject({ status: 'wait' });
  expect(pickLightestBody(bodies, { tools: ['review'], memoryMb: 1, seats: 1 }, { memoryMb: 4, seats: 1 }).status).toBe('picked');
});

test('records a named reason for a heavier promotion', () => {
  const stopped = bodies.map(body => body.kind === 'subagent' ? { ...body, available: false } : body);
  expect(pickLightestBody(stopped, { tools: ['read'], memoryMb: 1, seats: 1 }, { memoryMb: 4, seats: 1 }, 'subagent stopped')).toMatchObject({ status: 'picked', body: { kind: 'child-harness' }, reason: 'promoted to child-harness: subagent stopped' });
});

test('reserves and releases each part resources', () => {
  const ledger = new BodyRoomLedger({ memoryMb: 4, seats: 1 });
  expect(ledger.reserve({ memoryMb: 4, seats: 1 })).toBe(true);
  expect(ledger.canReserve({ memoryMb: 1, seats: 1 })).toBe(false);
  ledger.release({ memoryMb: 4, seats: 1 });
  expect(ledger.canReserve({ memoryMb: 1, seats: 1 })).toBe(true);
});
