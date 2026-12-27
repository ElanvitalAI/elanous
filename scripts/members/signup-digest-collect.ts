// MEMBER-SIGNUP-DIGEST-1213 — the member-host half: read the member ledger, minimize, print JSON. Self-contained on purpose
// (bun:sqlite only · no repo import): the HQ trigger pipes this file over IAP ssh into `bun run -` on the member host, so the
// digest does not wait for a member-server release, and the raw e-mail never leaves the host — only its domain does.
//
// Usage (member host): bun run - collect --since <ISO> --until <ISO> [--db <path>]   (stdin = this file)
// Output: one JSON line {"schema":1,"since":…,"until":…,"rows":[{"handle","createdAt","source","emailDomain"}]}
import { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type SignupSource = 'referral' | 'code' | 'direct';
export interface SignupDigestRow {
  readonly handle: string | null;
  readonly createdAt: string;
  readonly source: SignupSource;
  /** Only the part after «@», lower-cased — never the local part. */
  readonly emailDomain: string;
}

export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  const domain = at >= 0 ? email.slice(at + 1).trim().toLowerCase() : '';
  return /^[a-z0-9.-]{1,253}$/.test(domain) ? domain : '?';
}

/** New members with since < created_at ≤ until — both sides normalized to millisecond ISO in SQL (a «…:00Z» cursor and a
 *  «…:00.500Z» row compare as times, not as strings). Opened read/write without create — a WAL
 *  ledger opened `readonly` fails without its -shm (ENT-1213 rehearsal) — and only SELECTs are run. */
export function collectSignups(dbPath: string, since: string, until: string): SignupDigestRow[] {
  const db = new Database(dbPath, { readwrite: true, create: false });
  try {
    const hasHandles = Boolean(db.query("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'member_handles'").get());
    const rows = db.query(`SELECT m.email AS email, m.created_at AS created_at, m.invited_by AS invited_by, m.event_code AS event_code,
        ${hasHandles ? 'h.handle' : 'NULL'} AS handle
      FROM members m ${hasHandles ? 'LEFT JOIN member_handles h ON h.member_id = m.id' : ''}
      WHERE strftime('%Y-%m-%dT%H:%M:%fZ', m.created_at) > strftime('%Y-%m-%dT%H:%M:%fZ', ?)
        AND strftime('%Y-%m-%dT%H:%M:%fZ', m.created_at) <= strftime('%Y-%m-%dT%H:%M:%fZ', ?)
      ORDER BY m.created_at ASC, m.id ASC`)
      .all(since, until) as Array<{ email: string; created_at: string; invited_by: string | null; event_code: string | null; handle: string | null }>;
    return rows.map((row) => ({
      handle: row.handle ?? null,
      createdAt: row.created_at,
      source: row.invited_by ? 'referral' : row.event_code ? 'code' : 'direct',
      emailDomain: emailDomain(String(row.email ?? '')),
    }));
  } finally { db.close(); }
}

function arg(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

export const SIGNUP_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

if (process.argv[2] === 'collect') {
  const argv = process.argv.slice(2);
  {
    const since = arg(argv, '--since'); const until = arg(argv, '--until');
    if (!since || !until || !SIGNUP_TIME.test(since) || !SIGNUP_TIME.test(until)) { console.error('signup-digest-collect: --since/--until must be UTC ISO'); process.exit(2); }
    const given = arg(argv, '--db');
    // a home-relative policy path (`~/…`) is resolved here too — the remote shell expands it, a quoted/local call may not
    const dbPath = given ? (given.startsWith('~/') ? join(homedir(), given.slice(2)) : given) : join(homedir(), '.elanous', 'nexus', 'members', 'members.sqlite');
    console.log(JSON.stringify({ schema: 1, since, until, rows: collectSignups(dbPath, since, until) }));
  }
}
