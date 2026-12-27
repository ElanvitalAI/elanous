import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { debug } from '../debug/log.js';
import { refuseProductionLedgerWriteInTest } from '../harness/ledger-write-guard.js';
import { validWorldLedgerEvent, type WorldActorEvent, type WorldActorFields } from './world-ledger-events.js';
import type { WorldActor } from './world-types.js';

export const HELD_WRITERS: ReadonlySet<string> = new Set([
  'loop:guardian/lease',
  'loop:guardian/body-room',
  'loop:heal/readiness',
]);

export const MEASURED_META_KEYS: ReadonlySet<string> = new Set([
  'load1',
  'diskFreeMb',
  'diskFreeGb',
  'memAvailGb',
  'cpuUsed',
  'cpuTicks',
  'leases',
  'factsAt',
  'heartbeatAt',
  'lastHeartbeatAt',
  'lastHeartbeatSource',
  'bodyRoom',
]);

const MEASURED_CAPACITY_KEYS: ReadonlySet<string> = new Set([
  'load1',
  'memAvailGb',
  'diskFreeGb',
  'diskFreeMb',
]);

const OWNER_FIELDS = ['purpose', 'owner', 'subject', 'wake', 'kpi', 'heartbeatSource', 'slaMin'] as const;
const ACTOR_FIELDS = [...OWNER_FIELDS, 'host'] as const;
const READINESS_WRITER = 'loop:heal/readiness';

export const heldRowsPath = (ledgerPath: string): string => `${ledgerPath}.held.json`;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

export const isMeasuredNestedKey = (key: string): boolean =>
  key === 'at' || key === 'last_pass' || key.endsWith('_ms') || key.endsWith('Ms');

function differsOnlyInMeasuredNested(prevVal: unknown, nextVal: unknown): boolean {
  if (JSON.stringify(prevVal) === JSON.stringify(nextVal)) return true;
  if (!isPlainObject(prevVal) || !isPlainObject(nextVal)) return false;
  const keys = new Set([...Object.keys(prevVal), ...Object.keys(nextVal)]);
  for (const key of keys) {
    if (isMeasuredNestedKey(key)) continue;
    if (!(key in prevVal) || !(key in nextVal)) return false;
    if (!differsOnlyInMeasuredNested(prevVal[key], nextVal[key])) return false;
  }
  return true;
}

function differsOnlyInMeasuredCapacity(prevVal: unknown, nextVal: unknown): boolean {
  if (JSON.stringify(prevVal) === JSON.stringify(nextVal)) return true;
  if (!isPlainObject(prevVal) || !isPlainObject(nextVal)) return false;
  const keys = new Set([...Object.keys(prevVal), ...Object.keys(nextVal)]);
  for (const key of keys) {
    if (MEASURED_CAPACITY_KEYS.has(key)) continue;
    if (!(key in prevVal) || !(key in nextVal)) return false;
    if (JSON.stringify(prevVal[key]) !== JSON.stringify(nextVal[key])) return false;
  }
  return true;
}

/** True when `row` is from one of the three writers, `prev` already exists, and `row` differs from `prev` only in measured paths. */
export function isMeasuredOnlyChange(prev: WorldActor | undefined, row: WorldActorEvent): boolean {
  if (!prev) return false;
  if (row.checkpointCreatedAt) return false;
  if (!HELD_WRITERS.has(row.by)) return false;
  const a = row.actor;
  if (a.mode === 'owner') {
    if (a.kind !== prev.kind) return false;
    if (a.registered !== undefined && a.registered !== prev.registered) return false;
    if (a.declaredState !== undefined && a.declaredState !== prev.declaredState) return false;
  }
  for (const k of ACTOR_FIELDS) {
    const v = a[k];
    if (v === undefined) continue;
    if (a.mode === 'discover' && prev.registered && (OWNER_FIELDS as readonly string[]).includes(k) && prev[k] !== null) continue;
    if (v !== prev[k]) return false;
  }
  if (!a.meta) return true;
  for (const [k, v] of Object.entries(a.meta)) {
    if (k === 'capability' && (row.by !== READINESS_WRITER || a.mode !== 'owner') && (prev.kind === 'host' || prev.kind === 'vm')) {
      continue;
    }
    if (MEASURED_META_KEYS.has(k)) continue;
    if (k === 'capacity') {
      if (!differsOnlyInMeasuredCapacity(prev.meta[k], v)) return false;
      continue;
    }
    if (k === 'readiness' || k === 'capability') {
      if (!differsOnlyInMeasuredNested(prev.meta[k], v)) return false;
      continue;
    }
    if (JSON.stringify(prev.meta[k]) !== JSON.stringify(v)) return false;
  }
  return true;
}

