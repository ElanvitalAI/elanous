import { describe, expect, test } from 'bun:test';
import { emptyWorldFold, finishWorld, foldWorld, foldWorldInto } from './world-registry.js';
import type { WorldLedgerEvent } from './world-ledger-events.js';

const now = new Date('2027-01-01T00:00:00.000Z');
const actor = (id: string): WorldLedgerEvent => ({ event: 'world-actor', at: '2026-12-01T00:00:00.000Z', by: 'test', actor: { id, kind: 'process', mode: 'owner', registered: true, heartbeatSource: 'seen' } });
const sweep = (at: string, scope: string, appeared: string[], gone: string[], ok = true): WorldLedgerEvent =>
  ({ event: 'world-sweep', at, scope, by: 'test', ok, appeared, gone, counts: {}, beats: {} });

describe('last seen observation on departure', () => {
  test('failed and other-scope sweeps do not advance the observation; incremental folding agrees', () => {
    const events = [actor('A'), actor('C'),
      sweep('2026-12-02T00:00:00.000Z', 'one', ['A'], []),
      sweep('2026-12-03T00:00:00.000Z', 'one', [], []),
      sweep('2026-12-04T00:00:00.000Z', 'two', ['C'], []),
      sweep('2026-12-05T00:00:00.000Z', 'one', [], [], false),
      sweep('2026-12-06T00:00:00.000Z', 'one', [], ['A']),
      sweep('2026-12-07T00:00:00.000Z', 'one', [], [])];
    const incremental = emptyWorldFold();
    foldWorldInto(incremental, events.slice(0, 4));
    foldWorldInto(incremental, events.slice(4));
    const result = foldWorld(events, now);
    expect(finishWorld(incremental, now)).toEqual(result);
    expect(result.actors.find(a => a.id === 'A')).toMatchObject({ present: false, seenAt: '2026-12-03T00:00:00.000Z', heartbeatAt: '2026-12-03T00:00:00.000Z' });
    expect(result.actors.find(a => a.id === 'C')).toMatchObject({ present: true, seenAt: '2026-12-04T00:00:00.000Z', heartbeatAt: '2026-12-04T00:00:00.000Z' });
  });
});
