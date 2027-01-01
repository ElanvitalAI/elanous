import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { reviewIsClear } from './director-read.js';
import { handPath } from './fleet-lands.js';

/** HAND-GREEN-IS-A-TICKET (DIRECTOR 12-24). S: the hand line measures a PR GREEN and says so (`train.hand-verdict`). C: 237 such rows in four hours were only
 *  written down, and the system measured the same head from the start, 23 minutes in the middle, while the hand line landed it. Q: when is that GREEN the
 *  system's too? A: when the check program's own result file is there (`eln land train hand-verdict … --evidence <file>`), for exactly this head, not older than
 *  `freshness.hand_green_lands_min` (0 = off), its review has nothing open, the desk has not found it RED, main has changed none of the PR's files since, and no file is one a person lands
 *  (secrets, money, deletion, customers, the gate: measured again as before). Then it boards and lands on it, as in the hand line. Holds, conflicts with
 *  main, the share and the kinds are asked where they always are.
 *  Observation: `train.hand-verdict` with `ticket` or `noTicket`, then `train.hand-green-used`. Decision: the kept copy of the result. Recovery: no ticket = the
 *  desk measures; new reds of main go the way of every system landing (landed-red.yaml), which stops the share. */
const PREFIX = 'hand-', KEEP_MS = 86_400_000;   // not-policy: how long a used result is kept to look at
/** A sample of these GREENs is measured again by the desk (land-train.yaml#hand_compare_sample_pct). HAND-GREENS-STOP-THEMSELVES: of the newest LOOK of those
 *  answers more than WRONG are wrong = no result is a ticket. Wrong = the desk's check names a RED that is not on its main (that check has already taken out what main
 *  has too). A conflict with main says nothing about the hand line's GREEN and is counted apart, and so is a check without a result.
 *  A STOP-HAS-AN-END (DIRECTOR 12-24 20:05: a stop used to go away by itself after a day). It is written down and ends when every wrong one has its cause and a fix
 *  that is on main (`eln land train ticket-cause`), or when CLEAN newer ones were measured and none is wrong. The comparison goes on while it stands. */
const LOOK = 20, WRONG = 2, CLEAN = 60;   // not-policy: DIRECTOR 12-24 15:10, the rule of every system landing; none in 60 = at most one in twenty is wrong
const COMPARED_MS = 7 * KEEP_MS;   // not-policy: sixty newer results take longer than a day when one in four is measured
/** The check program leaves its result here. A file from anywhere else is no result. */
export const handEvidenceDir = (stateRoot: string): string => join(stateRoot, 'land-graph', 'hand-evidence');
export const handTicketName = (receipt: string): boolean => receipt.startsWith(PREFIX);
export interface HandGreen { readonly pr: number; readonly head: string; readonly main: string; readonly at: number; readonly host: string; readonly seconds: number; readonly source: string; readonly line: string; readonly sha256: string; /** the desk's own check of the same head, for one in ten */ readonly job?: string }
type Git = (args: string[]) => { readonly status: number | null; readonly stdout: string };
const dirOf = (stateRoot: string): string => join(stateRoot, 'land-graph', 'hand-greens');
const fileOf = (stateRoot: string, pr: number, head: string): string => join(dirOf(stateRoot), `${pr}-${head}.json`);

