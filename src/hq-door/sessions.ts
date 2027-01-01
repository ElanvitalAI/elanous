// HQ-DOOR-SESSIONS — the sign-ins that a finger opened stay over a restart of the door (the headquarters installs itself many times a day, and each time
// its owner had to sign in again). One owner-only file beside hq-door.json. It holds the hash of a browser's secret, never the secret: who reads the file
// opens nothing with it. How long a sign-in counts, which device it belongs to and «end all» are judged by the door at every request, as before.
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';

export const HQ_DOOR_SESSIONS_FILE = 'hq-door-sessions.json';
export interface KeptSession { readonly at: string; readonly signedAt: number; readonly usedAt: number; readonly device: string }
const fileOf = (dir: string): string => join(dir, HQ_DOOR_SESSIONS_FILE);
const isSession = (row: unknown): row is KeptSession => { const s = row as Partial<KeptSession> | null; return !!s && /^[a-f0-9]{64}$/u.test(String(s.at)) && typeof s.device === 'string' && s.device !== ''
  && Number.isSafeInteger(s.signedAt) && Number.isSafeInteger(s.usedAt); };

/** A file that others can read or change, or that is broken, brings nobody back: they sign in again. Nor does a time that has not come yet. */
export function readSessions(dir: string, now: number): readonly KeptSession[] {
  try {
    const st = lstatSync(fileOf(dir));
    if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077) !== 0)) throw new Error(`${HQ_DOOR_SESSIONS_FILE} must be a private file (0600)`);
    const rows = (JSON.parse(readFileSync(fileOf(dir), 'utf8')) as { sessions?: unknown } | null)?.sessions;
    if (!Array.isArray(rows) || !rows.every(isSession)) throw new Error(`${HQ_DOOR_SESSIONS_FILE} is malformed`);
    return rows.filter((row) => row.signedAt <= now && row.usedAt <= now);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') debug.log('hq-door', 'sessions-not-read', { error: String(error) }, { level: 'warn' });
    return [];
  }
}

/** A sign-in that could not be written down is good until the next restart. */
export function writeSessions(dir: string, sessions: readonly KeptSession[]): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const half = `${fileOf(dir)}.${process.pid}.tmp`;
    writeFileSync(half, JSON.stringify({ sessions }), { mode: 0o600 });
    renameSync(half, fileOf(dir));
  } catch (error) { debug.log('hq-door', 'sessions-not-kept', { error: String(error) }, { level: 'warn' }); }
}
