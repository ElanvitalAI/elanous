// RECLAIMED-BODY-GOES-ON, the copy half: a mission writes no copy of its work, so HQ asks its server for one while nothing is wrong.
// Observation: every copy's seconds, bytes and HQ time (checkpoints.json missionCopies ⊕ event `mission-copy`). Decision: spot-checkpoint.yaml
// hq.mission_copy — one server first, more when the last copies were quick and small. Recovery: past a limit it switches itself off, says why
// once, and stays off until a person raises `mission_copy.restart`.
import type { SpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import type { CheckpointState, LedgerView, PullEvent } from './spot-checkpoint-hq.js';

/** One snapshot a server reported: how long it took there and how much of it HQ does not have yet. */
export interface CopyLine { readonly goal: string; readonly sec: number; readonly bytes: number; readonly state: 'saved' | 'same' | 'none' | 'big' }
/** A file that stayed on its server: a login file, one with a token in it, build output, or a large file. */
export interface LeftFile { readonly goal: string; readonly kind: 'login' | 'token' | 'build' | 'large'; readonly bytes: number; readonly file: string }
export interface CopyRow { readonly at: string; readonly host: string; readonly ok: boolean; /** null = not measured: no copy came back */ readonly sec: number | null; /** the server is there and the copy had not ended when HQ stopped waiting */ readonly late?: true; /** the server went meanwhile: no word about the copying */ readonly gone?: true; readonly bytes: number; readonly hqSec: number; readonly goals: readonly string[] }
export interface MissionCopies {
  readonly rows: readonly CopyRow[]; readonly stage: number; readonly stageAt: string; readonly hosts: readonly string[];
  readonly off?: { readonly at: string; readonly why: string; readonly restart: number };
}
type Policy = SpotCheckpointPolicy['hq']['missionCopy'];

export const parseCopyLines = (out: string): CopyLine[] => out.split('\n').flatMap(line => {
  const m = /^copy ([A-Za-z0-9._-]+) (\d+) (\d+) (saved|same|none|big)$/.exec(line.trim());
  return m ? [{ goal: m[1]!, sec: Number(m[2]), bytes: Number(m[3]), state: m[4] as CopyLine['state'] }] : [];
});

export const parseLeftFiles = (out: string): LeftFile[] => out.split('\n').flatMap(line => {
  const m = /^left ([A-Za-z0-9._-]+) (login|token|build|large) (\d+) (.+)$/.exec(line);
  return m ? [{ goal: m[1]!, kind: m[2] as LeftFile['kind'], bytes: Number(m[3]), file: m[4]! }] : [];
});

/** What stayed, for the event: each login, key and large file by name; build output by folder, with its number of files. Nothing is left unsaid. */
export function leftNames(left: readonly LeftFile[]): string[] {
  const folders = new Map<string, { bytes: number; files: number }>();
  for (const x of left.filter(y => y.kind === 'build')) {
    const key = `${x.goal} ${x.file.split('/').slice(0, 2).join('/')}`, was = folders.get(key) ?? { bytes: 0, files: 0 };
    folders.set(key, { bytes: was.bytes + x.bytes, files: was.files + 1 });
  }
  return [...left.filter(x => x.kind !== 'build').map(x => `${x.goal} ${x.kind} ${x.bytes} ${x.file}`),
    ...[...folders].map(([key, n]) => `${key.replace(' ', ` build ${n.bytes} `)} (${n.files})`)];
}

const age = (now: Date, at: string): number => (+now - Date.parse(at)) / 60_000;

/** The limit the last hour of copies went past · null = none. */
export function copyLimit(rows: readonly CopyRow[], p: Policy, now: Date): string | null {
  const last = rows.at(-1), tail = rows.filter(r => !r.gone).slice(-p.stopFailures);
  if (last?.late) return `one server's copies had not ended after ${p.waitSec} s; how long they take is not measured`;
  if (last?.sec && last.sec >= p.stopCopySec) return `a copy took ${last.sec} s (limit ${p.stopCopySec})`;
  if (tail.length === p.stopFailures && tail.every(r => !r.ok)) return `${p.stopFailures} copies in a row failed`;
  const hour = rows.filter(r => age(now, r.at) < 60);
  const mb = hour.reduce((n, r) => n + r.bytes, 0) / 2 ** 20, sec = hour.reduce((n, r) => n + r.hqSec, 0);
  if (mb > p.stopHourMb) return `HQ took ${Math.round(mb)} MB in an hour (limit ${p.stopHourMb})`;
  return sec > p.stopHqSec ? `HQ spent ${Math.round(sec)} s on copies in an hour (limit ${p.stopHqSec})` : null;
}

/** A mission whose own last words say the copy was in its way. */
function hurtByCopy(l: LedgerView, rows: readonly CopyRow[], p: Policy, now: Date): string | null {
  const words = new RegExp(p.stopWords, 'i');
  for (const id of rows.filter(r => age(now, r.at) < 2 * p.everyMin).flatMap(r => r.goals)) {
    const said = l.goals[id]?.summary ?? '';
    if (l.goals[id]?.status !== 'placed' && words.test(said)) return `${id} ended right after a copy: ${said.slice(0, 120)}`;
  }
  return null;
}

/** Which servers are asked now, after the stop and the widening rules. Mutates `s.missionCopies`. */
export function copyHosts(l: LedgerView, s: CheckpointState, p: Policy, now: Date, mayBeTaken: (host: string) => boolean): { hosts: Set<string>; events: PullEvent[] } {
  const events: PullEvent[] = [], none = { hosts: new Set<string>(), events };
  if (p.everyMin <= 0) return none;
  const first: MissionCopies = { rows: [], stage: 0, stageAt: now.toISOString(), hosts: [] };
  let c = s.missionCopies ?? first;
  if (c.off?.restart === p.restart) return none;
  if (c.off) c = first;
  const why = hurtByCopy(l, c.rows, p, now) ?? copyLimit(c.rows, p, now);
  if (why) {
    s.missionCopies = { ...c, off: { at: now.toISOString(), why, restart: p.restart } };
    events.push({ kind: 'mission-copy-off', why });
    return none;
  }
  const w = p.widen, stageAt = c.stageAt, since = c.rows.filter(r => r.at >= stageAt).slice(-p.widenCopies);
  if (c.stage < p.hosts.length - 1 && since.length >= p.widenCopies && since.every(r => r.ok && r.sec !== null && r.sec <= w.copySec && r.bytes <= w.copyMb * 2 ** 20 && r.hqSec <= w.hqSec)) {
    c = { ...c, stage: c.stage + 1, stageAt: now.toISOString() };
    events.push({ kind: 'mission-copy-wider', hosts: p.hosts[c.stage] || 'all', after: since.length });
  }
  const can = [...new Set(Object.values(l.batches).filter(b => b.state === 'placed' && b.executionPath === 'mission' && mayBeTaken(b.host)).map(b => b.host))].sort();
  // the servers asked last stay the ones asked, so a canary is one server and not one at a time
  const before = c.hosts.filter(h => can.includes(h));
  const hosts = [...before, ...can.filter(h => !before.includes(h))].slice(0, p.hosts[c.stage] || can.length);
  s.missionCopies = { ...c, hosts };
  return { hosts: new Set(hosts), events };
}

export const copyDue = (s: CheckpointState, host: string, p: Policy, now: Date): boolean => {
  const last = s.missionCopies?.rows.filter(r => r.host === host).at(-1);
  return !last || age(now, last.at) >= p.everyMin;
};

/** One server was asked: what came back goes on the record for a day. */
export function noteCopy(s: CheckpointState, host: string, now: Date, r: { ok: boolean; lines: readonly CopyLine[]; late?: boolean; gone?: boolean; hqSec: number; goals: readonly string[] }): CopyRow {
  const row: CopyRow = { at: now.toISOString(), host, ok: r.ok, sec: r.late || !r.lines.length ? null : Math.max(...r.lines.map(x => x.sec)), ...(r.late ? { late: true } : {}), ...(r.gone ? { gone: true } : {}), bytes: r.lines.filter(x => x.state === 'saved').reduce((n, x) => n + x.bytes, 0),
    hqSec: Math.round(r.hqSec * 10) / 10, goals: r.goals };
  const c = s.missionCopies!;
  s.missionCopies = { ...c, rows: [...c.rows, row].filter(x => age(now, x.at) < 24 * 60) };
  return row;
}
