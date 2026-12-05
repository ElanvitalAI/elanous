import { expect, test, spyOn } from 'bun:test';
import { debug } from '../debug/log.js';
import { openSurfaceEventsDb, pruneStaleEvents, recordEvent, recordInboundTurn } from './surface-events.js';

test('replaying an exit receipt is idempotent and retains human-origin entries', () => {
  const db = openSurfaceEventsDb(':memory:');
  const effects: string[] = [];
  const log = spyOn(debug, 'log').mockImplementation((category, event) => {
    if (category === 'memory.signal') effects.push(event);
  });
  try {
    const input = {
      surface: 'context:external', direction: 'outbound' as const, kind: 'exit', text: 'exit receipt',
      refs: JSON.stringify({ eventId: 'exit-a', subscriberId: 'subscriber-a' }), ts: '2026-01-01T00:00:00Z',
    };
    const id = recordEvent(db, input);
    expect(db.query('SELECT COUNT(*) AS n FROM signals').get()).toEqual({ n: 1 });
    expect(recordEvent(db, input)).toBe(id);
    expect(db.query('SELECT COUNT(*) AS n FROM signals').get()).toEqual({ n: 1 });
    expect(db.query('SELECT COUNT(*) AS n FROM external_delivery_receipts').get()).toEqual({ n: 1 });
    expect(effects).toEqual(['routed']);

    const human = recordInboundTurn({ surface: 'cli', userText: 'human note', origin: 'human', now: () => '2026-01-01T00:00:00Z', db })!;
    const fixture = recordInboundTurn({ surface: 'cli', userText: 'fixture note', origin: 'test-fixture', now: () => '2026-01-01T00:00:00Z', db })!;
    const expired = recordInboundTurn({ surface: 'cli', userText: 'old human note', origin: 'human', now: () => '2024-01-01T00:00:00Z', db })!;
    db.query('UPDATE events SET importance = 1 WHERE id IN (?, ?, ?)').run(human, fixture, expired);
    pruneStaleEvents(db, { nowExpr: '2026-05-01T00:00:00Z' });
    expect(db.query('SELECT COUNT(*) AS n FROM events WHERE id = ?').get(human)).toEqual({ n: 1 });
    expect(db.query('SELECT COUNT(*) AS n FROM events WHERE id = ?').get(fixture)).toEqual({ n: 0 });
    expect(db.query('SELECT COUNT(*) AS n FROM events WHERE id = ?').get(expired)).toEqual({ n: 0 });
    expect(recordEvent(db, input)).toBe(id);
    expect(effects).toEqual(['routed']);
  } finally {
    log.mockRestore();
    db.close();
  }
});
