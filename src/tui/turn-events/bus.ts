import { createTurnEventRing, type CompletedTurnEvent } from './ring.js';
import { retryBackoffMs } from './retry-backoff.js';
import { debug } from '../../debug/log.js';
import { compareTurnEvents, type TurnEvent, type TurnEventBus, type TurnEventSource } from '../../turn-capsule/contract.js';
import { createNoticeDedupeGate, type NoticeDedupeGate } from './notice-dedupe.js';

export interface TurnEventBusOptions {
  /** INBOX-1D — a shared dedupe judge (bus + notice producers + mid-turn box). Absent = a private gate (old behavior). */
  readonly dedupe?: NoticeDedupeGate;
  readonly now?: () => number;
  readonly history?: { record(entry: CompletedTurnEvent): boolean; snapshot(): { rows: CompletedTurnEvent[]; evicted: number } };
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  /** Delay before a failed event can be offered again. */
  readonly backoffMs?: (source: TurnEventSource, failures: number) => number;
}

interface Entry {
  readonly event: TurnEvent;
  state: 'waiting' | 'inflight' | 'done';
  readyAt: number;
  failures: number;
}

/** In-memory delivery state. Durable producers retain ownership until responded is acknowledged. */
export function createTurnEventBus(options: TurnEventBusOptions = {}): TurnEventBus & { history(): { rows: CompletedTurnEvent[]; evicted: number } } {
  const history = options.history ?? createTurnEventRing();
  const now = options.now ?? Date.now;
  const logger = options.log ?? ((event, data) => debug.log('turn-life', event, data));
  const log = (event: string, row: Entry, extra: Record<string, unknown> = {}): void => {
    try { logger(event, { eventId: row.event.id, source: row.event.source, ...extra }); } catch { /* observation must not change delivery */ }
  };
  const defaultBackoff = (_source: TurnEventSource, failures: number): number => retryBackoffMs(failures, 1_000, 60_000);
  const backoff = options.backoffMs ?? defaultBackoff;
  const byId = new Map<string, Entry>();
  const dedupe = options.dedupe ?? createNoticeDedupeGate();
  const ready = (): Entry[] => {
    const time = now();
    return [...byId.values()].filter(row => row.state === 'waiting' && row.readyAt <= time)
      .sort((a, b) => compareTurnEvents(a.event, b.event));
  };
  const snapshot = (event: TurnEvent): TurnEvent => ({ ...event, ...(event.capsule ? { capsule: { ...event.capsule } } : {}) });
  return {
    history: () => history.snapshot(),
    publish(event) {
      if (byId.has(event.id)) return { duplicate: true };
      // INBOX-1D — the dedupeKey judge is the shared gate: a queue notice or mid-turn box may have claimed it first.
      if (!dedupe.claim(event.dedupeKey, event.id)) return { duplicate: true };
      const entry: Entry = { event: snapshot(event), state: 'waiting', readyAt: Number.NEGATIVE_INFINITY, failures: 0 };
      byId.set(event.id, entry);
      log('turn-life:event-queued', entry);
      return { duplicate: false };
    },
    pending() { return ready().map(row => snapshot(row.event)); },
    take(max) {
      if (!Number.isFinite(max) || max < 1) return [];
      const rows = ready().slice(0, Math.floor(max));
      for (const row of rows) { row.state = 'inflight'; log('turn-life:event-dequeued', row); }
      return rows.map(row => snapshot(row.event));
    },
    ack(ids, outcome) {
      for (const id of ids) {
        const row = byId.get(id);
        if (!row || row.state !== 'inflight') continue;
        if (outcome === 'responded') {
          row.state = 'done';
          try { history.record({ id: row.event.id, outcome, ...(row.event.capsule ? { capsuleId: row.event.capsule.capsuleId } : {}) }); } catch { /* history is observational */ }
          log('turn-life:event-acked', row, { outcome });
          continue;
        }
        row.state = 'waiting';
        if (outcome === 'failed') {
          row.failures++;
          let delay: number;
          try {
            delay = backoff(row.event.source, row.failures);
          } catch {
            // A broken policy must not strand the remaining batch or cause a hot retry loop.
            delay = defaultBackoff(row.event.source, row.failures);
            log('turn-life:event-backoff-error', row, { failures: row.failures, fallbackMs: delay });
          }
          row.readyAt = now() + (Number.isFinite(delay) && delay > 0 ? delay : 0);
        } else row.readyAt = Number.NEGATIVE_INFINITY;
        log('turn-life:event-acked', row, { outcome, readyAt: Number.isFinite(row.readyAt) ? row.readyAt : null });
      }
    },
  };
}
