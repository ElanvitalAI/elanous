// RESOURCE-LEDGER-COMPACT — roll superseded observations, actor patches and closed allocations out of the live resource ledger (graphs/policies/resource-ledger-compact.yaml).
// S: 12-06 the ledger was 132 MB · 378k rows, 82 % alloc.reserve/grant/release triples. Every grant and every world write reads the
//    whole file inside the one ledger lock (recordAllocEventsWith · recordWorldEventsWith) — 3.7 s a read, writers queued for minutes.
// A: planCompaction (pure) marks every row of an allocation whose close (alloc.release · alloc.reclaim) is older than the retention;
//    compactResourceLedger reads a newline-ended prefix WITHOUT the lock, writes the kept rows to a temp file and the moved rows to an
//    archive segment, then — inside the lock, briefly — copies the tail appended meanwhile and renames the temp over the live file.
//    Appends are the only writes (every writer appends under the lock), so the prefix cannot change underneath.
// 세 얼굴: 관측 = {stateRoot}/resource-ledger/compact.json · 판단 근거 = the policy file · 수복과 인계 = the archive segment holds every
//          moved row byte for byte · any failure leaves the live file as it was (the temp file is removed).
import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { randomUUID } from 'node:crypto';
import { capacityDoorActor } from '../kit/capacity-door/live.js';
import { actorCheckpoint, emptyWorldFold, foldWorldInto, judgeActor } from './world-registry.js';
import { validWorldLedgerEvent, type WorldActorEvent, type WorldSweepEvent } from './world-ledger-events.js';
import { validResourceObservationEvent } from './resource-observation.js';
import { SEED_ID } from './world-seed.js';
import { adoptHeldRows, dropPreparedHeldRows, heldRowsWait, prepareHeldRows, readHeldRows } from './held-overlay.js';
import { parseResourceLedgerEvents, resourceLedgerPath, withResourceLedgerLock } from './resource-ledger.js';

const HOUR = 3_600_000;
const READINESS_WRITER = 'loop:heal/readiness'; // the one writer whose `capability` the world fold takes (world-registry.ts)
export interface CompactPolicy {
  readonly retainHours: Record<string, number>;
  readonly retireKinds: string[];
  /** Writers whose host / vm rows only repeat a measurement. */
  readonly measureWriters: string[];
  /** How long such a row stays in the live ledger. */
  readonly measureHours: number;
  readonly brainFailureSuffix: number;
  readonly retainClosedAllocHours: number;
  readonly minBytes: number;
  /** Legacy policy field. Archive retention is indefinite. */
  readonly archiveKeepDays: number;
}
export const compactPolicyPath = (repo = resolve(import.meta.dir, '../..')): string => join(repo, 'graphs', 'policies', 'resource-ledger-compact.yaml');
export function parseCompactPolicy(text: string): CompactPolicy {
  const d = parse(text) as Record<string, unknown> | null;
  const n = (k: string): number => { const v = d?.[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`resource-ledger-compact policy: ${k} must be a number ≥ 0`); return v; };
  const hours = d?.retain_hours;
  if (!hours || typeof hours !== 'object' || Array.isArray(hours)
    || !Object.hasOwn(hours, 'world-actor') || !Object.hasOwn(hours, 'world-sweep')
    || Object.values(hours).some(v => !Number.isFinite(v) || v < 0)
    || !Array.isArray(d?.retire_kinds) || !d.retire_kinds.every(k => typeof k === 'string'))
    throw new Error('resource-ledger-compact: invalid retention table');
  const brainFailureSuffix = n('brain_failure_suffix');
  if (!Number.isSafeInteger(brainFailureSuffix) || !brainFailureSuffix) throw new Error('invalid brain_failure_suffix');
  if (!Array.isArray(d.measure_writers) || !d.measure_writers.every(k => typeof k === 'string')) throw new Error('resource-ledger-compact: invalid measure_writers');
  return { retainHours: hours as Record<string, number>, retireKinds: d.retire_kinds, measureWriters: d.measure_writers, measureHours: n('measure_hours'), brainFailureSuffix,
    retainClosedAllocHours: n('retain_closed_alloc_hours'), minBytes: n('min_bytes'), archiveKeepDays: n('archive_keep_days') };
}

const ALLOC_ROWS = new Set(['alloc.reserve', 'alloc.grant', 'alloc.queue', 'alloc.release', 'alloc.reclaim']);
const CLOSES = new Set(['alloc.release', 'alloc.reclaim']);