export function heldFileStamp(ledgerPath: string): string {
  const path = heldRowsPath(ledgerPath);
  try {
    const st = statSync(path);
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    return 'missing';
  }
}

function sortByAt(rows: WorldActorEvent[]): WorldActorEvent[] {
  return rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function readHeldRows(ledgerPath: string): WorldActorEvent[] {
  const path = heldRowsPath(ledgerPath);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { v?: unknown; rows?: unknown } | null;
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1 || !Array.isArray(parsed.rows)) {
      throw new Error('invalid held-rows format');
    }
    const out: WorldActorEvent[] = [];
    for (const row of parsed.rows) {
      if (!isPlainObject(row) || row.event !== 'world-actor' || !validWorldLedgerEvent(row)) {
        throw new Error('invalid held-rows entry');
      }
      out.push(row as WorldActorEvent);
    }
    return sortByAt(out);
  } catch (e) {
    try {
      debug.log('resource-ledger', 'held-rows-unreadable', { path, error: (e as Error).message });
    } catch { /* observe only */ }
    return [];
  }
}

export function writeHeldRows(ledgerPath: string, rows: readonly WorldActorEvent[]): void {
  const path = heldRowsPath(ledgerPath);
  const dir = dirname(path);
  if (refuseProductionLedgerWriteInTest(dir, 'resource-ledger-held')) return;
  mkdirSync(dir, { recursive: true });
  const sorted = sortByAt([...rows]);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ v: 1, rows: sorted }), 'utf8');
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const heldKey = (actorId: string, by: string): string => `${actorId}\0${by}`;

function canSetCapability(row: WorldActorEvent, targetKind: string): boolean {
  if (targetKind !== 'host' && targetKind !== 'vm') return true;
  return !!row.checkpointCreatedAt || (row.by === READINESS_WRITER && row.actor.mode === 'owner');
}

function mergeHeldPair(older: WorldActorEvent, newer: WorldActorEvent): WorldActorEvent {
  const actor: WorldActorFields = {
    id: newer.actor.id,
    kind: newer.actor.mode === 'owner' ? newer.actor.kind : older.actor.kind,
    mode: newer.actor.mode === 'owner' || older.actor.mode === 'owner' ? 'owner' : 'discover',
  };
  const registered = newer.actor.mode === 'owner' && newer.actor.registered !== undefined
    ? newer.actor.registered : older.actor.registered;
  if (registered !== undefined) actor.registered = registered;
  const declaredState = newer.actor.mode === 'owner' && newer.actor.declaredState !== undefined
    ? newer.actor.declaredState : older.actor.declaredState;
  if (declaredState !== undefined) actor.declaredState = declaredState;

  for (const k of ACTOR_FIELDS) {
    const nv = newer.actor[k];
    const ov = older.actor[k];
    if (nv !== undefined) {
      if (newer.actor.mode === 'discover' && registered && (OWNER_FIELDS as readonly string[]).includes(k) && ov !== undefined && ov !== null) {
        (actor as unknown as Record<string, unknown>)[k] = ov;
      } else {
        (actor as unknown as Record<string, unknown>)[k] = nv;
      }
    } else if (ov !== undefined) {
      (actor as unknown as Record<string, unknown>)[k] = ov;
    }
  }
  const meta: Record<string, unknown> = { ...(older.actor.meta ?? {}), ...(newer.actor.meta ?? {}) };
  if (Object.keys(meta).length > 0) actor.meta = meta;
  return { event: 'world-actor', at: newer.at, by: newer.by, actor };
}