/** The one result line the check program ends with. Every part it measures has to be there and clean; `skip` = the PR changed no test of its own. */
export function readHandResult(text: string, pr: number, head: string): Pick<HandGreen, 'main' | 'host' | 'seconds' | 'line'> | string {
  const lines = text.split('\n').filter(l => new RegExp(`^${pr} `).test(l));
  if (lines.length !== 1) return lines.length ? 'the file has more than one result' : 'the file has no result of this PR';
  const line = lines[0]!.trim();
  if (!line.startsWith(`${pr} ${head.slice(0, 12)} `)) return 'the result is of another head';
  if (!/^\d+ [0-9a-f]{12} GREEN ratchet=0 iso=0 changed=(?:0|skip) newfail=0 /.test(line)) return 'the result is not a clean GREEN';
  if (/\[types=new (?!0\b)/.test(line)) return 'the result has new type errors';
  const ran = /\[remote (\S+) (\d+)s\]/.exec(line), main = /\[main ([0-9a-f]{40})\]/.exec(line);
  return ran && main && Number(ran[2]) > 0 ? { main: main[1]!, host: ran[1]!, seconds: Number(ran[2]), line } : 'the result does not name its server, its time and its main';
}

/** HAND-RED-GETS-ITS-REPAIR. What the same check, or the type check of the merged tree, says against this pull request itself: tests it changed that fail while
 *  main passes them, or new type errors. Anything else (a ratchet without its merge base, a test that ran out of time) is not measured and repairs nothing. */
export function readHandRed(text: string, pr: number, head: string): { readonly cls: 'baseline-failing-focused' | 'tsc'; readonly core: string[] } | string {
  const lines = text.split('\n'), own = lines.filter(l => new RegExp(`^${pr} `).test(l)), line = own[0]?.trim() ?? '';
  if (own.length !== 1) return own.length ? 'the file has more than one result' : 'the file has no result of this PR';
  if (!line.startsWith(`${pr} ${head.slice(0, 12)} RED `)) return 'the result is not a RED of this head';
  const type = /^\d+ [0-9a-f]{12} RED tsc-new (.*\berror TS\d+:.*)$/.exec(line);
  if (type) return { cls: 'tsc', core: [type[1]!.split('\t')[0]!.trim()] };
  const failed = lines.flatMap(l => /^ {2}NEW (\S.* > .*)$/.exec(l)?.[1]?.trim() ?? []).filter(l => !/against its merge base|timed out/.test(l));
  if (!/ changed=1 newfail=[1-9]/.test(line) || !failed.length) return 'the result names no failing test of its own';
  return { cls: 'baseline-failing-focused', core: failed.slice(0, 12) };   // not-policy: as many names as a goal is read with
}

function prune(stateRoot: string, now: number): void {
  for (const name of readdirSync(dirOf(stateRoot))) {
    const old = join(dirOf(stateRoot), name), kept = statSync(old, { throwIfNoEntry: false });
    if (kept && now - kept.mtimeMs > (load(old)?.job ? COMPARED_MS : KEEP_MS)) rmSync(old, { force: true });
  }
}
/** The desk measures this one again: remember which check it is. */
export function noteHandCompare(stateRoot: string, pr: number, head: string, job: string): void {
  const file = fileOf(stateRoot, pr, head); if (existsSync(file)) writeJsonAtomic(file, { ...JSON.parse(readFileSync(file, 'utf8')) as HandGreen, job });
}
interface Paths { readonly stateRoot: string; readonly ledgerFile?: string }
interface Wrong { readonly pr: number; readonly head: string; readonly why?: string; readonly fix?: string }
interface Stop { readonly at: number; readonly wrong: readonly Wrong[]; readonly endedAt?: number; readonly endedBy?: string }
const stopFile = (stateRoot: string): string => join(stateRoot, 'land-graph', 'hand-greens-stop.json');
/** STOP-FILE-NEVER-STOPS-THE-LINE (DIRECTOR 12-24 20:15): the landing line asks here for every PR, so nothing is thrown. A damaged file = stopped, the wrong ones
 *  unknown: no ticket, the desk measures, and sixty newer ones without a wrong one end it. */
function readStop(stateRoot: string): Stop & { readonly damaged?: true } | undefined {
  const file = stopFile(stateRoot);
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Stop;
    if (Number.isFinite(s?.at) && Array.isArray(s.wrong) && s.wrong.every(w => Number.isInteger(w?.pr) && typeof w.head === 'string')) return s;
  } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; }
  let at = 0; try { at = Math.round(statSync(file).mtimeMs); } catch { /* unreadable too: since ever */ }
  return { at, wrong: [], damaged: true };
}
/** A stop that cannot be written down still holds for whoever just counted it. */
function writeStop(paths: Paths, stop: Stop, event: string, why: string): void {
  try {
    writeJsonAtomic(stopFile(paths.stateRoot), stop);
    appendFileSync(paths.ledgerFile ?? join(paths.stateRoot, 'land-graph', 'train.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), event, why, prs: stop.wrong.map(w => w.pr) })}\n`);
  } catch (e) { debug.log('land-train', 'tickets-stop-not-written', { event, why: String(e) }, { level: 'warn' }); }
}
/** Why one of the wrong ones was wrong, and the commit that repairs it. A word back = not taken. */
export function noteTicketCause(paths: Paths, git: Git, input: { pr: number; why: string; fix: string }, now = Date.now()): string | undefined {
  const stop = readStop(paths.stateRoot);
  if (!stop || stop.endedAt !== undefined) return 'the tickets are not stopped';
  if (!stop.wrong.some(w => w.pr === input.pr)) return `#${input.pr} is not one of the wrong ones: ${stop.wrong.map(w => `#${w.pr}`).join(' ')}`;
  if (!input.why.trim()) return 'no cause given';
  if (!/^[0-9a-f]{40}$/.test(input.fix) || git(['merge-base', '--is-ancestor', input.fix, 'origin/main']).status !== 0) return 'the fix is not on main';
  const wrong = stop.wrong.map(w => w.pr === input.pr ? { ...w, why: input.why.trim(), fix: input.fix } : w);
  const next: Stop = { at: stop.at, wrong, ...(wrong.every(w => w.fix) ? { endedAt: now, endedBy: 'every cause is repaired on main' } : {}) };
  writeStop(paths, next, next.endedAt === undefined ? 'train.ticket-cause' : 'train.tickets-on', next.endedBy ?? `#${input.pr}: ${input.why.trim().slice(0, 200)}`);
  return JSON.stringify(readStop(paths.stateRoot)) === JSON.stringify(next) ? undefined : 'it could not be written down';
}
const load = (file: string): HandGreen | undefined => { try { return JSON.parse(readFileSync(file, 'utf8')) as HandGreen; } catch { return undefined; } };
/** Keep a copy of the result. A word back = why it is no ticket. */
export function saveHandGreen(stateRoot: string, input: { pr: number; head: string; source: string; evidence: string }, now = Date.now()): string | undefined {
  const s = lstatSync(input.evidence, { throwIfNoEntry: false });
  if (!s?.isFile() || s.size > 65_536) return 'no result file'; // not-policy: the check program writes one line
  const dir = handEvidenceDir(stateRoot);
  if (!existsSync(dir) || realpathSync(dirname(input.evidence)) !== realpathSync(dir)) return `the file is not in ${dir}`;
  const text = readFileSync(input.evidence, 'utf8'), read = readHandResult(text, input.pr, input.head), at = Math.round(s.mtimeMs);
  if (typeof read === 'string') return read;
  if (at > now + 60_000) return 'the result file is from the future'; // not-policy: clock noise of one machine
  mkdirSync(dirOf(stateRoot), { recursive: true });
  prune(stateRoot, now);
  const before = load(fileOf(stateRoot, input.pr, input.head));   // sent twice: the desk's own check of it stays counted
  writeJsonAtomic(fileOf(stateRoot, input.pr, input.head), { ...(before?.job ? { job: before.job } : {}), pr: input.pr, head: input.head, ...read, at, source: input.source, sha256: createHash('sha256').update(text).digest('hex') } satisfies HandGreen);
  return undefined;
}

export function handGreens(paths: Paths, git: Git, maxAgeMs: () => number, /** the desk's newest result of this head is RED: that stands */ red: (pr: number, head: string) => boolean = () => false, now: () => number = Date.now,
  /** what the desk's own check said · undefined = not ended, or no result */ answer: (job: string) => 'green' | 'red' | 'conflict' | undefined = () => undefined) {
  const name = (row: HandGreen): string => `${PREFIX}${row.pr}-${row.head.slice(0, 12)}`;
  const names = (args: string[]): string[] | null => { const r = git(['diff', '--name-only', '-z', '--no-renames', ...args]); return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null; };
  const all = (): HandGreen[] => existsSync(dirOf(paths.stateRoot)) ? readdirSync(dirOf(paths.stateRoot)).flatMap(f => load(join(dirOf(paths.stateRoot), f)) ?? []) : [];
  /** How often the desk said otherwise. */
  const compared = () => {
    const read = readStop(paths.stateRoot); let stop: Stop | undefined = read && { at: read.at, wrong: read.wrong, ...(read.endedAt === undefined ? {} : { endedAt: read.endedAt, endedBy: read.endedBy }) };
    if (read?.damaged) writeStop(paths, stop!, 'train.tickets-stopped', 'the note of the stop was damaged: which ones were wrong is not known');
    const from = stop && stop.endedAt === undefined ? Math.min(stop.at, now() - KEEP_MS) : now() - KEEP_MS;   // older answers are read by nobody
    const asked = all().filter(r => r.job && r.at >= from).sort((a, b) => b.at - a.at).map(r => ({ pr: r.pr, head: r.head, at: r.at, a: answer(r.job!) })), told = asked.filter(x => x.a === 'green' || x.a === 'red');
    const shown = (list: readonly { pr: number; head: string }[]) => list.map(x => `#${x.pr}@${x.head.slice(0, 12)}`), known = (x: { pr: number; head: string }) => !!stop?.wrong.some(w => w.pr === x.pr && w.head === x.head);
    const day = asked.filter(x => now() - x.at <= KEEP_MS), apart = { conflicts: day.filter(x => x.a === 'conflict').length, unmeasured: day.filter(x => !x.a).length };
    if (stop && stop.endedAt === undefined) {
      const since = told.filter(x => x.at > stop!.at && !known(x)), wrong = since.filter(x => x.a === 'red');
      const clean = since.slice(0, CLEAN);
      if (wrong.length) stop = { ...stop, at: Math.max(...wrong.map(x => x.at)), wrong: [...stop.wrong, ...wrong.map(({ pr, head }) => ({ pr, head }))] };   // the sixty start again
      else if (clean.length >= CLEAN) stop = { ...stop, endedAt: now(), endedBy: `${CLEAN} newer ones and none wrong` };
      if (wrong.length || stop.endedAt !== undefined) writeStop(paths, stop, wrong.length ? 'train.tickets-stopped' : 'train.tickets-on', stop.endedBy ?? 'one more was wrong');
      if (stop.endedAt === undefined) return { measured: wrong.length ? 0 : clean.length, wrong: shown(stop.wrong), ...apart, stopped: true };
    }
    // What a stop has already named does not stop twice.
    const said = told.filter(x => now() - x.at <= KEEP_MS && !known(x)).slice(0, LOOK), red = said.filter(x => x.a === 'red'), stopped = red.length > WRONG;
    if (stopped) writeStop(paths, { at: Math.max(...red.map(x => x.at)), wrong: red.map(({ pr, head }) => ({ pr, head })) }, 'train.tickets-stopped', `${red.length} of the newest ${said.length} were wrong`);
    return { measured: said.length, wrong: shown(red), ...apart, stopped };
  };
  const good = (row: HandGreen, main: string, max: number): boolean => {
    const age = now() - row.at;
    if (!(age <= max) || !reviewIsClear(paths.stateRoot, row.pr, row.head)) return false;
    const own = names([`${main}...${row.head}`]);
    if (!own?.length || handPath(own)) return false;
    return (row.main === main || names([row.main, main, '--', ...own.map(f => `:(literal)${f}`)])?.length === 0) && !red(row.pr, row.head);
  };
  const get = (pr: number, head: string, /** the main it is to land on */ main = 'origin/main'): HandGreen | undefined => {
    const max = maxAgeMs();
    if (!(max > 0) || !/^[0-9a-f]{40}$/.test(head)) return undefined;
    const row = load(fileOf(paths.stateRoot, pr, head));
    return row?.pr === pr && row.head === head && !compared().stopped && good(row, main, max) ? row : undefined;
  };
  return {
    get, compared,
    ticket(pr: number, head: string): string | undefined { const row = get(pr, head); return row && name(row); },
    /** Results younger than `since`, or whose review ended after it. */
    scan(since: number) {
      // ONE-LOOK-ONE-LIMIT (12-29): asked for each of 2,000 kept results, this one value (the policy file and the settings store, 7 ms) kept the landing worker standing 15 s of every look.
      const max = maxAgeMs();
      if (!(max > 0) || !existsSync(dirOf(paths.stateRoot))) return [];
      prune(paths.stateRoot, now());
      const rows = all(), young = rows.filter(row => now() - row.at <= max);
      if (!young.length || compared().stopped) return [];
      // One reading of main for all of them: a PR that landed costs no reading of its files, and its result goes.
      const log = git(['log', 'origin/main', '--format=%s', `--since=${new Date(Math.min(...young.map(r => r.at)) - 3_600_000).toISOString()}`]);
      const landed = new Set(log.status === 0 ? [...log.stdout.matchAll(/\(#(\d+)\)$/gm)].map(m => Number(m[1])) : []);
      return young.flatMap(row => {
        if (landed.has(row.pr)) { if (!row.job) rmSync(fileOf(paths.stateRoot, row.pr, row.head), { force: true }); return []; }
        const review = statSync(join(paths.stateRoot, 'review-results', `pr-${row.pr}-${row.head.slice(0, 12)}.json`), { throwIfNoEntry: false });
        const at = Math.max(row.at, Math.round(review?.mtimeMs ?? 0));
        return at >= since && good(row, 'origin/main', max) ? [{ pr: row.pr, head: row.head, at, receipt: name(row) }] : [];
      });
    },
  };
}