/** The fields one declaration sets, or null when the row is not a plain repeated measurement: it moves health, state or registration, names a
 *  field the fold treats specially, or comes from another writer. */
function measuredKeys(e: WorldActorEvent, before: Readonly<{ registered: boolean; meta: Record<string, unknown> }> | undefined, writers: readonly string[]): string[] | null {
  const { id: _id, kind: _kind, mode, registered, meta, ...fields } = e.actor;
  if (!before || !writers.includes(e.by) || mode !== 'owner' || e.checkpointCreatedAt || e.actor.declaredState !== undefined
    || (registered !== undefined && registered !== before.registered) || !meta) return null;
  const keys = Object.keys(meta);
  if (keys.some(k => k.startsWith('registry') || k === 'shadowRetired') || ('health' in meta && meta.health !== before.meta.health)
    || ('capability' in meta && e.by !== READINESS_WRITER)
    || keys.some(k => !Object.hasOwn(before.meta, k))) return null; // the row that names a field first stays, so the folded state keeps its key order
  return [...Object.keys(fields), ...keys.map(k => `meta.${k}`)];
}

/** Unknown, malformed and unlisted rows stay. Keep only indexes and fold state while scanning the prefix. */
export function planCompaction(lines: readonly (string | Buffer)[], cutMs: number, policy?: CompactPolicy, keep?: ReadonlySet<string>) {
  const moved = lines.map(() => false);
  const replacements = new Map<number, Buffer>();
  const alloc = new Map<string, number[]>();
  const billed = new Set<string>();
  const closedAt = new Map<string, number>();
  const world = emptyWorldFold();
  const actors = new Map<string, number[]>();
  const protectedIds = new Set<string>();
  const hostRows = new Map<string, { index: number; sets: string[]; loose: boolean }[]>();
  const lastTouch = new Map<string, number>();
  const latest = new Map<string, { index: number; time: number }>();
  const failures = new Map<string, number[]>();
  const now = cutMs + (policy?.retainClosedAllocHours ?? 0) * HOUR;
  const date = new Date(now);
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth());
  const old = (kind: string, time: number) => !!policy && time < now - policy.retainHours[kind]! * HOUR;
  const keepLatest = (key: string, index: number, time: number) => {
    if (time >= (latest.get(key)?.time ?? -Infinity)) latest.set(key, { index, time });
  };

  for (const [i, line] of lines.entries()) {
    let row: Record<string, unknown>;
    try { row = JSON.parse(line.toString()); } catch { continue; }
    if (!row || typeof row.event !== 'string') continue;
    const { event, id, at } = row;
    const time = typeof at === 'string' ? Date.parse(at) : NaN;
    if (ALLOC_ROWS.has(event) && typeof id === 'string') {
      const group = alloc.get(id) ?? [];
      group.push(i); alloc.set(id, group);
      // Monthly spend folds need the reserve/grant identity as well as release usage.
      if (event === 'alloc.release' && time >= monthStart && (row.usage as { usd?: number } | undefined)?.usd) billed.add(id);
      if (CLOSES.has(event) && Number.isFinite(time)) closedAt.set(id, Math.max(closedAt.get(id) ?? 0, time));
      continue;
    }
    if (!policy || !Object.hasOwn(policy.retainHours, event) || !Number.isFinite(time)) continue;
    if (event === 'world-actor' || event === 'world-sweep') {
      if (!validWorldLedgerEvent(row)) continue;
      const e = row as unknown as WorldActorEvent | WorldSweepEvent;
      if (e.event === 'world-actor' && (e.actor.kind === 'host' || e.actor.kind === 'vm')) {
        const keys = measuredKeys(e, world.m.get(e.actor.id), policy.measureWriters);
        const { id, kind: _k, mode: _m, meta, ...fields } = e.actor;
        // What a kept row sets counts as said again; `capability` only from the writer the fold believes.
        const sets = keys ?? [...Object.keys(fields), ...Object.keys(meta ?? {}).filter(k => k !== 'capability' || e.by === READINESS_WRITER).map(k => `meta.${k}`)];
        const rows = hostRows.get(id) ?? [];
        rows.push({ index: i, sets, loose: keys !== null && time < now - policy.measureHours * HOUR }); hostRows.set(id, rows);
      }
      foldWorldInto(world, [e]);
      if (e.event === 'world-actor') {
        const { id, kind } = e.actor;
        const group = actors.get(id) ?? [];
        group.push(i); actors.set(id, group);
        // Registry readers inspect raw health transitions. Seed detection also reads by directly.
        if (kind === 'host' || kind === 'vm' || e.by === SEED_ID) protectedIds.add(id);
        lastTouch.set(id, Math.max(time, lastTouch.get(id) ?? 0));
      } else {
        const touched = [...e.appeared, ...e.gone, ...Object.keys(e.beats)];
        for (const id of touched) lastTouch.set(id, Math.max(time, lastTouch.get(id) ?? 0));
        // Presence deltas are ordered. Beats only advance on successful sweeps for
        // already declared actors. Retain the first row that supplied each folded
        // maximum, even if a later timestamp string represents the same instant.
        moved[i] = !e.appeared.length && !e.gone.length && old(event, time);
        for (const [id, beat] of Object.entries(e.beats)) {
          // A recent touch also prevents premature retirement on the next pass.
          if (!old('world-actor', time)) keepLatest('touch:' + id, i, time);
          if (!e.ok || world.m.get(id)?.heartbeatAt !== beat) continue;
          const key = 'beat:' + id;
          const measured = Date.parse(beat);
          if (measured > (latest.get(key)?.time ?? -Infinity)) latest.set(key, { index: i, time: measured });
        }
        // A departure settles the previous successful sweep's implicit observation.
        if (e.ok && e.gone.length) {
          const previous = latest.get('ok:' + e.scope);
          if (previous) latest.set('departure:' + i, previous);
        }
        latest.set('sweep:' + e.scope, { index: i, time });
        if (e.ok) latest.set('ok:' + e.scope, { index: i, time });
      }
    } else if (event === 'world-host-observation') {
      moved[i] = old(event, time) && validWorldLedgerEvent(row);
    } else if (event === 'host-readiness-heartbeat') {
      try {
        const [e] = parseResourceLedgerEvents(line.toString());
        if (e?.event !== 'host-readiness-heartbeat') continue;
        const key = 'readiness:' + e.heartbeat.host;
        const measured = Date.parse(e.heartbeat.at);
        moved[i] = old(event, measured);
        keepLatest(key, i, measured);
      } catch { /* leave invalid rows in place */ }
    } else if (event === 'res-decision') {
      if (!old(event, time)) continue;
      try {
        const [e] = parseResourceLedgerEvents(line.toString());
        moved[i] = e?.event === 'res-decision' && e.row.actor !== capacityDoorActor;
      } catch { /* invalid decisions remain visible to the ledger reader */ }
    } else if (validResourceObservationEvent(row)) {
      const measured = typeof row.receivedAt === 'string' ? Math.min(time, Date.parse(row.receivedAt)) : time;
      moved[i] = old(event, measured);
      if (event === 'brain-observed') {
        const key = JSON.stringify([event, row.host, row.provider, row.account ?? '*', row.fact]);
        if (row.fact === 'fail') {
          const suffix = failures.get(key) ?? [];
          suffix.push(i);
          if (suffix.length > policy.brainFailureSuffix) suffix.shift();
          failures.set(key, suffix);
        } else latest.set(key, { index: i, time });
      } else {
        const key = JSON.stringify([event, event === 'subscription-observed' ? row.provider : row.host]);
        keepLatest(key, i, measured);
      }
    }
  }
  let ids = 0;
  for (const [id, time] of closedAt) if (time < cutMs && !billed.has(id)) {
    ids++;
    for (const i of alloc.get(id)!) moved[i] = true;
  }
  for (const { index } of latest.values()) moved[index] = false;
  for (const suffix of failures.values()) for (const i of suffix) moved[i] = false;
  const retired: string[] = [];
  const protectedRetirements: string[] = [];
  for (const [id, group] of actors) {
    if (protectedIds.has(id)) continue;
    const actor = world.m.get(id)!;
    // Registered actors can be revived by a state-only owner patch, even after this pass.
    const eligible = policy?.retireKinds.includes(actor.kind) && !keep?.has(id) && !actor.present
      && (actor.scope || actor.declaredState === 'off') && old('world-actor', lastTouch.get(id)!)
      && judgeActor(actor, new Date(now)).state === 'off';
    if (eligible && actor.registered) protectedRetirements.push(id);
    const retire = eligible && !actor.registered;
    if (!retire && group.length === 1) continue;
    for (const i of group) moved[i] = true;
    if (retire) { retired.push(id); continue; }
    const last = JSON.parse(lines[group.at(-1)!]!.toString()) as WorldActorEvent;
    replacements.set(group[0]!, Buffer.from(JSON.stringify(actorCheckpoint(actor, last.by)) + '\n'));
  }
  // A host or vm is measured every minute for as long as it lives, and those rows were never moved: 188,249 of them were 151 of 187 MB (12-24).
  // Newest first: an old measurement goes when a row that stays, later than it, sets everything it set.
  for (const rows of hostRows.values()) {
    const said = new Set<string>();
    for (const { index, sets, loose } of rows.reverse()) {
      if (loose && sets.every(k => said.has(k))) { moved[index] = true; continue; }
      for (const k of sets) said.add(k);
    }
  }
  return { moved, ids, replacements, retired, protectedRetirements };
}

