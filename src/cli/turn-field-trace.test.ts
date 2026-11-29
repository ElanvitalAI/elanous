import { describe, expect, test } from 'bun:test';
import { buildQuery } from './logs-cli.js';
import { LogStore } from '../mss/logging/log-store.js';

describe('turn-life callId trace', () => {
  test('exact callId and category are combined before the limit', () => {
    const store = new LogStore(':memory:');
    try {
      for (const [category, callId] of [['turn-life', 'c1'], ['turn-life', 'c10'], ['other', 'c1']]) {
        store.insertBatch([{ rec: { ts: new Date().toISOString(), category, event: 'received', data: { callId } }, surface: 'test' }]);
      }
      const { query, error } = buildQuery({ category: 'turn-life', trace: 'c1', limit: '1' });
      expect(error).toBeUndefined();
      const rows = store.query(query);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.category).toBe('turn-life');
      expect(JSON.parse(rows[0]!.data!).callId).toBe('c1');
      expect(buildQuery({ trace: ' ' }).error).toBeDefined();
    } finally { store.close(); }
  });
});
