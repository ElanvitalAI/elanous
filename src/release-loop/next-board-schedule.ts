import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import { deriveCadenceClock, deriveClockFromPublishAt, loadReleaseCadencePolicy } from '../kit/release-cadence/index.js';
import { readBoardRecord } from './current-board.js';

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
