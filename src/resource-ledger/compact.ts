// RESOURCE-LEDGER-COMPACT — roll superseded observations, actor patches and closed allocations out of the live resource ledger (graphs/policies/resource-ledger-compact.yaml).
// S: 12-06 the ledger was 132 MB · 378k rows, 82 % alloc.reserve/grant/release triples. Every grant and every world write reads the
//    whole file inside the one ledger lock (recordAllocEventsWith · recordWorldEventsWith) — 3.7 s a read, writers queued for minutes.
// A: planCompaction (pure) marks every row of an allocation whose close (alloc.release · alloc.reclaim) is older than the retention;
//    compactResourceLedger reads a newline-ended prefix WITHOUT the lock, writes the kept rows to a temp file and the moved rows to an
//    archive segment, then — inside the lock, briefly — copies the tail appended meanwhile and renames the temp over the live file.
//    Appends are the only writes (every writer appends under the lock), so the prefix cannot change underneath.
// 세 얼굴: 관측 = {stateRoot}/resource-ledger/compact.json · 판단 근거 = the policy file · 수복과 인계 = the archive segment holds every
//          moved row byte for byte · any failure leaves the live file as it was (the temp file is removed).
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parse } from 'yaml';
import { randomUUID } from 'node:crypto';
import { capacityDoorActor } from '../kit/capacity-door/live.js';
import { actorCheckpoint, emptyWorldFold, foldWorldInto, judgeActor } from './world-registry.js';
import { validWorldLedgerEvent, type WorldActorEvent, type WorldSweepEvent } from './world-ledger-events.js';
import { validResourceObservationEvent } from './resource-observation.js';
import { SEED_ID } from './world-seed.js';
import { parseResourceLedgerEvents, resourceLedgerPath, withResourceLedgerLock } from './resource-ledger.js';

const HOUR = 3_600_000;
export interface CompactPolicy {
  readonly retainHours: Record<string, number>;
  readonly retireKinds: string[];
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
  return { retainHours: hours as Record<string, number>, retireKinds: d.retire_kinds, brainFailureSuffix,
    retainClosedAllocHours: n('retain_closed_alloc_hours'), minBytes: n('min_bytes'), archiveKeepDays: n('archive_keep_days') };
}

const ALLOC_ROWS = new Set(['alloc.reserve', 'alloc.grant', 'alloc.queue', 'alloc.release', 'alloc.reclaim']);
const CLOSES = new Set(['alloc.release', 'alloc.reclaim']);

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
  for (const [id, group] of actors) {
    if (protectedIds.has(id)) continue;
    const actor = world.m.get(id)!;
    const retire = policy?.retireKinds.includes(actor.kind) && !keep?.has(id) && !actor.present
      && (actor.scope || actor.declaredState === 'off') && old('world-actor', lastTouch.get(id)!)
      && judgeActor(actor, new Date(now)).state === 'off';
    if (!retire && group.length === 1) continue;
    for (const i of group) moved[i] = true;
    if (retire) { retired.push(id); continue; }
    const last = JSON.parse(lines[group.at(-1)!]!.toString()) as WorldActorEvent;
    replacements.set(group[0]!, Buffer.from(JSON.stringify(actorCheckpoint(actor, last.by)) + '\n'));
  }
  return { moved, ids, replacements, retired };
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
  readonly retired?: number; /** Actors a row named meanwhile: they stay until the next run. */ readonly retireDeferred?: number; readonly checkpoints?: number; readonly tailBytes?: number; readonly segment?: string; readonly archive?: string; readonly prunedSegments?: number;
}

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

/** `seam.beforeLock` = sims only: a writer (or another compactor) acting between the unlocked read and the lock. */
export function compactResourceLedger(path: string, policy: CompactPolicy, now = new Date(), seam: { beforeLock?: () => void } = {}): CompactReport {
  const at = now.toISOString();
  if (!existsSync(path)) return { at, outcome: 'skipped', why: 'no ledger' };
  const st = statSync(path); const beforeBytes = st.size;
  if (beforeBytes < policy.minBytes) return { at, outcome: 'skipped', why: `${beforeBytes} B < min_bytes ${policy.minBytes}`, beforeBytes };
  const all = readFileSync(path);
  const { lines, end } = lineSlices(all);                   // a half-written last line stays for the tail
  const cutMs = now.getTime() - policy.retainClosedAllocHours * HOUR;
  let plan = planCompaction(lines, cutMs, policy);
  let movedRows = plan.moved.filter(Boolean).length;
  if (!movedRows) return { at, outcome: 'nothing', beforeBytes, movedRows: 0, allocations: 0 };
  const archiveDir = join(dirname(path), 'archive'); mkdirSync(archiveDir, { recursive: true });
  const segment = join(archiveDir, `events-${at.replace(/[-:]/g, '').slice(0, 15)}-${randomUUID()}.jsonl`);
  const archive = segment + '.gz';
  const pending = archive + '.tmp';
  const tmp = `${path}.compact-${randomUUID()}.tmp`;
  let tailBytes = 0, deferred = 0;
  try {
    // Compress the original prefix outside the writer lock. The plain moved-row
    // segment remains the compatibility surface for selective replay.
    writeFileSync(pending, gzipSync(all.subarray(0, end)), { flag: 'wx', flush: true });
    // World rows arrive all the time. One that names an actor being retired may revive it from its old fields, so that actor stays and
    // everything else is still compacted. The second pass keeps those; a third retires nobody and cannot meet this again.
    const keep = new Set<string>();
    let done: string | null = 'ledger lock refused';
    for (let pass = 0, again = true; again; pass++) {
      again = false;
      // the archive first (a unique segment): the moved rows exist there before the live file stops holding them
      writeFileSync(segment, Buffer.concat(lines.filter((_, i) => plan.moved[i])));
      const kept: Buffer[] = [];
      lines.forEach((line, i) => {
        const checkpoint = plan.replacements.get(i);
        if (checkpoint) kept.push(checkpoint);
        else if (!plan.moved[i]) kept.push(line);
      });
      writeFileSync(tmp, Buffer.concat(kept));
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
        if (tail.length) {
          // Concatenated gzip members decompress to the exact prefix + locked tail.
          appendFileSync(pending, gzipSync(tail), { flush: true });
          appendFileSync(tmp, tail);
        }
        renameSync(pending, archive);
        renameSync(tmp, path); done = null;
      });
      if (!again) break;
      deferred = keep.size;
      plan = planCompaction(lines, cutMs, policy, keep);
      movedRows = plan.moved.filter(Boolean).length;
      if (!movedRows) { for (const f of [pending, tmp, segment]) rmSync(f, { force: true }); return { at, outcome: 'nothing', beforeBytes, movedRows: 0, allocations: 0, retireDeferred: deferred }; }
    }
    if (done) throw new Error(done);
  } catch (e) {
    rmSync(pending, { force: true });
    rmSync(tmp, { force: true }); rmSync(segment, { force: true });   // the live file is untouched → its rows were never moved
    return { at, outcome: 'error', why: (e instanceof Error ? e.message : String(e)).slice(0, 200), beforeBytes };
  }
  // Historical patches and allocation evidence have no expiry.
  return { at, outcome: 'compacted', beforeBytes, afterBytes: statSync(path).size, movedRows, allocations: plan.ids, retired: plan.retired.length, ...(deferred ? { retireDeferred: deferred } : {}), checkpoints: plan.replacements.size, tailBytes, segment, archive, prunedSegments: 0 };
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
