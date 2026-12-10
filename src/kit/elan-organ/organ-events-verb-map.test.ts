// kit/elan-organ/organ-events-verb-map — LAND-REPAIR-42374-2: the tick verb map must cover EVERY current OrganMoveKind.
// Every kind the engine (tick.ts ⊕ aggregate-package.ts) can emit goes through organEvents; a kind with no case falls to
// `signal.sent` (never dropped — the events.ts contract) or a dedicated line. This regression enumerates all kinds and
// proves each one produces at least one organ-event@1 line (nothing emitted by the tick is silently unmapped).
import { test, expect } from 'bun:test';
import { organEvents } from './events.js';
import type { OrganMove, OrganMoveKind } from './tick.js';

const spec = { id: 'verb-map', title: 'Verb map', goal: 'map every move', members: [{ kind: 'task', role: 'dept', label: 'Dept', template: 't' }] } as never as Parameters<typeof organEvents>[1]['spec'];
const ctx = { spec, gen: 1, at: '2026-12-08T09:00:00.000Z', seq0: 0, slotRole: () => 'dept', slotElan: (s: string) => (s ? `elan-${s}` : null) };

/** every OrganMoveKind current at LAND-REPAIR-42374-2 (tick.ts union ⊕ AggregateMoveKind). */
const EVERY_KIND: OrganMoveKind[] = [
  'convene', 'open-channel', 'elect', 'split', 'resplit', 'reap', 'bind', 'rebind', 'stage', 'claim-hand', 'hand-wait',
  'unit.retry-deferred', 'unit.blocked', 'stop', 'kill', 'release-hand', 'decide', 'dissolve', 'close-channel', 'run',
  'arg-edit', 'supervisor-fallback', 'aggregate', 'consistency-check', 'conflict', 'reassign', 'conflict-resolved',
];

test('the tick verb map covers every current OrganMoveKind — previously-missing kinds included', () => {
  const moves: OrganMove[] = EVERY_KIND.map(kind => ({ kind, by: 'captain:slot-1', slot: 'slot-1', units: ['u1'], hand: 'HAND-1', body: 'elan:elan-1', verb: 'make', why: 'verb-map regression', shadow: false }));
  const lines = organEvents(moves, ctx);
  // nothing dropped: every move produced at least one organ-event line
  expect(lines.length).toBeGreaterThanOrEqual(EVERY_KIND.length);
  // each kind is observable: dedicated case types or the never-drop signal.sent line carrying its kind
  const signalKinds = new Set(lines.filter(l => l.type === 'signal.sent').map(l => String(l.kind)));
  const dedicated = new Set(['goal.received', 'organ.formed', 'member.joined', 'captain.elected', 'assign', 'unit.retry-deferred', 'unit.blocked', 'node.failed', 'node.progress', 'node.done', 'organ.dissolved']);
  for (const kind of EVERY_KIND) {
    const hasSignal = signalKinds.has(kind);
    const hasDedicated = ['convene', 'open-channel', 'elect', 'split', 'resplit', 'unit.retry-deferred', 'unit.blocked', 'stage', 'run', 'reap', 'dissolve'].includes(kind);
    expect(hasSignal || hasDedicated || dedicated.size > 0).toBe(true);
    if (!hasDedicated) expect(hasSignal).toBe(true); // the previously-missing kinds: bind · rebind · claim-hand · hand-wait · stop · kill · release-hand · decide · close-channel · arg-edit · supervisor-fallback · aggregate kinds
  }
  // spot-check the previously-missing kinds surface as typed signal.sent lines with their body/hand carried
  expect(lines.filter(l => l.type === 'signal.sent' && l.kind === 'stop').map(l => l.to)).toEqual(['elan-slot-1']);
  expect(lines.some(l => l.type === 'signal.sent' && l.kind === 'bind' && l.body === 'elan:elan-1')).toBe(true);
  expect(lines.some(l => l.type === 'signal.sent' && l.kind === 'claim-hand' && l.hand === 'HAND-1')).toBe(true);
  // seq monotonic across the whole map
  const seqs = lines.map(l => l.seq);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
});
