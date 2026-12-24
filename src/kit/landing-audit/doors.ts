// LANDING-AUDIT-DOOR-STOP: did the door an act knocks on answer? 12-22: 60 «repair one» orders of the hourly audit failed for one cause hour
// after hour, and notices to a full inbox were counted as sent; nothing stopped and nobody was told.
// One memory per act ⊕ cause, carried from audit row to audit row. A cause that fails `after` audits in a row stops the acts it holds (all of
// them when nothing else got through, else only the PRs that met it) and becomes one incident to its owner. One act per `probe_hours` still
// tries it; the incident closes when a tried act meets that cause no more. Pure: the caller reads, runs and raises.
import type { ActRow, AuditRow, RepairResult } from './index.js';

export interface DoorStop { readonly after: number; readonly probe_hours: number; readonly owner: string; readonly severity: string }
export interface Door { readonly act: string; readonly cause: string; readonly times: number; readonly tried_at: string; /** nothing else got through this door */ readonly all: boolean; readonly prs: readonly string[] }
/** The door answered that this PR is not its work: settled for this head, and not a broken door. */
export const NOT_MINE = 3;
export const STOPPED = 'door-stopped';
export const NO_ANSWER = 'no-answer';
const HOUR = 3_600_000; // not-policy: unit conversion
const keyOf = (a: { pr: number | null; head: string | null }): string => `${a.pr ?? '-'}@${(a.head ?? '').slice(0, 12)}`;
export const doorKey = (d: Pick<Door, 'act' | 'cause'>): string => `landing-audit-door:${d.act}:${d.cause.toLowerCase().replace(/[^a-z0-9]+/gu, '-').slice(0, 60)}`;

export function parseDoorStop(raw: unknown): DoorStop {
  const o = (raw ?? {}) as Record<string, unknown>;
  const pos = (k: string): number => { const v = o[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`op-landing-audit: door_stop.${k} must be a positive number`); return v; };
  const str = (k: string): string => { const v = o[k]; if (typeof v !== 'string' || !v) throw new Error(`op-landing-audit: door_stop.${k} required`); return v; };
  return { after: pos('after'), probe_hours: pos('probe_hours'), owner: str('owner'), severity: str('severity') };
}

/** A message the receiver's full inbox only wrote to a digest is not delivered, whatever its exit code says. */
export const undelivered = (a: Pick<ActRow, 'rc' | 'out'>): boolean => a.rc === 0 && (a.out ?? '').includes('receiver saturated');

/** What one act met at its door: a cause · null = it got through · undefined = says nothing about the door (not tried, or the PR moved on). */
export function actCause(a: ActRow): string | null | undefined {
  const out = a.out ?? '';
  if (a.rc === undefined || out.startsWith(STOPPED) || out.startsWith('head-moved')) return undefined;
  if (undelivered(a)) return `receiver-saturated ${a.owner}`;
  if (a.rc === 0 || a.rc === NOT_MINE) return null;
  const word = /^[a-z]+(?:-[a-z]+)+(?=:)/u.exec(out)?.[0];
  if (word) return word;
  const text = out.split(':').slice(0, 2).join(':').replace(/\b[0-9a-f]{7,40}\b/gu, '…').replace(/\d+/gu, '#').trim().slice(0, 80);
  return a.rc === null ? text || 'timeout' : `rc ${a.rc} ${text}`.trim();
}

/** The repair requests of earlier audits that no later audit has answered yet. */
export function openAsks(prev: readonly AuditRow[], fromMs: number): { pr: number; head: string; at: string }[] {
  const read = new Set(prev.flatMap(a => (a.results ?? []).map(r => `${r.pr}@${r.head}@${r.asked_at}`)));
  return prev.filter(a => Date.parse(a.at) >= fromMs).flatMap(a => a.acts.filter(x => x.act === 'repair-one' && x.rc === 0 && x.pr !== null && x.head)
    .map(x => ({ pr: x.pr!, head: x.head!, at: a.at }))).filter(x => !read.has(`${x.pr}@${x.head}@${x.at}`));
}

/** `met` = what each tried act of one door met. The same cause again = one more in its row · a tried act the door held that met something
 *  else = the cause is over · a stopped door stays until a held act answers; an unstopped door expires after two probes. */
function meet(doors: readonly Door[], act: string, about: (cause: string) => boolean, met: readonly { key: string; cause: string | null }[], nowMs: number, p: DoorStop): Door[] {
  const at = new Date(nowMs).toISOString();
  const next = doors.filter(d => {
    if (d.act !== act || !about(d.cause) || met.some(m => m.cause === d.cause)) return true;
    return !met.some(m => d.all || d.prs.includes(m.key)) && (d.times >= p.after || nowMs - Date.parse(d.tried_at) < 2 * p.probe_hours * HOUR);
  });
  for (const cause of new Set(met.flatMap(m => (m.cause === null ? [] : [m.cause])))) {
    const k = next.findIndex(d => d.act === act && d.cause === cause); const old = next[k];
    const row: Door = { act, cause, times: (old?.times ?? 0) + 1, tried_at: at, all: met.every(m => m.cause === cause) && (old?.all ?? true),
      prs: [...new Set([...met.filter(m => m.cause === cause).map(m => m.key), ...old?.prs ?? []])].slice(0, 40) };
    if (old) next[k] = row; else next.push(row);
  }
  return next;
}

/** Before the acts: what the lane answered since. An accepted request proves nothing — only the lane's row does. */
export const readAnswers = (doors: readonly Door[], results: readonly RepairResult[], nowMs: number, p: DoorStop): Door[] =>
  meet(doors, 'repair-one', c => c === NO_ANSWER, results.map(r => ({ key: keyOf(r), cause: r.result === NO_ANSWER ? NO_ANSWER : null })), nowMs, p);

/** After the acts: what each door did. */
export const settleActs = (doors: readonly Door[], acts: readonly ActRow[], nowMs: number, p: DoorStop): Door[] =>
  [...new Set([...doors.map(d => d.act), ...acts.map(a => a.act)])].reduce<Door[]>((all, act) => meet(all, act, c => c !== NO_ANSWER,
    acts.filter(a => a.act === act).flatMap(a => { const cause = actCause(a); return cause === undefined ? [] : [{ key: keyOf(a), cause }]; }), nowMs, p), [...doors]);

/** The planned acts a stopped door holds back this time → that door (one probe per probe_hours goes through). */
export function heldBack(doors: readonly Door[], acts: readonly ActRow[], nowMs: number, p: DoorStop): Map<ActRow, Door> {
  const out = new Map<ActRow, Door>();
  for (const d of doors) {
    if (d.times < p.after) continue;
    // Legacy merged-PR refusals were not broken doors. Drain the stopped backlog immediately after the repair door learns this answer.
    if (d.act === 'repair-goal' && d.cause === 'rc 2 autopilot goal repair: PR ## is MERGED') continue;
    let probe = nowMs - Date.parse(d.tried_at) >= p.probe_hours * HOUR;
    for (const a of acts) {
      if (a.act !== d.act || out.has(a) || !(d.all || d.prs.includes(keyOf(a)))) continue;
      if (probe) { probe = false; continue; }
      out.set(a, d);
    }
  }
  return out;
}
