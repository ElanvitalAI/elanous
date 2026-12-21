import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getPath } from '../ops-values/index.js';
import { clampOpsNumber, withOpsValues } from '../ops-values/reader.js';
import { parseStageSlotsPolicy } from '../stage-slots/policy.js';
import { stageSlotsPolicyPath } from '../stage-slots/live.js';

const snapshot = (dir: string) => join(dir, 'review-share.json');

// REVIEW-LOOP owns a single renewable allocation. A stopped loop cannot strand capacity.
export function reviewReservations(dir: string, now: number, host: string): number {
  try {
    const row = JSON.parse(readFileSync(snapshot(dir), 'utf8'));
    return row.expires > now && Array.isArray(row.hosts) ? row.hosts.filter((h: unknown) => h === host).length : 0;
  } catch { return 0; }
}

function reviewPolicy(stateRoot: string) {
  const doc = withOpsValues('stage-slots.yaml', parse(readFileSync(stageSlotsPolicyPath(), 'utf8')), { stateRoot });
  const stage = parseStageSlotsPolicy(doc).stages.review;
  const fleet = getPath(doc, ['stages', 'review', 'fleet']) as Record<string, unknown> | undefined;
  if (!stage || !fleet) return null;
  if (fleet.job_kind !== 'review-r1') throw Error('Invalid review fleet job kind');
  const bound = (name: string) => clampOpsNumber('stage-slots.yaml#stages.review.fleet.' + name, fleet[name] as number);
  return { jobKind: fleet.job_kind, reviewsPerBody: bound('reviews_per_body'), kMax: bound('k_max'),
    signalMaxAgeMin: stage.signalMaxAgeMin };
}

export function requestReviewBodies(root: string, now: number,
  demand: number | null, p50Min: number, overdue: boolean, free: number, room: readonly string[], error: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const policy = reviewPolicy(root);
  // Young queues use complete batches. Once overdue even the last partial batch can move.
  const requested = policy && demand ? Math.min(policy.kMax,
    (overdue ? Math.ceil : Math.floor)(demand / policy.reviewsPerBody)) : 0;
  const hosts = room.slice(0, Math.max(0, Math.min(requested, free)));
  const result = demand === null ? 'unknown' : !policy ? 'unwired' : !demand ? 'released'
    : !requested ? 'local' : hosts.length === requested ? 'leased' : hosts.length ? 'partial' : 'unavailable';
  const row = { now, jobKind: policy?.jobKind, demand, p50Min, overdue, requested, bodies: hosts.length, hosts, result,
    expires: now + (policy?.signalMaxAgeMin ?? 0) * 60_000, error: error || undefined };
  mkdirSync(dir, { recursive: true });
  if (demand !== null) {
    const tmp = snapshot(dir) + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify(row));
    renameSync(tmp, snapshot(dir));
  }
  appendFileSync(join(dir, 'review-decisions.jsonl'), JSON.stringify(row) + '\n');
  return { hosts, requested };
}
