import { expect, test } from 'bun:test';
import { healthStrip, healthWarnings, summaryLine, type HomeBody } from './desktop-home';

test('Home scene: a failed worker source is not presented as a quiet system', () => {
  const home: HomeBody = {
    ok: true,
    at: '2026-12-03T14:00:00Z',
    needsYou: { source: 'decisions', ok: true, items: [], total: 0 },
    working: {
      workers: { source: 'worker-registry', ok: false, items: [], total: 0, error: 'unavailable' },
      elans: { source: 'elan-ledger', ok: true, items: [], total: 0 },
    },
    noticed: { source: null, ok: true, items: [], total: 0 },
  };
  const health = healthStrip(home, [], 15);
  expect(health.map((item) => `${item.label}:${item.status}`)).toEqual(['Elanous is running:ok', '1 panel could not load:need']);
  expect(summaryLine(home, healthWarnings(health))).toBe('Some activity could not be checked. Nothing needs you. 1 thing needs a look.');
});
