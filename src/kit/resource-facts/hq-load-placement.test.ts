import { expect, test } from 'bun:test';
import { resolveFacts } from './facts.js';
import { hostsFor } from './route.js';
import type { HostFact } from './types.js';

function placementFacts() {
  const hand: HostFact = {
    host: 'synthetic-hand', roles: ['hand'], hq: false, paid: false, paidApproved: false,
    health: 'healthy', priority: 1, ncpu: 4, note: null, source: 'ledger',
  };
  return { ...resolveFacts({ actors: [], policy: null, hqHost: null }), hosts: [{ ...hand, host: 'synthetic-hq', hq: true, priority: 0 }, hand] };
}

test('HQ is ineligible for hand placement and TA launch even when it has the hand role', () => {
  const facts = placementFacts();
  expect(hostsFor('hand-placement', { facts })).toEqual(['synthetic-hand']);
  // A launch goes to a server of headquarters' own install only; what this test asks about is the role.
  expect(hostsFor('ta-launch', { facts, hqSeen: () => 1, hqOwn: () => 1 })).toEqual(['synthetic-hand']);
});
