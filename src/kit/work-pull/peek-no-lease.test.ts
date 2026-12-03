// PEEK-NO-LEASE — a peek (liveSeatHasWork · the per-board probe of a real pull) never writes the nexus writer lease.
import { describe, expect, test } from 'bun:test';
import { peekDeps } from './board-walk.js';
import type { WorkNextDeps } from '../../steward/space/work-next.js';

describe('PEEK-NO-LEASE', () => {
  test('peekDeps drops noteLease (and the other writers) and stubs the claim', () => {
    const calls: string[] = [];
    const deps = {
      now: () => 0, version: '9.9.9', cells: () => [], scopeOf: () => 'OP', lastActiveMs: () => undefined,
      swap: () => { calls.push('swap'); return { outcome: 'swapped' as const }; },
      record: () => { calls.push('record'); },
      noteLease: () => { calls.push('lease'); return { ok: true as const }; },
    } as unknown as WorkNextDeps;
    const peek = peekDeps(deps);
    expect(peek.noteLease).toBe(undefined);
    expect(peek.record).toBe(undefined);
    expect(peek.swap('X', { expectedOwner: null, to: 'HAND-1', actor: 'HAND-1', reason: 'r' }).outcome).toBe('swapped');
    expect(calls).toEqual([]);
  });
});
