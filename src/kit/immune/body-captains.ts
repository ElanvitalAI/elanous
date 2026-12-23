// IMMUNE-BODY-ZONE-FIELD-CAPTAINS: five field rows over existing verdicts, never a second liveness judge.
// Observe: guardian patrol snapshot/log. Judge: worker census and conductor results.
// Repair/handoff: durable failure inbox; its existing HEAL/RECOVERY routing owns treatment and escalation.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { WorkerCensus } from '../../worker/census.js';
import type { WorkerBody, WorkerProfile } from '../../worker/profile.js';
import { failures, recordFailure, recordFailureBatch, type Failure, type FailureCandidate } from '../failure-inbox/index.js';
import { ledgerReadState, readLedger } from '../fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { readWorldActors } from '../resource-facts/facts.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { WorldStore, worldDbPath } from '../../nexus/world/store.js';
import type { BodyKind } from './body-patrol.js';

type Captain = { kind: BodyKind; owner: string; source: 'census' | 'conductor'; bodies: WorkerBody[] };
type BodyPolicy = { kind: BodyKind; thresholdMinutes: number };
interface FailedSeenEntry { episodeAt: number; status: 'pending' | 'done'; failureId?: string; episodeId?: string }
/** `sent`: every source record already handed over. The inbox folds many records into one row, so the row cannot tell which ones it got. */
interface FailedState { lastPatrolAt: number | null; seen: Record<string, FailedSeenEntry>; sent?: string[] }
export interface CaptainRow {
  kind: BodyKind; owner: string; observed: number | null; incomplete: string | null;
  failures: string[]; at: string;
}
export const bodyCaptainsPath = (root: string) => join(root, 'immune', 'body-captains.json');
export const bodyCaptainsFailedPath = (root: string) => join(root, 'immune', 'body-captains-failed.json');

function loadPolicy(): { captains: Captain[]; lookbackMs: Map<BodyKind, number> } {
  const p = parse(readFileSync(new URL('../../../graphs/policies/immune-body.yaml', import.meta.url), 'utf8'));
  const bodies: BodyPolicy[] = p.bodies;
  const rows: Captain[] = p.field_captains;
  if (!Array.isArray(bodies) || !Array.isArray(rows) || rows.length !== bodies.length ||
      new Set(rows.map(r => r.kind)).size !== rows.length ||
      bodies.some(b => typeof b.thresholdMinutes !== 'number' || !Number.isFinite(b.thresholdMinutes) || b.thresholdMinutes <= 0) ||
      rows.some(r => !bodies.some(b => b.kind === r.kind) || !r.owner ||
        !['census', 'conductor'].includes(r.source) || !Array.isArray(r.bodies))) throw Error('Invalid body captain policy');
  return {
    captains: rows,
    lookbackMs: new Map(bodies.map(b => [b.kind, b.thresholdMinutes * 60_000])),
  };
}

function readFailedState(path: string): { state: FailedState; unreadable: boolean } {
  if (!existsSync(path)) return { state: { lastPatrolAt: null, seen: {} }, unreadable: false };
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (typeof raw !== 'object' || raw === null) return { state: { lastPatrolAt: null, seen: {} }, unreadable: true };
    const obj = raw as { lastPatrolAt?: unknown; seen?: unknown; sent?: string[] };
    if ((obj.lastPatrolAt !== null && (typeof obj.lastPatrolAt !== 'number' || !Number.isFinite(obj.lastPatrolAt))) ||
        typeof obj.seen !== 'object' || obj.seen === null || Array.isArray(obj.seen) ||
        (obj.sent !== undefined && !(Array.isArray(obj.sent) && obj.sent.every(k => typeof k === 'string'))) ||
        Object.values(obj.seen).some(value => {
          if (typeof value !== 'object' || value === null || Array.isArray(value)) return true;
          const entry = value as Record<string, unknown>;
          return typeof entry.episodeAt !== 'number' || !Number.isFinite(entry.episodeAt) ||
            (entry.status !== 'pending' && entry.status !== 'done') ||
            (entry.failureId !== undefined && typeof entry.failureId !== 'string') ||
            (entry.episodeId !== undefined && typeof entry.episodeId !== 'string');
        })) {
      return { state: { lastPatrolAt: null, seen: {} }, unreadable: true };
    }
    return { state: { lastPatrolAt: obj.lastPatrolAt, seen: { ...(obj.seen as Record<string, FailedSeenEntry>) }, ...(obj.sent ? { sent: obj.sent } : {}) }, unreadable: false };
  } catch {
    return { state: { lastPatrolAt: null, seen: {} }, unreadable: true };
  }
}

function writeAtomicJson(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value) + '\n');
  renameSync(tmp, path);
}

