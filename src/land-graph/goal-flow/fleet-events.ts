// FLEET-GRAPH-EVENTS — the five fleet events that enter the goal graph (spot-reclaim, quota-limit, install, host-disconnect, human-stop).
// Each event carries goal, why, and at, wakes its designated node in goal-to-main.yaml, and is recorded in the goal's ledger.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { appendTriggerEvent, triggerEventLedgerPath, type EventScalar } from '../../loops/trigger-events.js';

export const FLEET_EVENT_TYPES = ['spot-reclaim', 'quota-limit', 'install', 'host-disconnect', 'human-stop'] as const;
export type FleetEventType = (typeof FLEET_EVENT_TYPES)[number];
export const FLEET_EVENT_TOPIC_PREFIX = 'fleet.';

export interface FleetGraphEvent {
  readonly eventId?: string;
  readonly type: FleetEventType;
  readonly goal: string;
  readonly why: string;
  readonly at: string;
  readonly host?: string;
  readonly batch?: string;
  readonly brain?: string;
  readonly version?: string;
}

export interface FleetEventPolicy {
  readonly oldBodyWaitMs: number;
  readonly maxEventsPerGoal: number;
  readonly routes: Readonly<Record<FleetEventType, string>>;
}

export function fleetEventKey(ev: Pick<FleetGraphEvent, 'eventId' | 'type' | 'goal' | 'why' | 'at'>): string {
  if (typeof ev.eventId === 'string' && ev.eventId.trim()) return ev.eventId.trim();
  return createHash('sha256').update(`${ev.type}\0${ev.goal}\0${ev.at}\0${ev.why}`).digest('hex').slice(0, 24);
}

export function validateFleetEvent(raw: unknown): { ok: true; event: FleetGraphEvent } | { ok: false; code: string; why: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'unknown-event', why: 'fleet event is not an object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.type !== 'string' || !FLEET_EVENT_TYPES.includes(r.type as FleetEventType)) {
    return { ok: false, code: 'unknown-event', why: `unknown fleet event type: ${String(r.type ?? '')}` };
  }
  if (typeof r.goal !== 'string' || !r.goal.trim()) return { ok: false, code: 'invalid-event', why: 'fleet event missing goal' };
  if (typeof r.why !== 'string' || !r.why.trim()) return { ok: false, code: 'invalid-event', why: 'fleet event missing why' };
  if (typeof r.at !== 'string' || !r.at.trim() || Number.isNaN(Date.parse(r.at))) {
    return { ok: false, code: 'invalid-event', why: 'fleet event missing valid at timestamp' };
  }
  return { ok: true, event: raw as FleetGraphEvent };
}

export const BRANCH_COMPLETE_NODES: ReadonlySet<string> = new Set(['pick-body', 'keep-body', 'harvest-cleanup']);

export function completedFleetEventIds(
  rows: readonly { readonly node?: string; readonly outcome?: string; readonly eventId?: string; readonly goal?: string }[],
  goal?: string,
): Set<string> {
  const ids = new Set<string>();
  for (const r of rows) {
    if (typeof r.eventId === 'string' && r.eventId.length > 0 && BRANCH_COMPLETE_NODES.has(r.node ?? '') && r.outcome === 'ok' && (!goal || r.goal === goal)) {
      ids.add(r.eventId);
    }
  }
  return ids;
}

export function isGoalHumanStopped(rows: readonly { readonly node?: string; readonly code?: string; readonly outcome?: string; readonly goal?: string }[], goal?: string): boolean {
  if (!goal) return false;
  return rows.some(r => (r.code === 'human-stop' || (r.node === 'harvest-cleanup' && r.outcome === 'ok')) && r.goal === goal);
}

export function readFleetTriggerEvents(
  stateRoot: string,
  goal: string,
  seenIds: ReadonlySet<string>,
): { events: FleetGraphEvent[]; errors: string[] } {
  const file = triggerEventLedgerPath(stateRoot);
  if (!existsSync(file)) return { events: [], errors: [] };
  const events: FleetGraphEvent[] = [];
  const errors: string[] = [];
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(lines[i]!) as Record<string, unknown>;
    } catch {
      errors.push(`broken trigger event line ${i + 1}`);
      continue;
    }
    const topic = typeof row.topic === 'string' ? row.topic : '';
    if (!topic.startsWith(FLEET_EVENT_TOPIC_PREFIX)) continue;
    const type = topic.slice(FLEET_EVENT_TOPIC_PREFIX.length);
    if (type === 'body-ended') continue;
    if (!FLEET_EVENT_TYPES.includes(type as FleetEventType)) {
      errors.push(`unknown fleet topic on line ${i + 1}: ${topic}`);
      continue;
    }
    if (row.goal !== goal) continue;
    const candidate: FleetGraphEvent = {
      eventId: typeof row.id === 'string' ? row.id : undefined,
      type: type as FleetEventType,
      goal: String(row.goal ?? ''),
      why: typeof row.why === 'string' ? row.why : '',
      at: typeof row.at === 'string' ? row.at : '',
      ...(typeof row.host === 'string' ? { host: row.host } : {}),
      ...(typeof row.batch === 'string' ? { batch: row.batch } : {}),
      ...(typeof row.brain === 'string' ? { brain: row.brain } : {}),
      ...(typeof row.version === 'string' ? { version: row.version } : {}),
    };
    const key = fleetEventKey(candidate);
    if (seenIds.has(key)) continue;
    const checked = validateFleetEvent(candidate);
    if (!checked.ok) { errors.push(checked.why); continue; }
    events.push({ ...checked.event, eventId: key });
  }
  return { events, errors };
}

export function emitFleetTriggerEvent(stateRoot: string, ev: FleetGraphEvent): void {
  const checked = validateFleetEvent(ev);
  if (!checked.ok) throw new Error(checked.why);
  const key = fleetEventKey(checked.event);
  const fields: Record<string, EventScalar> = {
    goal: checked.event.goal,
    why: checked.event.why,
    ...(checked.event.host ? { host: checked.event.host } : {}),
    ...(checked.event.batch ? { batch: checked.event.batch } : {}),
    ...(checked.event.brain ? { brain: checked.event.brain } : {}),
    ...(checked.event.version ? { version: checked.event.version } : {}),
  };
  appendTriggerEvent(triggerEventLedgerPath(stateRoot), `${FLEET_EVENT_TOPIC_PREFIX}${checked.event.type}`, fields, new Date(checked.event.at), key);
}
