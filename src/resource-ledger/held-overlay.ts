import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { debug } from '../debug/log.js';
import policy from '../../graphs/policies/resource-ledger-compact.yaml';
import { validWorldLedgerEvent, type WorldActorEvent } from './world-ledger-events.js';
import type { WorldActor } from './world-types.js';

const WRITERS = new Set(['loop:guardian/lease', 'loop:guardian/body-room', 'loop:heal/readiness']);
const heldRows = new WeakSet<WorldActorEvent>();
export function markHeldRow(row: WorldActorEvent): WorldActorEvent { heldRows.add(row); return row; }
export function isHeldRow(row: WorldActorEvent): boolean { return heldRows.has(row); }
const MEASURED = new Set(['load1', 'diskFreeMb', 'diskFreeGb', 'memAvailGb', 'cpuUsed', 'cpuTicks', 'leases', 'factsAt', 'heartbeatAt', 'lastHeartbeatAt', 'lastHeartbeatSource', 'bodyRoom']);
const OWNER_FIELDS = new Set(['purpose', 'owner', 'subject', 'wake', 'kpi', 'heartbeatSource', 'slaMin']);

/** Remove measurements for the real-change comparison, not for the stored row. */
function realValue(value: unknown, path: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((v, i) => realValue(v, [...path, String(i)]));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (path.length === 0 && MEASURED.has(key)) continue;
    if ((path[0] === 'readiness' || path[0] === 'capability') && (key === 'at' || key === 'last_pass' || key.endsWith('_ms') || key.endsWith('Ms'))) continue;
    out[key] = realValue(child, [...path, key]);
  }
  return out;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  const ak = Object.keys(a), bk = Object.keys(b);
  return ak.length === bk.length && ak.every(k => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** True only when the row's effective changes are confined to measurement paths. */
export function isMeasurementOnly(row: WorldActorEvent, prev: WorldActor | undefined): boolean {
  if (!prev || (prev.kind !== 'host' && prev.kind !== 'vm') || !WRITERS.has(row.by)) return false;
  const a = row.actor;
  if (a.mode === 'owner' && (a.kind !== prev.kind || (a.registered !== undefined && a.registered !== prev.registered) || (a.declaredState !== undefined && a.declaredState !== prev.declaredState))) return false;
  for (const key of ['purpose', 'owner', 'subject', 'wake', 'kpi', 'heartbeatSource', 'slaMin', 'host'] as const) {
    if (a[key] === undefined) continue;
    if (a.mode === 'discover' && prev.registered && OWNER_FIELDS.has(key) && prev[key] !== null) continue;
    if (a[key] !== prev[key]) return false;
  }
  for (const [key, value] of Object.entries(a.meta ?? {})) {
    if (key === 'capability' && (row.by !== 'loop:heal/readiness' || a.mode !== 'owner')) continue;
    if (MEASURED.has(key)) continue;
    if (!same(realValue(value, [key]), realValue(prev.meta[key], [key]))) return false;
  }
  return true;
}

/** A held patch must not later promote fields that the original fold ignored. */
export function effectiveHeldRow(row: WorldActorEvent, prev: WorldActor): WorldActorEvent {
  const actor = { ...row.actor, meta: row.actor.meta && { ...row.actor.meta } };
  if (actor.mode === 'discover' && prev.registered) {
    for (const key of ['purpose', 'owner', 'subject', 'wake', 'kpi', 'heartbeatSource', 'slaMin'] as const) {
      if (prev[key] !== null) delete actor[key];
    }
  }
  if (actor.meta && (prev.kind === 'host' || prev.kind === 'vm') && (row.by !== 'loop:heal/readiness' || actor.mode !== 'owner')) delete actor.meta.capability;
  return { ...row, actor };
}

export const heldRowsPath = (ledger: string): string => `${ledger}.held.json`;


/** World rows appended after the held file was written, by a process that does not know it (an older version still running) or before a
 *  crash. `null` = the ledger is another file now, or grew too far: the held numbers no longer have a known place in it. */
function rowsAppendedSince(ledger: string, place: { ino: number; size: number }): WorldActorEvent[] | null {
  const fd = openSync(ledger, 'r');
  try {
    const st = fstatSync(fd), length = st.size - place.size;
    if (st.ino !== place.ino || length < 0 || length > policy.held_tail_bytes) return null;
    if (length === 0) return [];
    const tail = Buffer.alloc(length);
    let got = 0;
    while (got < length) { const n = readSync(fd, tail, got, length - got, place.size + got); if (n <= 0) return null; got += n; }
    const text = tail.toString('utf8');
    return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(line => line.includes('"world-actor"'))
      .map(line => JSON.parse(line) as WorldActorEvent).filter(row => row.event === 'world-actor');
  } finally { closeSync(fd); }
}

const nextHeldPath = (ledger: string): string => `${heldRowsPath(ledger)}.next`;
const ledgerNumber = (file: string): number | null => { try { return (JSON.parse(readFileSync(file, 'utf8')) as { ledger?: { ino?: number } }).ledger?.ino ?? null; } catch { return null; } };

/** Before a compaction exchanges the ledger: the held rows for the file that will take its place, on disk first. A file keeps its number when
 *  it is renamed, so these rows already name the ledger they will belong to. A failure here comes before the exchange. */
export function prepareHeldRows(ledger: string, replacement: string, rows: readonly WorldActorEvent[]): void {
  const st = statSync(replacement);
  writeFileSync(nextHeldPath(ledger), JSON.stringify({ ledger: { ino: st.ino, size: st.size }, rows }), { flush: true });
}
export const dropPreparedHeldRows = (ledger: string): void => rmSync(nextHeldPath(ledger), { force: true });
export const heldRowsWait = (ledger: string): boolean => existsSync(nextHeldPath(ledger));

/** After the exchange, or in the next run when that failed: put the prepared rows in place, under the ledger lock. When a writer has held rows
 *  for this ledger meanwhile, it read the prepared ones first (`readHeldRows`), so its file has them already. False = the prepared rows were
 *  for an exchange that never took place. */
export function adoptHeldRows(ledger: string): boolean {
  const live = statSync(ledger).ino, ours = ledgerNumber(nextHeldPath(ledger)) === live;
  if (ours && ledgerNumber(heldRowsPath(ledger)) !== live) renameSync(nextHeldPath(ledger), heldRowsPath(ledger));
  else dropPreparedHeldRows(ledger);
  return ours;
}

/** The held file of this ledger. Between an exchange and the moment its rows are in place, the prepared ones are the ones that count. */
function heldFileOf(ledger: string): string {
  if (!heldRowsWait(ledger)) return heldRowsPath(ledger);
  const live = statSync(ledger).ino;
  return ledgerNumber(heldRowsPath(ledger)) !== live && ledgerNumber(nextHeldPath(ledger)) === live ? nextHeldPath(ledger) : heldRowsPath(ledger);
}

/** Missing or damaged measurements never prevent the ledger itself from being read. */
export function readHeldRows(ledger: string): WorldActorEvent[] {
  try {
    const value = JSON.parse(readFileSync(heldFileOf(ledger), 'utf8')) as { ledger?: { ino: number; size: number }; rows?: unknown };
    const place = value?.ledger, rows = value?.rows;
    if (!place || !Number.isFinite(place.ino) || !Number.isFinite(place.size) || !Array.isArray(rows)
      || !rows.every(row => row && typeof row === 'object' && row.event === 'world-actor' && validWorldLedgerEvent(row))) throw new Error('invalid held rows');
    const since = rowsAppendedSince(ledger, place);
    if (!since) throw new Error('held rows belong to another ledger file');
    return (rows as WorldActorEvent[]).map(row => markHeldRow(since.reduce(maskHeldRow, row))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  } catch (error) {
    try { debug.log('resource-ledger', 'held-rows-unavailable', { error: error instanceof Error ? error.message : String(error) }); } catch { /* observation only */ }
    return [];
  }
}

/** Called only while holding the resource ledger lock, after the rows of the same write were appended. */
export function writeHeldRows(ledger: string, rows: readonly WorldActorEvent[]): void {
  const path = heldRowsPath(ledger), tmp = `${path}.${randomUUID()}.tmp`;
  try {
    const st = statSync(ledger);
    writeFileSync(tmp, JSON.stringify({ ledger: { ino: st.ino, size: st.size }, rows })); renameSync(tmp, path);
  }
  catch (error) { rmSync(tmp, { force: true }); throw error; }
}

/** Remove the keys a row appended after `held` carries: the last row in the ledger wins. Only a measured number taken later than that row stays. */
export function maskHeldRow(held: WorldActorEvent, newer: WorldActorEvent): WorldActorEvent {
  if (held.actor.id !== newer.actor.id) return held;
  const measuredLater = Date.parse(held.at) > Date.parse(newer.at);
  const actor = { ...held.actor, meta: held.actor.meta && { ...held.actor.meta } };
  for (const key of ['purpose', 'owner', 'subject', 'wake', 'kpi', 'heartbeatSource', 'slaMin', 'host'] as const) {
    if (newer.actor[key] !== undefined) delete actor[key];
  }
  if (newer.actor.mode === 'owner' && actor.mode === 'owner') {
    actor.kind = newer.actor.kind;
    if (newer.actor.registered !== undefined) delete actor.registered;
    if (newer.actor.declaredState !== undefined) delete actor.declaredState;
  }
  if (actor.meta) for (const key of Object.keys(newer.actor.meta ?? {})) {
    if (key === 'capability' && (newer.by !== 'loop:heal/readiness' || newer.actor.mode !== 'owner')) continue;
    if (measuredLater && MEASURED.has(key)) continue;
    delete actor.meta[key];
  }
  return markHeldRow({ ...held, actor });
}
