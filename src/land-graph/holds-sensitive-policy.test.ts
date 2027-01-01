import { expect, test } from 'bun:test';
import { parseHoldsSensitivePolicy } from './land-graph.js';

test('unreadable holds policy rejects a malformed row rather than dropping a safeguard', () => {
  expect(() => parseHoldsSensitivePolicy('paths:\n  - cls: money\n    re: billing\n  - cls: customer\n    re: 42\n')).toThrow();
});
