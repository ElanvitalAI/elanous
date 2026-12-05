import { expect, test, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { recordExternalEvent } from '../context-bus/external-events.js';
import { openSurfaceEventsDb, pruneStaleEvents, recordEvent, recordInboundTurn } from './surface-events.js';

test('replaying an exit receipt is idempotent and pruning retains human-origin entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-replay-sim-'));
  const db = openSurfaceEventsDb(join(root, 'events.db'));
  const effects: string[] = [];
  const log = spyOn(debug, 'log').mockImplementation((category, event) => { if (category === 'memory.signal') effects.push(event); });
  try {
    const refs = JSON.stringify({ eventId: 'exit-1', subscriberId: 'subscriber-1' });
    const input = { surface: 'context:external', direction: 'outbound' as const, kind: 'exit', text: 'exit', refs, ts: '2026-01-01T00:00:00Z' };
    const first = recordEvent(db, input);
    expect(recordEvent(db, input)).toBe(first);
    const human = recordInboundTurn({ surface: 'cli', userText: 'human note', origin: 'human', now: () => '2026-01-01T00:00:00Z', db });
    const fixture = recordInboundTurn({ surface: 'cli', userText: 'fixture note', origin: 'test-fixture', now: () => '2026-01-01T00:00:00Z', db });
    const expiredHuman = recordInboundTurn({ surface: 'cli', userText: 'expired human note', origin: 'human', now: () => '2024-01-01T00:00:00Z', db });
    db.prepare('UPDATE events SET importance = 1 WHERE id IN (?, ?, ?)').run(human!, fixture!, expiredHuman!);
    pruneStaleEvents(db, { nowExpr: '2026-05-01T00:00:00Z' });
    expect(recordEvent(db, input)).toBe(first);
    expect(recordExternalEvent({ origin: 'release-graph', kind: 'exit', summary: 'exit', source: 'elanous://exit/1', delivery: { eventId: 'exit-1', subscriberId: 'subscriber-1' } }, { db })).toBe(first);
    expect(effects).toEqual(['routed']);
    expect(db.query('SELECT COUNT(*) AS n FROM signals').get()).toEqual({ n: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM external_delivery_receipts WHERE event_id = 'exit-1' AND subscriber_id = 'subscriber-1'").get()).toEqual({ n: 1 });
    const humanEvents = db.query("SELECT text FROM events WHERE text LIKE '%human note%'").all();
    const humanArchive = db.query("SELECT text FROM human_origin_archive WHERE text LIKE '%human note%'").all();
    expect(humanEvents.length + humanArchive.length).toBe(1);
    expect(db.query('SELECT COUNT(*) AS n FROM events WHERE id = ?').get(fixture)).toEqual({ n: 0 });
    expect(db.query('SELECT COUNT(*) AS n FROM events WHERE id = ?').get(expiredHuman)).toEqual({ n: 0 });
    const ordinary = { surface: 'context:external', direction: 'outbound' as const, kind: 'exit', text: 'ordinary event', refs: '{invalid' };
    expect(recordEvent(db, ordinary)).not.toBe(recordEvent(db, ordinary));
    const externalFirst = recordExternalEvent({ origin: 'release-graph', kind: 'exit', summary: 'second exit', source: 'elanous://exit/2', delivery: { eventId: 'exit-2', subscriberId: 'subscriber-1' } }, { db });
    expect(recordEvent(db, { ...input, refs: JSON.stringify({ eventId: 'exit-2', subscriberId: 'subscriber-1' }) })).toBe(externalFirst);
    expect(db.query("SELECT COUNT(*) AS n FROM signals WHERE text = 'second exit'").get()).toEqual({ n: 1 });
  } finally {
    log.mockRestore();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