/** The actors these appended rows speak about · null = a row cannot be read, so it may speak about any of them. */
function actorsNamed(tail: Buffer): Set<string> | null {
  const ids = new Set<string>();
  const { lines, end } = lineSlices(tail);
  if (end !== tail.length) return null;
  for (const line of lines) {
    let e: WorldActorEvent | WorldSweepEvent;
    try { e = JSON.parse(line.toString()); } catch { return null; }
    if (!e || typeof e !== 'object') return null;
    if (e.event === 'world-actor') { if (typeof e.actor?.id !== 'string') return null; ids.add(e.actor.id); }
    else if (e.event === 'world-sweep') {
      if (!validWorldLedgerEvent(e)) return null;
      for (const id of [...e.appeared, ...e.gone, ...Object.keys(e.beats)]) ids.add(id);
    }
  }
  return ids;
}

export interface CompactReport {
  readonly at: string; readonly outcome: 'compacted' | 'skipped' | 'nothing' | 'error';
  readonly why?: string; readonly beforeBytes?: number; readonly afterBytes?: number; readonly movedRows?: number; readonly allocations?: number;
  /** The last measurements beside the ledger. `not written` = the ledger was exchanged and they wait, still readable, for the next run. */
  readonly heldRows?: 'written' | 'not written';
  readonly retired?: number; /** Actors a row named meanwhile: they stay until the next run. */ readonly retireDeferred?: number; readonly checkpoints?: number; readonly tailBytes?: number; readonly segment?: string; readonly prunedSegments?: number;
}

