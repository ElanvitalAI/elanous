import { expect, test } from 'bun:test';
import { resolveAutoRoute } from './auto-route.js';

test('ambiguous auto route uses Jev by default', async () => {
  const calls: unknown[] = [];
  const route = await resolveAutoRoute({ text: 'Could you help put together an agenda for the team offsite next month?', kind: 'chat' }, {
    provider: 'anthropic', jevDeps: { transport: async request => {
      calls.push(request);
      return { model: 'synthetic', answers: { tier: { type: 'choice', probabilities: { loaded: 0.95 } } } };
    } },
  }, { enabled: true });
  expect(calls).toHaveLength(1);
  expect(route?.tier).toBe('loaded');
  expect(route?.confidence).toBe(0.95);
});

import { routeTierJev } from './task-router.js';
import { readJevSites } from '../kit/jev-decide/sites.js';

test('clear heuristic, failure, timeout and member egress fall back safely', async () => {
  const text = 'Could you help put together an agenda for the team offsite next month?';
  const logs: Record<string, unknown>[] = [];
  let calls = 0;
  const log = (_: string, data: Record<string, unknown>) => logs.push(data);
  const clear = await routeTierJev({ text: 'translate this' }, { transport: async () => { calls++; throw Error(); } });
  expect(clear.source).toBe('heuristic');
  expect(calls).toBe(0);
  const fail = await routeTierJev({ text }, { log, transport: async () => { throw Error('offline'); } });
  expect(fail.source).toBe('fallback');
  // 출처: #46602 synthetic stalled transport. A 5 ms override exercises cancellation without waiting for the site deadline.
  const timeout = await routeTierJev({ text }, { log, transport: () => new Promise(() => {}) }, { timeoutMs: 5 });
  expect(timeout.source).toBe('fallback');
  expect(logs.some(x => x.fallbackReason === 'timeout')).toBe(true);
  let access = 0;
  const denied = await routeTierJev({ text }, { log, peekEndpoint: () => 'https://example.com', resolveAccess: () => { access++; return { ok: false }; } });
  expect(denied.source).toBe('fallback');
  expect(access).toBe(0);
  expect(readJevSites().sites['model-tier.task-tier']?.audience).toBe('member');
});

test('a site timeout above four seconds is still capped by the router budget', async () => {
  const base = readJevSites();
  const row = base.sites['model-tier.task-tier']!;
  // 출처: #46602 R1 sets a site deadline well above the router’s four-second cap.
  const table = { ...base, sites: { ...base.sites, 'model-tier.task-tier': { ...row, timeoutMs: 60_000 } } };
  const started = Date.now();
  const route = await routeTierJev(
    { text: 'Could you help put together an agenda for the team offsite next month?' },
    { table, transport: () => new Promise(() => {}) },
  );
  const elapsed = Date.now() - started;
  expect(route.source).toBe('fallback');
  // 출처: #46602 R1 allows 800 ms for timer scheduling beyond the four-second cap.
  expect(elapsed).toBeLessThan(4_800);
}, 10_000);