function stripKeysFromHeld(held: WorldActorEvent, winner: WorldActorEvent, isRegistered: boolean): WorldActorEvent | null {
  if (Date.parse(held.at) > Date.parse(winner.at)) return held;
  const w = winner.actor;
  const h: WorldActorFields = { ...held.actor, ...(held.actor.meta ? { meta: { ...held.actor.meta } } : {}) };
  const winnerIsOwner = w.mode === 'owner';

  if (winnerIsOwner) {
    if (w.registered !== undefined) delete h.registered;
    if (w.declaredState !== undefined) delete h.declaredState;
  }
  for (const k of ACTOR_FIELDS) {
    if (w[k] === undefined) continue;
    if (!winnerIsOwner && isRegistered && (OWNER_FIELDS as readonly string[]).includes(k)) continue;
    delete (h as unknown as Record<string, unknown>)[k];
  }
  if (w.meta && h.meta) {
    for (const k of Object.keys(w.meta)) {
      if (k === 'capability' && !canSetCapability(winner, held.actor.kind)) continue;
      delete h.meta[k];
    }
    if (Object.keys(h.meta).length === 0) delete h.meta;
  }
  const hasPayload = h.registered !== undefined || h.declaredState !== undefined
    || ACTOR_FIELDS.some(k => h[k] !== undefined)
    || (h.meta !== undefined && Object.keys(h.meta).length > 0);
  if (!hasPayload) return null;
  return { ...held, actor: h };
}

export class HeldRowBatch {
  private readonly map = new Map<string, WorldActorEvent>();
  private dirty = false;

  constructor(initial: readonly WorldActorEvent[]) {
    for (const r of initial) {
      this.map.set(heldKey(r.actor.id, r.by), r);
    }
  }

  hasChanges(): boolean {
    return this.dirty;
  }

  rows(): WorldActorEvent[] {
    return sortByAt([...this.map.values()]);
  }

  hold(row: WorldActorEvent, isRegistered: boolean): void {
    const k = heldKey(row.actor.id, row.by);
    const existing = this.map.get(k);
    const merged = existing
      ? (Date.parse(row.at) >= Date.parse(existing.at) ? mergeHeldPair(existing, row) : mergeHeldPair(row, existing))
      : row;
    this.map.set(k, merged);
    this.dirty = true;
    for (const [otherKey, other] of [...this.map.entries()]) {
      if (otherKey === k || other.actor.id !== row.actor.id) continue;
      if (Date.parse(other.at) <= Date.parse(merged.at)) {
        const stripped = stripKeysFromHeld(other, merged, isRegistered);
        if (stripped !== other) {
          if (stripped) this.map.set(otherKey, stripped);
          else this.map.delete(otherKey);
        }
      } else {
        const stripped = stripKeysFromHeld(merged, other, isRegistered);
        if (stripped !== merged) {
          if (stripped) this.map.set(k, stripped);
          else this.map.delete(k);
          break;
        }
      }
    }
  }

  onAppended(row: WorldActorEvent, isRegistered: boolean): void {
    for (const [k, held] of [...this.map.entries()]) {
      if (held.actor.id !== row.actor.id) continue;
      const stripped = stripKeysFromHeld(held, row, isRegistered);
      if (stripped !== held) {
        this.dirty = true;
        if (stripped) this.map.set(k, stripped);
        else this.map.delete(k);
      }
    }
  }
}

export function stripHeldRowsForAppended(ledgerPath: string, events: readonly { event: string }[]): void {
  const actorEvents = events.filter((e): e is WorldActorEvent => e.event === 'world-actor');
  if (actorEvents.length === 0) return;
  const existing = readHeldRows(ledgerPath);
  if (existing.length === 0) return;
  const batch = new HeldRowBatch(existing);
  for (const e of actorEvents) {
    batch.onAppended(e, e.actor.registered === true);
  }
  if (batch.hasChanges()) {
    writeHeldRows(ledgerPath, batch.rows());
  }
}
