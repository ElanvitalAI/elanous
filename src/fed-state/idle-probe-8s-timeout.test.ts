import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readIdleCells } from './idle-kpi-live.js';

test('idle snapshot reads only current ownership and the latest writer boundary', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE assignments (version TEXT, feature_id TEXT, owner TEXT, status TEXT);
      CREATE TABLE events (seq INTEGER PRIMARY KEY, version TEXT, feature_id TEXT, field TEXT, "to" TEXT);
      INSERT INTO assignments VALUES ('v', 'a', 'A', 'yellow'), ('v', 'b', NULL, 'yellow'), ('v', 'c', 'C', 'green');
      INSERT INTO events VALUES (1, 'v', 'a', 'writer', '{"seat":"OLD"}'),
        (2, 'v', 'a', 'claim', NULL), (3, 'v', 'b', 'writer', '{"seat":"B"}'),
        (4, 'v', 'c', 'writer', '{"seat":"IGNORED"}');`);
    expect(readIdleCells(db)).toEqual([
      { owner: 'A', status: 'yellow', writer: undefined },
      { owner: null, status: 'yellow', writer: 'B' },
      { owner: 'C', status: 'green', writer: undefined },
    ]);
  } finally { db.close(); }
});
