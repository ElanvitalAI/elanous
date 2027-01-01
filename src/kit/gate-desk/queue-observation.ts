import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadIncidentPolicy, raise, readIncidents } from '../incident/index.js';
import { debug } from '../../debug/log.js';
import { eventsSince } from './events-since.js';
import type { Job } from './index.js';

type Row = Record<string, unknown>;
const minute = 60_000;
const valid = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v !== 'unknown';
function lines(path: string, since?: number): Row[] {
  if (!existsSync(path)) throw new Error('ledger missing');
  return (since === undefined ? readFileSync(path, 'utf8') : eventsSince(path, since, undefined, 'placement')).split('\n').filter(line => line.trim()).map(line => {
    const row: unknown = JSON.parse(line);
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('invalid ledger row');
    return row as Row;
  });
}
function policyOf(text: string) {
  const p = (parse(text) as { desk?: { queue_observation?: Record<string, unknown> } }).desk?.queue_observation;
  const n = (key: string) => {
    const value = p?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`invalid queue policy ${key}`);
    return value;
  };
  const cancelWindow = n('cancel_window_min'), minimum = n('cancel_min_samples'), rate = n('cancel_rate');
  const refusalWindow = n('refusal_window_min'), refusals = n('refusal_count');
  if (rate > 1 || !Number.isInteger(minimum) || !Number.isInteger(refusals)) throw new Error('invalid queue policy');
  return { cancelWindow, minimum, rate, refusalWindow, refusals };
}
const count = (m: Record<string, number>, key: string) => { m[key] = (m[key] ?? 0) + 1; };

