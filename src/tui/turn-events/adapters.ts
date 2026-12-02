import { debug } from '../../debug/log.js';
import type { CapsuleDoneEvent, TurnEvent, TurnEventBus } from '../../turn-capsule/contract.js';
import { completionKey } from './notice-dedupe.js';

/** Source adapters publish watch and capsule completion events to the turn bus. */
export function createCapsuleEventAdapters(deps: {
  bus: TurnEventBus;
  offer: () => void;
  log?: (name: string, data: Record<string, unknown>) => void;
}) {
  const log = deps.log ?? ((name, data) => debug.log('turn-life', name, data));
  const publish = (event: TurnEvent): { readonly duplicate: boolean } => {
    const result = deps.bus.publish(event);
    if (!result.duplicate) {
      try { log('event-arrived', { eventId: event.id, source: event.source, capsuleId: event.capsule?.capsuleId, arrivedAt: event.arrivedAt }); }
      catch { /* observation cannot stop delivery */ }
      deps.offer();
    }
    return result;
  };
  return {
    watch(input: { id: string; text: string; at: number }) {
      const id = `watch:${input.id}`;
      return publish({ id, source: 'watch', dedupeKey: id, arrivedAt: input.at, text: input.text });
    },
    done(capsule: CapsuleDoneEvent) {
      // Encoding prevents separators in upstream identifiers from creating collisions.
      const id = `capsule-done:${encodeURIComponent(capsule.sessionId)}:${encodeURIComponent(capsule.capsuleId)}`;
      // INBOX-1D — the dedupe family is the completion key, so the same capsule via the queue doorbell row or this
      // lane is ONE delivery; the event id keeps the session-scoped shape the adapters test asserts.
      return publish({ id, source: 'capsule-done', dedupeKey: completionKey(capsule.sessionId, capsule.capsuleId), arrivedAt: capsule.endedAt, text: capsule.summary, capsule });
    },
  };
}
