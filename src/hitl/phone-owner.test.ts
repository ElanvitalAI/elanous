import { expect, test } from 'bun:test';
import { ownerRequest } from '../nexus/api/hitl-phone-channel.js';

test('only owner requests are eligible for the app phone', () => {
  expect(ownerRequest({ agentKind: 'program' })).toBe(true);
  expect(ownerRequest({ agentKind: 'seat' })).toBe(false);
  expect(ownerRequest({ agentKind: 'SEAT-AGENT' })).toBe(false);
  expect(ownerRequest({ agentKind: 'seat_request' })).toBe(false);
  expect(ownerRequest({ asksOwner: false })).toBe(false);
  expect(ownerRequest({ callsOwnPhones: false })).toBe(false);
});