/** Called inside the serialized desk pass. Unreadable inputs are reported as unknown, never an empty distribution. */
export function observeJobQueue(stateRoot: string, root: string, policyText: string, now: number, listed?: () => readonly Job[]): void {
  try {
    const p = policyOf(policyText);
    const names = readdirSync(join(root, 'jobs')).filter(name => name.endsWith('.json'));
    // The desk's own list holds the text of every job file and reads again only a file that changed. It leaves out a job it cannot read: a shorter list is unknown.
    const rows = listed?.() as unknown as readonly Row[] | undefined;
    if (rows && rows.length < names.length) throw new Error('invalid job');
    const jobs = (rows ?? names.map(name => JSON.parse(readFileSync(join(root, 'jobs', name), 'utf8')) as Row)).map(job => {
      if (!valid(job.kind) || !valid(job.by) || !['queued', 'running', 'done', 'failed', 'lost', 'cancelled'].includes(String(job.status))) throw new Error('invalid job');
      return job;
    });
    const distribution = { kind: {} as Record<string, number>, by: {} as Record<string, number>, status: {} as Record<string, number> };
    for (const j of jobs) { count(distribution.kind, j.kind as string); count(distribution.by, j.by as string); count(distribution.status, j.status as string); }
    // Only this window counts. 12-25: every desk pass parsed all 651 MB of it, and answered «unknown» because of rows from long ago.
    const events = lines(join(root, 'events.jsonl'), now - p.cancelWindow * minute);
    const attempts = new Map<string, { kind: string; by: string; at: number; cancelled: boolean }>();
    for (const e of events) {
      if (!valid(e.ev) || !valid(e.at) || !Number.isFinite(Date.parse(e.at))) throw new Error('invalid event');
      const at = Date.parse(e.at);
      if (at > now) continue;
      if (e.ev === 'submitted' || e.ev === 'requeued') {
        if (!valid(e.key) || !valid(e.kind) || !valid(e.by)) throw new Error('invalid submission');
        const attempt = e.ev === 'submitted' ? 1 : e.attempt;
        if (typeof attempt !== 'number' || !Number.isInteger(attempt) || attempt < 1) throw new Error('invalid attempt');
        attempts.set(`${e.key}:${attempt}`, { kind: e.kind, by: e.by, at, cancelled: false });
      }
      if (e.ev === 'cancelled') {
        if (!valid(e.key) || typeof e.attempt !== 'number' || !Number.isInteger(e.attempt)) throw new Error('invalid cancellation');
        const attempt = attempts.get(`${e.key}:${e.attempt}`);
        // A submission from before the window is not read; its cancellation does not count in it.
        if (attempt && at >= now - p.cancelWindow * minute) attempt.cancelled = true;
      }
    }
    const rates: Record<string, { samples: number; cancelled: number; rate: number | null; requesters: string[] }> = {};
    for (const a of attempts.values()) {
      if (a.at < now - p.cancelWindow * minute) continue;
      const r = rates[a.kind] ??= { samples: 0, cancelled: 0, rate: null, requesters: [] };
      r.samples++; if (a.cancelled) r.cancelled++;
      if (!r.requesters.includes(a.by)) r.requesters.push(a.by);
    }
    for (const r of Object.values(rates)) if (r.samples >= p.minimum) r.rate = r.cancelled / r.samples;
    let refusalRows: Row[] | null = null;
    try { refusalRows = lines(join(root, 'capacity.jsonl')); } catch { /* reported unknown below */ }
    const groups = new Map<string, { owner: string; count: number }>();
    if (refusalRows) {
      const requests = new Map(refusalRows.filter(r => r.type === 'request' && valid(r.id)).map(r => [r.id as string, r]));
      const seen = new Set<string>();
      for (const r of refusalRows) {
        if (r.type !== 'response') continue;
        if (!['approved', 'partial', 'refused', 'expired'].includes(String(r.decision)) || !valid(r.requestId)) throw new Error('invalid response');
        if (r.decision !== 'refused' || seen.has(r.requestId)) continue;
        const at = valid(r.at) ? Date.parse(r.at) : NaN, req = requests.get(r.requestId);
        if (!Number.isFinite(at) || !req || !valid(req.by) || !valid(req.lane) || !valid(req.kind)) throw new Error('invalid refusal');
        if (at > now || at < now - p.refusalWindow * minute) continue;
        seen.add(r.requestId);
        const key = [req.by, req.kind, req.lane, req.jobKind ?? '', req.requiredHostTag ?? '', req.excludedHostTag ?? '', req.slots].join(':');
        const group = groups.get(key) ?? { owner: req.by, count: 0 }; group.count++; groups.set(key, group);
      }
    }
    const snapshot = { at: new Date(now).toISOString(), status: 'measured', distribution, rates,
      refusals: refusalRows ? Object.fromEntries(groups) : null };
    const temp = join(root, `queue-observation.${process.pid}.tmp`);
    writeFileSync(temp, JSON.stringify(snapshot)); renameSync(temp, join(root, 'queue-observation.json'));
    const incidentPolicy = loadIncidentPolicy().policy;
    if (!incidentPolicy) throw new Error('incident policy unavailable');
    const io = { stateRoot, policy: incidentPolicy };
    const existing = new Map(readIncidents(io).filter(i => i.state !== 'resolved').map(i => [i.key, i]));
    const open = (key: string, owner: string, detail: string) => {
      if (existing.has(key)) return;
      const result = raise(io, { key, owner, by: 'GATE-DESK', detail }, new Date(now));
      if (!result.incident || result.incident.key !== key) throw new Error(result.error ?? 'incident not opened');
      existing.set(key, result.incident);
    };
    for (const [kind, r] of Object.entries(rates)) if (r.rate !== null && r.rate > p.rate)
      for (const by of r.requesters) open(`job-queue-cancel:${kind}:${by}`, by, `${kind}: ${r.cancelled}/${r.samples} cancelled in ${p.cancelWindow} min`);
    for (const [key, group] of groups) if (group.count >= p.refusals)
      open(`job-queue-refused:${key}`, group.owner, `${group.count} matching requests refused in ${p.refusalWindow} min`);
  } catch (error) {
    debug.log('gate-desk', 'queue-observation-unmeasured', { error: String(error) });
    const temp = join(root, `queue-observation.${process.pid}.tmp`);
    writeFileSync(temp, JSON.stringify({ at: new Date(now).toISOString(), status: 'unknown', error: String(error) }));
    renameSync(temp, join(root, 'queue-observation.json'));
  }
}