/** A new or renamed name survives a power cut only when its folder is on disk too. */
function syncFolder(dir: string): void { const fd = openSync(dir, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } }
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 160);

function readFrom(path: string, offset: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size; const buf = Buffer.alloc(Math.max(0, size - offset)); let got = 0;
    while (got < buf.length) { const n = readSync(fd, buf, got, buf.length - got, offset + got); if (n <= 0) break; got += n; }
    return buf.subarray(0, got);
  } finally { closeSync(fd); }
}

/** Split a buffer into newline-ended line slices (bytes kept as they are · the unfinished tail is not a line). */
function lineSlices(buf: Buffer): { lines: Buffer[]; end: number } {
  const lines: Buffer[] = []; let start = 0;
  for (let i = buf.indexOf(0x0a); i !== -1; i = buf.indexOf(0x0a, start)) { lines.push(buf.subarray(start, i + 1)); start = i + 1; }
  return { lines, end: start };
}

/** Every row that names `word` in the live ledger and in what left it since `sinceMs`, by time. A row can only leave after it was written, so earlier
 *  passes hold none of the window. The live file is read first: a pass that ends in between shows a row twice, never not at all. Throws when a
 *  segment cannot be read: a part is not the history. */
export function rowsWithMoved(path: string, sinceMs: number, word: string): Record<string, unknown>[] {
  const dir = join(dirname(path), 'archive'), time = (r: Record<string, unknown>) => Date.parse(String(r.at));
  const rows = (file: string) => readFileSync(file, 'utf8').split('\n').flatMap(l => {
    if (!l.includes(word)) return [];
    try { const r = JSON.parse(l) as Record<string, unknown>; return time(r) >= sinceMs ? [r] : []; } catch { return []; } // a line still being written
  });
  const live = rows(path);
  const at = (f: string): number => { const m = /^events-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)-.*\.jsonl$/.exec(f); return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : NaN; };
  const moved = existsSync(dir) ? readdirSync(dir).filter(f => at(f) >= sinceMs - 1000).sort().flatMap(f => rows(join(dir, f))) : [];   // the name has whole seconds
  return [...moved, ...live].sort((a, b) => time(a) - time(b));
}

