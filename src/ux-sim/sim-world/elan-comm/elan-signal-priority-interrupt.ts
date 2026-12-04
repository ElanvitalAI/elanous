// Done when: a captain's P0 steer emits organ-event@1 with priority, at-node-boundary, coalesce_key and ttl intact.
// Done when: an automatic sender's now interrupt is refused, while a human crown now is accepted.
// Done when: a failed verify stage remains node.failed when a captain steer is emitted alongside it.
// This scene probes the current event boundary; scheduling, flood/digest and actual graph interruption are not yet measured.
import { organEvents } from '../../../kit/elan-organ/events.js';
import type { OrganSpec } from '../../../kit/elan-organ/spec.js';
import type { OrganMove } from '../../../kit/elan-organ/tick.js';
import { normalizeOrganEvent } from '../../../work-canvas/organ-event.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIGNAL-PRIORITY-INTERRUPT',
  title: 'Elan organ signals honor safe priority interrupts and attention budgets',
  async run(ctx) {
    const at = '2026-12-04T00:00:00.000Z';
    const moves: OrganMove[] = [
      { kind: 'decide', by: 'captain', slot: 'worker', why: 'steer', shadow: false,
        priority: 'P0', interrupt: 'at-node-boundary', coalesce_key: 'steer:worker', ttl: 60 } as OrganMove,
      { kind: 'stage', by: 'worker', slot: 'worker', verb: 'verify', why: 'verification failed', shadow: false },
    ];
    // The mapper only reads spec.id for these moves; no made-up dispatcher or graph runner is used here.
    const events = organEvents(moves, { spec: { id: 'sim-organ' } as OrganSpec, gen: 1, at, seq0: 0, slotRole: () => 'worker' });
    const signal = events[0];
    const auto = normalizeOrganEvent({ type: 'signal.sent', from: 'automatic', priority: 'P0', interrupt: 'now' }, 'sim-organ', 1, new Date(at));
    const human = normalizeOrganEvent({ type: 'signal.sent', from: 'human', priority: 'crown', interrupt: 'now' }, 'sim-organ', 2, new Date(at));
    const checks = [
      { reason: 'organ signal mapper omits priority interrupt coalesce_key and ttl', ok: signal?.type === 'signal.sent' && signal.priority === 'P0' && signal.interrupt === 'at-node-boundary' && signal.coalesce_key === 'steer:worker' && signal.ttl === 60 },
      { reason: 'automatic now interrupt is not refused', ok: 'error' in auto && 'event' in human && human.event.interrupt === 'now' },
      { reason: 'verify failure is lost alongside captain steer', ok: events[1]?.type === 'node.failed' && events[1].node === 'verify' && events[1].note === 'verification failed' },
    ];
    ctx.recorder.event('organ-signal-observation', { events, auto, human, checks });
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ checks, events, auto, human }) } : { ok: true };
  },
}];