export function runBodyCaptains(input: { stateRoot: string; now: Date; census: WorkerCensus | null }): CaptainRow[] {
  const { stateRoot, now, census } = input;
  const dir = join(stateRoot, 'immune'); mkdirSync(dir, { recursive: true });
  const unlock = acquireLockSync(join(dir, 'body-captains.lock'), { breakDeadHolder: true });
  try {
    const { captains, lookbackMs } = loadPolicy();
    const prior = failures(stateRoot);
    const failedPath = bodyCaptainsFailedPath(stateRoot);
    const { state: failedState, unreadable: failedStateUnreadable } = readFailedState(failedPath);
    const saveFailedState = () => writeAtomicJson(failedPath, failedState);
    const candidates: (FailureCandidate & { row: CaptainRow; key: string })[] = [];
    const sent = new Set(failedState.sent), present = new Set<string>();
    const world = readWorldActors(resourceLedgerPath(stateRoot), now);
    const off = (world.actors ?? []).filter(a => a.declaredState === 'off' ||
      ['retired', 'removed', 'archived'].includes(String(a.meta.registryState ?? a.meta.state)));
    const stopped = new Set<string>();
    if (existsSync(worldDbPath(stateRoot))) {
      const store = new WorldStore(stateRoot);
      try { for (const d of store.listDesired()) if (d.run === 'stop') stopped.add(d.actorId); }
      finally { store.close(); }
    }
    const excluded = (id: string, host: string | null, seat?: string | null) =>
      stopped.has(id) || (!!seat && stopped.has(seat)) || off.some(a =>
        a.id === id || a.id === `worker:${id}` || a.id === `seat:${seat ?? id}` ||
        (['host', 'vm'].includes(a.kind) && !!host && a.host === host));
    // Same evidence is delivered once, even after triage closes it; changed evidence can open a new episode.
    const handoff = (captain: Captain, row: CaptainRow, ref: string, state: string, evidence: unknown, at: string | number) => {
      const line = `Body ${captain.kind}: ${state}`;
      const detail = JSON.stringify(evidence);
      const key = createHash('sha256').update(JSON.stringify([ref, line, detail])).digest('hex');
      // `source` settles the one record a cut can leave between the two files: counted in the inbox, not yet in `sent`.
      const old = prior.find(r => r.source === key || (r.kind === 'loop' && r.ref === ref && r.line === line && r.evidence === detail));
      present.add(key);
      if (old) { sent.add(key); row.failures.push(old.id); }
      else if (!sent.has(key)) candidates.push({ row, key, message: line, at: (typeof at === 'number' ? at : Date.parse(at)) || 0,
        report: { kind: 'loop', ref, evidence: detail, by: captain.owner, source: key } });
    };

    const handoffFailedOnce = (captain: Captain, w: WorkerProfile, row: CaptainRow): void => {
      if (failedStateUnreadable) { row.incomplete = row.incomplete ?? 'Body captain state unreadable'; return; }
      const episodeAt = w.stateSince ?? w.heartbeatAt;
      if (episodeAt === null || !Number.isFinite(episodeAt)) return;
      const ref = `worker:${w.id}`;
      const entry = failedState.seen[ref];
      const episodeId = entry?.status === 'pending'
        ? entry.episodeId ?? JSON.stringify([ref, entry.episodeAt])
        : JSON.stringify([ref, episodeAt]);
      const line = `Body ${captain.kind}: ${w.state}`;
      const detail = JSON.stringify({ host: w.host, body: w.body, state: w.state, heartbeatAt: w.heartbeatAt, parent: w.parent, cell: w.cell, episodeId });
      if (entry && (entry.episodeAt === episodeAt || entry.status === 'pending')) {
        if (entry.status === 'done') return;
        const inboxPath = join(stateRoot, 'failure-inbox.jsonl');
        const revisions: Failure[] = existsSync(inboxPath) ? readFileSync(inboxPath, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
        const existing = revisions.find(r => {
          if (r.kind !== 'loop' || r.line !== line || !r.evidence) return false;
          try {
            const evidence = JSON.parse(r.evidence) as { episodeId?: unknown; state?: unknown; body?: unknown };
            if (evidence.episodeId !== undefined) return evidence.episodeId === episodeId;
            // Previous releases wrote neither identifier. Only an attributable record at or
            // after this pending episode can acknowledge it; heartbeat may have advanced.
            return entry.episodeId === undefined && r.ref === ref && r.submitted >= entry.episodeAt &&
              evidence.state === 'failed' && evidence.body === w.body;
          } catch { return false; }
        });
        if (existing) {
          failedState.seen[ref] = { episodeAt, status: 'done', failureId: existing.id };
          saveFailedState();
          return;
        }
        const id = recordFailure(line, { kind: 'loop', ref, evidence: detail, by: captain.owner }, stateRoot, +now);
        failedState.seen[ref] = { episodeAt, status: 'done', failureId: id };
        saveFailedState();
        row.failures.push(id);
        return;
      }
      const windowMs = lookbackMs.get(captain.kind) ?? 0;
      const isOld = failedState.lastPatrolAt !== null
        ? episodeAt < failedState.lastPatrolAt
        : (+now - episodeAt > windowMs);
      if (isOld) {
        failedState.seen[ref] = { episodeAt, status: 'done' };
        saveFailedState();
        return;
      }
      failedState.seen[ref] = { episodeAt, status: 'pending', episodeId };
      saveFailedState();
      const id = recordFailure(line, { kind: 'loop', ref, evidence: detail, by: captain.owner }, stateRoot, +now);
      failedState.seen[ref] = { episodeAt, status: 'done', failureId: id };
      saveFailedState();
      row.failures.push(id);
    };

    const conductor = { dir: loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', stateRoot) };
    const rows = captains.map(captain => {
      const row: CaptainRow = { kind: captain.kind, owner: captain.owner, at: now.toISOString(), observed: null, incomplete: null, failures: [] };
      if (captain.source === 'conductor') {
        if (ledgerReadState(conductor) !== 'ok') { row.incomplete = 'Conductor ledger unavailable'; return row; }
        const batches = Object.values(readLedger(conductor).batches).filter(b => !b.executionPath || b.executionPath === 'capsule');
        row.observed = batches.length;
        for (const b of batches) {
          if (b.state === 'unreadable') row.incomplete = 'Capsule result unreadable';
          // Do not infer a dead host or kill a holder from elapsed time. Harvest owns lost/refused verdicts.
          if ((b.state === 'lost' || b.state === 'refused') && !excluded(b.id, b.host)) handoff(captain, row, `batch:${b.id}`, b.state,
            { host: b.host, at: b.at, lostAt: b.lostAt, goals: b.goals, state: b.state }, b.at);
        }
      } else {
        if (failedStateUnreadable) row.incomplete = 'Body captain state unreadable';
        if (!census || census.sourceErrors.length) { row.incomplete = census?.sourceErrors.join('; ') || 'Worker census unavailable'; return row; }
        const workers = census.profiles.filter(w => captain.bodies.includes(w.body) && !excluded(w.id, w.host, w.seat ?? (w.body === 'hand' || w.body === 'seat-tab' ? w.area : null)));
        row.observed = workers.length;
        if (census.unobserved.length) row.incomplete ??= 'Some worker hosts were not observed';
        for (const w of workers) {
          if (w.state === 'no-pane') row.incomplete ??= 'Worker pane unavailable';
          // Preserve census's progress / waiting-on-children verdict instead of adding another timeout.
          if (w.state === 'stalled') handoff(captain, row, `worker:${w.id}`, w.state,
            { host: w.host, body: w.body, state: w.state, heartbeatAt: w.heartbeatAt, parent: w.parent, cell: w.cell }, w.heartbeatAt ?? '');
          // Newly failed bodies are reported once to their captain; already-finished old records are not re-sent.
          else if (w.state === 'failed') handoffFailedOnce(captain, w, row);
        }
      }
      return row;
    });
    candidates.sort((a, b) => a.at - b.at);
    const batch = recordFailureBatch('body-captains', candidates, stateRoot, +now, c => { // written one by one: a cut tick does not hand the same ones over again
      sent.add((c as (typeof candidates)[number]).key);
      if (!failedStateUnreadable) { failedState.sent = [...sent]; saveFailedState(); }
    });
    batch.accepted.forEach((id, i) => candidates[i]!.row.failures.push(id));
    if (!failedStateUnreadable) {
      // A record is forgotten only when every source was read and no longer has it.
      const whole = rows.every(r => r.observed !== null);
      failedState.sent = [...sent].filter(k => !whole || present.has(k));
      saveFailedState();
    }
    if (batch.deferred) for (const row of rows) row.incomplete ??= `Backfill deferred: ${batch.deferred}; retry next tick`;
    if (!failedStateUnreadable && census && !census.sourceErrors.length) {
      failedState.lastPatrolAt = Math.max(failedState.lastPatrolAt ?? 0, +now);
      const maxWindow = Math.max(...lookbackMs.values());
      const activeRefs = new Set(census.profiles.map(w => `worker:${w.id}`));
      for (const [ref, entry] of Object.entries(failedState.seen)) {
        if (entry.status === 'done' && entry.episodeAt < failedState.lastPatrolAt - maxWindow && !activeRefs.has(ref)) {
          delete failedState.seen[ref];
        }
      }
      saveFailedState();
    }
    writeAtomicJson(bodyCaptainsPath(stateRoot), rows);
    return rows;
  } finally { unlock(); }
}