/** `seam` = sims only. `beforeLock`: a writer (or another compactor) acting between the unlocked read and the lock. `exchanged`: the moment
 *  after the ledger was exchanged and before its held rows are put in place. */
export interface CompactSeam { readonly beforeLock?: () => void; readonly exchanged?: () => void }
export function compactResourceLedger(path: string, policy: CompactPolicy, now = new Date(), seam: CompactSeam = {}): CompactReport {
  const at = now.toISOString();
  if (!existsSync(path)) return { at, outcome: 'skipped', why: 'no ledger' };
  if (!heldRowsWait(path)) return compactOnce(path, policy, now, at, seam);
  // An earlier run exchanged the ledger and could not put the held rows in place: that comes first, whatever this run finds to move.
  let adopted = false;
  try { withResourceLedgerLock(path, () => { adopted = adoptHeldRows(path); }); }
  catch (e) { return { at, outcome: 'error', heldRows: 'not written', why: `held rows of an earlier run still not written: ${said(e)}` }; }
  const report = compactOnce(path, policy, now, at, seam);
  return adopted && !report.heldRows ? { ...report, heldRows: 'written' } : report;
}

function compactOnce(path: string, policy: CompactPolicy, now: Date, at: string, seam: CompactSeam): CompactReport {
  const st = statSync(path); const beforeBytes = st.size;
  if (beforeBytes < policy.minBytes) return { at, outcome: 'skipped', why: `${beforeBytes} B < min_bytes ${policy.minBytes}`, beforeBytes };
  const all = readFileSync(path);
  const { lines, end } = lineSlices(all);                   // a half-written last line stays for the tail
  const cutMs = now.getTime() - policy.retainClosedAllocHours * HOUR;
  let plan = planCompaction(lines, cutMs, policy);
  let movedRows = plan.moved.filter(Boolean).length;
  if (!movedRows) {
    if (!plan.protectedRetirements.length) return { at, outcome: 'nothing', beforeBytes, movedRows: 0, allocations: 0 };
    // Even a no-op pass observes concurrent revivals of protected registrations under the writer lock.
    try {
      seam.beforeLock?.();
      let deferred = 0;
      withResourceLedgerLock(path, () => {
        const cur = statSync(path);
        if (cur.ino !== st.ino || cur.dev !== st.dev || cur.size < end) throw new Error('the ledger was replaced since the read — the next run compacts');
        const tail = readFrom(path, end);
        if (tail.length !== cur.size - end) throw new Error('short ledger tail read — retry');
        const named = actorsNamed(tail);
        deferred = named ? plan.protectedRetirements.filter(id => named.has(id)).length : plan.protectedRetirements.length;
      });
      return { at, outcome: 'nothing', beforeBytes, movedRows: 0, allocations: 0, ...(deferred ? { retireDeferred: deferred } : {}) };
    } catch (e) {
      return { at, outcome: 'error', why: (e instanceof Error ? e.message : String(e)).slice(0, 200), beforeBytes };
    }
  }
  const archiveDir = join(dirname(path), 'archive'); mkdirSync(archiveDir, { recursive: true });
  const segment = join(archiveDir, `events-${at.replace(/[-:]/g, '').slice(0, 15)}-${randomUUID()}.jsonl`);
  const tmp = `${path}.compact-${randomUUID()}.tmp`;
  let tailBytes = 0, deferred = 0, exchanged = false, heldRows: CompactReport['heldRows'], why: string | undefined;
  try {
    // World rows arrive all the time. One that names an actor being retired may revive it from its old fields, so that actor stays and
    // everything else is still compacted. The second pass keeps those; a third retires nobody and cannot meet this again.
    const keep = new Set<string>();
    let done: string | null = 'ledger lock refused';
    for (let pass = 0, again = true; again; pass++) {
      again = false;
      // the archive first (a unique segment): the moved rows exist there before the live file stops holding them
      // Only the moved rows. Until 12-31 every run also stored the whole older ledger packed, though all but the moved rows were still in the
      // live file: 254 such copies were 1.5 GB, more than half of the daily backup (COMPACTION-KEEPS-MOVED-ROWS).
      writeFileSync(segment, Buffer.concat(lines.filter((_, i) => plan.moved[i])), { flush: true });
      syncFolder(archiveDir); syncFolder(dirname(archiveDir));
      const kept: Buffer[] = [];
      lines.forEach((line, i) => {
        const checkpoint = plan.replacements.get(i);
        if (checkpoint) kept.push(checkpoint);
        else if (!plan.moved[i]) kept.push(line);
      });
      writeFileSync(tmp, Buffer.concat(kept), { flush: true });
      seam.beforeLock?.();
      withResourceLedgerLock(path, () => {
        // the file must be the one we read, only grown: another compaction (or anything that replaced it) since our read = no rename
        const cur = statSync(path);
        if (cur.ino !== st.ino || cur.dev !== st.dev || cur.size < end) { done = 'the ledger was replaced since the read — the next run compacts'; return; }
        const tail = readFrom(path, end); tailBytes = tail.length;
        if (tailBytes !== cur.size - end) { done = 'short ledger tail read — retry'; return; }
        if (plan.retired.length) {
          const named = actorsNamed(tail);
          const revived = named ? plan.retired.filter(id => named.has(id)) : plan.retired;
          if (revived.length) { for (const id of pass ? plan.retired : revived) keep.add(id); again = true; return; }
        }
        if (tail.length) appendFileSync(tmp, tail, { flush: true });
        const held = readHeldRows(path); // the last measurements belong to one ledger file: hand them to the new one
        if (held.length) prepareHeldRows(path, tmp, held); else dropPreparedHeldRows(path);
        renameSync(tmp, path); done = null; exchanged = true;
        // From here on the moved rows are only in the segment: nothing below may take it away or say that the ledger is untouched.
        if (held.length) try { seam.exchanged?.(); adoptHeldRows(path); heldRows = 'written'; }
        catch (e) { heldRows = 'not written'; why = `exchanged, held rows not written: ${said(e)}`; }
      });
      if (!again) break;
      deferred = keep.size;
      plan = planCompaction(lines, cutMs, policy, keep);
      movedRows = plan.moved.filter(Boolean).length;
      if (!movedRows) { for (const f of [tmp, segment]) rmSync(f, { force: true }); return { at, outcome: 'nothing', beforeBytes, movedRows: 0, allocations: 0, retireDeferred: deferred }; }
    }
    if (done) throw new Error(done);
  } catch (e) {
    if (!exchanged) {
      for (const f of [tmp, segment]) rmSync(f, { force: true });   // the live file is untouched → its rows were never moved
      try { dropPreparedHeldRows(path); } catch { /* rows for a file that never came: the next run removes them */ }
      return { at, outcome: 'error', why: said(e), beforeBytes };
    }
    why ??= `exchanged, then: ${said(e)}`;
  }
  // Historical patches and allocation evidence have no expiry.
  return { at, outcome: 'compacted', ...(why ? { why } : {}), ...(heldRows ? { heldRows } : {}), beforeBytes, afterBytes: statSync(path).size, movedRows, allocations: plan.ids, retired: plan.retired.length, ...(deferred ? { retireDeferred: deferred } : {}), checkpoints: plan.replacements.size, tailBytes, segment, prunedSegments: 0 };
}

