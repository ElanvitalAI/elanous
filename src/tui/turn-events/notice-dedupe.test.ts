import { expect, test } from 'bun:test';
import { createTurnEventBus } from './bus.js';
import { createCapsuleEventAdapters } from './adapters.js';
import { createNoticeDedupeGate, completionKey, mailKey } from './notice-dedupe.js';
import { wireCapsuleDoneKnock } from '../capsule-done-knock.js';
import type { CapsuleEvent } from '../../turn-capsule/contract.js';

test('INBOX-1D gate — claim is once-per-key, seen is read-only', () => {
  const gate = createNoticeDedupeGate();
  expect(gate.claim('completion:cap-1', 'row-1')).toBe(true);
  expect(gate.claim('completion:cap-1', 'row-2')).toBe(false);
  expect(gate.seen('completion:cap-1')).toBe(true);
  expect(gate.seen('completion:cap-9')).toBe(false);
  expect(gate.size).toBe(1);
});

test('INBOX-1D — the bus joins the shared gate: a key the queue side claimed first publishes as duplicate', () => {
  const gate = createNoticeDedupeGate();
  const bus = createTurnEventBus({ dedupe: gate });
  gate.claim(completionKey('s1', 'cap-1'), 'queue-row-1');
  const result = bus.publish({ id: 'bus-1', source: 'capsule-done', dedupeKey: completionKey('s1', 'cap-1'), arrivedAt: 1, text: 'dup' });
  expect(result.duplicate).toBe(true);
  expect(bus.pending()).toHaveLength(0);
});

test('INBOX-1D — the bus claims too: a completion published first blocks the queue-side echo', () => {
  const gate = createNoticeDedupeGate();
  const bus = createTurnEventBus({ dedupe: gate });
  const adapters = createCapsuleEventAdapters({ bus, offer: () => {} });
  adapters.done({ type: 'capsule-done', capsuleId: 'cap-2', kind: 'agent', sessionId: 's', startedAt: 0, endedAt: 2, status: 'ok', summary: 'x' });
  expect(gate.seen(completionKey('s', 'cap-2'))).toBe(true);
  expect(gate.claim(completionKey('s', 'cap-2'), 'queue-row-2')).toBe(false);
});

test('INBOX-1D — the capsule bus event carries the completion family as its dedupeKey (id keeps its shape)', () => {
  const bus = createTurnEventBus();
  const adapters = createCapsuleEventAdapters({ bus, offer: () => {} });
  adapters.done({ type: 'capsule-done', capsuleId: 'cap-3', kind: 'shell', sessionId: 'session-9', startedAt: 0, endedAt: 3, status: 'failed', summary: 'boom' });
  const [event] = bus.pending();
  expect(event.id).toBe(`capsule-done:${encodeURIComponent('session-9')}:cap-3`);
  expect(event.dedupeKey).toBe(`completion:${encodeURIComponent('session-9')}:cap-3`);
});

test('INBOX-1D — knock consults the shared gate: an already-claimed completion surfaces nowhere', () => {
  let fire: ((event: CapsuleEvent) => void) | null = null;
  let enqueued = 0;
  let midTurn = 0;
  let knocks = 0;
  wireCapsuleDoneKnock({
    sessionId: 's1',
    subscribe: (_sessionId, listener) => { fire = listener; return () => {}; },
    enqueue: () => { enqueued += 1; return { id: 'row' }; },
    knock: () => { knocks += 1; },
    busy: () => true,
    enqueueMidTurn: () => { midTurn += 1; return true; },
    removeQueuedNotice: () => 1,
    seen: (_sessionId, capsuleId) => capsuleId === 'cap-dup',
  });
  fire!({ type: 'capsule-done', capsuleId: 'cap-dup', kind: 'shell', sessionId: 's1', startedAt: 0, endedAt: 4, status: 'ok', summary: 'x' });
  fire!({ type: 'capsule-done', capsuleId: 'cap-new', kind: 'shell', sessionId: 's1', startedAt: 0, endedAt: 5, status: 'ok', summary: 'y' });
  expect(enqueued).toBe(1); // only the unseen capsule reached the producers
  expect(midTurn).toBe(1);  // its busy mid-turn box (OP #106762 ⓐ behavior preserved for first sightings)
  expect(knocks).toBe(0);   // busy: no idle knock (unchanged)
});

test('INBOX-1D key families — one place, no drift · session-scoped completions stay distinct', () => {
  expect(completionKey('s', 'cap')).toBe(`completion:s:cap`);
  expect(completionKey('one', 'same')).not.toBe(completionKey('two', 'same'));
  expect(mailKey(42)).toBe('mail:42');
});
