import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import { deriveCadenceClock, deriveClockFromPublishAt, loadReleaseCadencePolicy } from '../kit/release-cadence/index.js';
import { readBoardRecord } from './current-board.js';
import { nextReleaseAfter } from './release-next.js';
import { readSchedule, writeSchedule, type ScheduleRow } from './feature-store.js';

// Anchor retries and escalation to the flip's local date, even across midnight or a late cut.
export function nextBoardSchedule(version: string, root: string, stateRoot: string, now: Date, afterPublish = false) {
  const board = readBoardRecord(root);
  const flip = board?.current === version ? new Date(board.flippedAt) : afterPublish ? now : undefined;
  const policy = loadReleaseCadencePolicy();
  const offset = policy.utcOffsetMin * 60_000;
  const local = flip && new Date(flip.getTime() + offset);
  const clock = local
    ? deriveClockFromPublishAt(policy, new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1,
      policy.primary.publishHour, policy.primary.publishMinute) - offset).toISOString())
    : null;
  const { rehearsalAt, cutAt, publishAt } = clock ?? deriveCadenceClock(policy, now);
  const lead = opsNumber('release-cadence.yaml#primary.land_by_before_cut_minutes', stateRoot);
  const landBy = new Date(Date.parse(cutAt) - lead * 60_000).toISOString();
  return { rehearsalAt, landBy, cutAt, publishAt };
}

/** Hands look for work in the next scheduled release as soon as this one is cut, two hours before the publish that used to schedule it
 * (12-23 04:04 KST: 17 hands found no work). So the next release gets its row while this one can still be cut. Returns its version when it wrote one. */
export function openNextSchedule(input: { version: string; now: Date; by: string; ledgerRoot: string; stateRoot: string; read?: (version: string) => ScheduleRow | null }): string | null {
  const read = input.read ?? (v => readSchedule(v, input.ledgerRoot));
  const current = read(input.version), lead = opsNumber('release-cadence.yaml#primary.missing_schedule_p0_before_cut_minutes', input.stateRoot);
  if (!current?.cutAt || !current.publishAt || input.now.getTime() < Date.parse(current.cutAt) - lead * 60_000) return null;
  const next = nextReleaseAfter(input.version, { ledgerRoot: input.ledgerRoot }).version;
  if (read(next)?.cutAt) return null;
  const { rehearsalAt, cutAt, publishAt } = deriveClockFromPublishAt(loadReleaseCadencePolicy(), new Date(Date.parse(current.publishAt) + 24 * 3_600_000).toISOString());
  const before = opsNumber('release-cadence.yaml#primary.land_by_before_cut_minutes', input.stateRoot);
  writeSchedule(next, { rehearsalAt, landBy: new Date(Date.parse(cutAt) - before * 60_000).toISOString(), cutAt, publishAt }, input.by, input.ledgerRoot);
  return next;
}

/** Keep one durable incident per version. Recovery re-arms it and a failed post rolls back the transition. */
export function scheduleIncident(input: {
  path: string; stateRoot: string; ledgerRoot: string; version: string; now: Date;
  reason?: string; post: (body: string) => void;
}): void {
  const { path, version, reason, now, stateRoot } = input;
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('CREATE TABLE IF NOT EXISTS schedule_incidents (version TEXT PRIMARY KEY, since_at TEXT, body TEXT)');
    db.transaction(() => {
      if (!reason) {
        db.query('DELETE FROM schedule_incidents WHERE version = ?').run(version);
        return;
      }
      const prior = db.query('SELECT * FROM schedule_incidents WHERE version = ?').get(version) as { since_at: string; body: string } | null;
      const since = prior?.since_at ?? now.toISOString();
      const row = nextBoardSchedule(version, input.ledgerRoot, stateRoot, new Date(since));
      const lead = opsNumber('release-cadence.yaml#primary.missing_schedule_p0_before_cut_minutes', stateRoot);
      const severity = now.getTime() >= Date.parse(row.cutAt) - lead * 60_000 ? 'P0' : 'warning';
      const command = `eln release schedule set --version ${version} --cut-at ${row.cutAt} --land-by ${row.landBy} --rehearsal-at ${row.rehearsalAt} --publish-at ${row.publishAt}`;
      const body = `🔴 ${severity} release graph ${version}: ${reason}. Owner: OP. Check the ledger before repair.\n${command}`;
      if (prior?.body === body) return;
      db.query('INSERT OR REPLACE INTO schedule_incidents VALUES (?, ?, ?)').run(version, since, body);
      input.post(body);
    }).immediate();
  } finally { db.close(); }
}