/** The node's stdout line and report files: a run that compacted / found nothing / was skipped is `ok` and touches the goal file
 *  (compact.json) · an error is `error`, never touches the goal (compact-error.json instead) · a goal that cannot be written is an error. */
export function finishCompaction(dir: string, report: CompactReport): { outcome: 'ok' | 'error'; result: CompactReport['outcome']; report: CompactReport } {
  if (report.outcome === 'error') {
    try { writeFileSync(join(dir, 'compact-error.json'), JSON.stringify(report)); } catch { /* the stdout line still tells */ }
    return { outcome: 'error', result: report.outcome, report };
  }
  try { writeFileSync(join(dir, 'compact.json'), JSON.stringify(report)); }
  catch (e) { return { outcome: 'error', result: 'error', report: { ...report, why: `report not written: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` } }; }
  return { outcome: 'ok', result: report.outcome, report };
}

/** Graph node (graphs/triggers/resource-ledger-compact.yaml): one pass on this instance's ledger. */
if (import.meta.main) {
  const path = resourceLedgerPath();
  let report: CompactReport;
  try { report = compactResourceLedger(path, parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'))); }
  catch (e) { report = { at: new Date().toISOString(), outcome: 'error', why: (e instanceof Error ? e.message : String(e)).slice(0, 200) }; }
  const f = finishCompaction(dirname(path), report);
  console.log(JSON.stringify({ ...f.report, outcome: f.outcome, result: f.result }));
}
