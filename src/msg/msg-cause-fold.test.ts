import { describe, expect, test } from 'bun:test';
import { MsgStore, type MessageEnvelope } from './msg-store.js';

describe('cause-addressed state signals', () => {
  test('preserves three events while folding only the same known cause', () => {
    const store = new MsgStore(':memory:', { now: () => new Date('2026-01-01T00:00:00.000Z') });
    try {
      const base: MessageEnvelope = { from: 'TC', to: 'OP', body: 'landed', kind: 'status', refs: ['causeRef:pr-1'] };
      const post = (m: MessageEnvelope) => store.post(m, { dedupe: true });
      const a = post(base);
      expect(post({ ...base, body: 'receipt', kind: 'receipt' }).id).toBe(a.id);
      expect(post({ ...base, body: 'green' }).id).toBe(a.id);
      expect((store.db.query('SELECT count(*) AS n FROM msg_cause_events').get() as {n:number}).n).toBe(3);
      expect(post({ ...base, refs: ['causeRef:pr-2'] }).id).not.toBe(a.id);
      const noCause = { ...base, refs: [] };
      expect(post(noCause).id).not.toBe(post(noCause).id);
      for (const protectedFields of [{ origin: { kind: 'human' as const } }, { intent: 'alert' as const }, { refs: ['causeRef:pr-1', 'security:yes'] }, { body: '🚨 긴급' }, { body: 'security issue' }]) {
        expect(post({ ...base, ...protectedFields }).id).not.toBe(a.id);
      }
    } finally { store.close(); }
  });

  test('dedupe window respects injected clock on both sides of the boundary', () => {
    let now = Date.parse('2026-01-01T00:00:00.000Z');
    const store = new MsgStore(':memory:', { now: () => new Date(now), dedupeWindowMs: 1000 });
    try {
      const m: MessageEnvelope = { from: 'TC', to: 'OP', body: 'landed', kind: 'status', refs: ['causeRef:pr-1'] };
      const first = store.post(m, { dedupe: true });
      now += 1000;
      expect(store.post(m, { dedupe: true }).id).toBe(first.id);
      now += 1;
      expect(store.post(m, { dedupe: true }).id).not.toBe(first.id);
    } finally { store.close(); }
  });
});
