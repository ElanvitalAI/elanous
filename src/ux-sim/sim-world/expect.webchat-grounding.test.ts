import { expect, test } from 'bun:test';
import { judgeSimWorldScenario, parseSimWorldExpectTable, resolveSimWorldExpectation } from './expect.js';

const webchatRows = JSON.stringify({
  schema: 1,
  entries: {
    'webchat-grounding/WC-C1': { expect: 'green', greenSince: '2026-11-21', reason: 'credential-less SSE failure' },
    'webchat-grounding/WC-C2': { expect: 'green', greenSince: '2026-11-21', reason: 'key-less market quote' },
    'webchat-grounding/WC-C3': { expect: 'green', greenSince: '2026-11-21', reason: 'share egress masking' },
  },
});

test('webchat grounding rows keep green and regression verdicts for both engines', () => {
  const table = parseSimWorldExpectTable(webchatRows, { knownWorlds: ['webchat-grounding'] });
  for (const id of ['WC-C1', 'WC-C2', 'WC-C3']) {
    for (const engine of ['legacy', 'graph'] as const) {
      const row = resolveSimWorldExpectation(table, null, 'webchat-grounding', id, engine);
      expect(judgeSimWorldScenario({ ...row, actual: 'pass', observedReason: null })).toBe('pass');
      expect(judgeSimWorldScenario({ ...row, actual: 'fail', observedReason: null })).toBe('regression');
    }
  }
});

test('unregistered world prefixes remain invalid', () => {
  expect(() => parseSimWorldExpectTable(webchatRows, { knownWorlds: ['memory'] })).toThrow();
});
