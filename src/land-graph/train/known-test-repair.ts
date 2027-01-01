import { repairKey } from './repair-pr.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { isOperatingHouse } from '../../instance/resolve.js';
import { liveTrainRepo } from '../../kit/host-paths/live.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { liveMergedPrs, readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { closeFailure, failures, greenSince, submitFailure } from '../../kit/failure-inbox/index.js';
import { neverOnMain } from '../../kit/failure-inbox/close-evidence.js';
import { UNSTEADY } from '../../worker/already-green.js';
import { inbox, type TestReport } from './known-tests.js';
import { ratchetIncident } from './main-red-state.js';
import { testSubjects } from './test-subject.js';

interface Row {
  testId: string;
  firstSeen: string;
  reporter: string;
  owner: 'RECOVERY';
  goalId: string;
  dispatched?: string;
  pr?: number;
  closed?: string;
  /** SECOND-RED-ON-ANOTHER-SERVER: the server of the first red ('' = not known), while no other server has seen it. No goal is asked for. */
  waits?: string;
  /** OLD-RED-BRINGS-NOTHING-BACK: the commit of main on which its repair last found the test green. Only a red on a later commit is a new one. */
  after?: string;
  /** Where the red was last seen, and what the test printed there. */
  seen?: { host?: string; main?: string; said?: string };
  /** GREEN-AGAIN-IS-UNSTEADY: each time this test was red and then green without a repair, newest last. */
  greens?: { at: string; /** the commit it was green on */ main: string; /** the server that saw it red, and what it printed there */ host?: string; said?: string }[];
  /** The one cell for a test that did so too often. While it is open no red of this test asks for a repair of its own. */
  unsteady?: string;
}

const UNSTEADY_DAYS = 7, UNSTEADY_TIMES = 3; // not-policy: order of 31 Dec: at the third time in a week one cell, not a third repair
const lately = (row: Pick<Row, 'greens'>, now: Date) => (row.greens ?? []).filter(g => +now - Date.parse(g.at) <= UNSTEADY_DAYS * 86_400_000);
/** Its repair ended with the test green and without a pull request: nothing was wrong with that commit, so the test gives both answers. */
function noteGreen(row: Row, goal: { greenReceipt?: string; pr?: number | null } | undefined, at: number, now: Date): void {
  const main = greenOn(goal?.greenReceipt), date = new Date(at).toISOString();
  if (!main || goal?.pr || row.pr || row.unsteady || row.greens?.some(g => g.at === date)) return;
  row.greens = [...lately(row, now), { at: date, main, ...(row.seen?.host ? { host: row.seen.host } : {}), ...(row.seen?.said ? { said: row.seen.said } : {}) }];
}

/** What is known about a red test of main, for the record its repair reads. Nothing known = no line. */
export function redEvidence(root: string, row: Pick<Row, 'testId' | 'after' | 'seen'>): string | undefined {
  const { host, main, said } = row.seen ?? {};
  let suspects: number[] = [];
  try {
    const book = JSON.parse(readFileSync(join(root, 'land-graph', 'landed-red.json'), 'utf8')) as { cases?: Record<string, { pr: number; tests?: Record<string, { hosts?: string[] }> }> };
    suspects = Object.values(book.cases ?? {}).filter(c => c.tests?.[row.testId]?.hosts?.length).map(c => c.pr);
  } catch { /* no landing was measured for it */ }
  const lines = [...(host || main ? [`Red${host ? ` on ${host}` : ''}${main ? ` on main ${main}` : ''}.`] : []), ...(row.after ? [`Last seen green on main ${row.after}.`] : []),
    ...(suspects.length ? [`Red after this landing and green right before it: ${suspects.map(n => '#' + n).join(', ')}.`] : []), ...(said ? [`It printed:\n${said}`] : [])];
  return lines.length ? lines.join('\n') : undefined;
}

/** The commit of main in the receipt of a repair that ended with its test green · undefined = the receipt names none. */
const greenOn = (receipt: string | undefined): string | undefined => /^test green ([0-9a-f]{40})\b/u.exec(receipt ?? '')?.[1];

/** One server says its short name in one report and its full name in another. An address stays whole. */
const serverName = (host: string): string => /^[\d.]+$|:/.test(host) ? host : host.split('.')[0]!.toLowerCase();

const testFileOf = (testId: string): string | null => /^(\S+\.test\.[cm]?[jt]sx?)(?:\s|$)/u.exec(testId)?.[1] ?? null;
/** The files main does not have now, asked in one call. A git that does not answer names none. */
function notOnMain(git: GitRun, files: readonly string[]): Set<string> {
  if (!files.length) return new Set();
  const inside = files.filter(f => !f.startsWith('/')), tree = inside.length ? git(['ls-tree', '-r', '--name-only', 'origin/main', '--', ...inside]) : null;
  if (tree && tree.status !== 0) return new Set();
  const has = new Set(tree?.stdout.split('\n'));
  return new Set(files.filter(f => !has.has(f)));
}

const UNREAD_GIT: GitRun = () => ({ status: 1, stdout: '', stderr: '' });

export async function knownTestTick(root: string, now: Date, fixed?: (key: string, pr: number) => void, git?: GitRun) {
  const path = join(root, 'land-graph', 'known-tests.json');
  const queue = inbox(root);
  mkdirSync(queue, { recursive: true });
  const release = acquireLockSync(path + '.lock', { breakDeadHolder: true, maxTries: 1 });
  try {
    const rows: Row[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).rows : [];
    const files = readdirSync(queue).filter(f => f.endsWith('.json')).map(f => join(queue, f));
    const reports = files.map(f => JSON.parse(readFileSync(f, 'utf8')) as TestReport).sort((a, b) => a.at.localeCompare(b.at));
    const byTest = new Map(rows.map(row => [repairKey(row.testId), row]));
    // A synthetic or isolated state root has no real train repo unless the caller passes one; reading liveTrainRepo() there rejects synthetic test files against real origin/main.
    const incident = ratchetIncident(root), effectiveGit = git ?? (isOperatingHouse(root) || process.env.LAND_TRAIN_REPO?.trim() ? gitAt(liveTrainRepo()) : UNREAD_GIT);
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    let read: ReturnType<typeof readLedger>['goals'] | undefined;
    const goalsNow = () => read ??= readLedger({ dir }).goals;   // one read a tick, and none when nothing asks
    const later = new Map<string, boolean>();
    /** Was this red seen on a commit of main after the green? A report that names no commit cannot say so. A git that does not answer leaves it to the time of the report. */
    const isLater = (main: string | undefined, green: string): boolean => {
      if (!main) return false;
      const key = main + ' ' + green;
      if (!later.has(key)) later.set(key, effectiveGit(['merge-base', '--is-ancestor', main, green]).status !== 0);
      return later.get(key)!;
    };
    let old = 0, foreign = 0;
    const reported = [...new Set(reports.flatMap(r => r.tests.map(testFileOf)).filter((f): f is string => !!f))];
    const absent = notOnMain(effectiveGit, reported), never = new Map<string, boolean>();
    /** TEST-NEVER-ON-MAIN: a helper reports a test of its own branch as red on main (24 of 625 on 12-29). A main that cannot be read refuses nothing. */
    const neverMains = (testId: string): boolean => {
      const file = testFileOf(testId);
      if (!file || !absent.has(file)) return false;
      if (!never.has(file)) try { never.set(file, neverOnMain(effectiveGit, file)); }
        catch (error) { never.set(file, false); console.error('LAND known tests: the history of main could not be read', file, error); }
      return never.get(file)!;
    };
    // What has ended is over before the new reports are read: a red after that end is a new one, and not one more report of the ended row.
    if (reports.length && rows.some(r => !r.closed)) {
      const goals = goalsNow();
      const tickets = new Map(failures(root).map(r => [r.goalId, r]));
      for (const row of rows) if (!row.closed) {
        const own = goals[row.goalId]?.status === 'done' ? greenSince(goals[row.goalId]) : null, end = tickets.get(row.goalId)?.closed ?? own;
        if (own !== null && Date.parse(row.firstSeen) <= own) noteGreen(row, goals[row.goalId], own, now);
        if (end !== null && Date.parse(row.firstSeen) <= end) row.closed = new Date(end).toISOString();
      }
    }
    for (const report of reports) {
      for (const testId of report.tests) {
        const key = repairKey(testId);
        const prior = byTest.get(key);
        if (report.green) {   // the answer to a red that waited: it ends that red and no later one
          if (prior && !prior.closed && prior.waits !== undefined && report.main) { noteGreen(prior, { greenReceipt: `test green ${report.main}` }, Date.parse(report.at), now); prior.closed = report.at; prior.after = report.main; }
          continue;
        }
        if (!prior && !report.incident && neverMains(testId)) { foreign++; continue; }
        // 12-29: 324 of 1,609 waiting repairs had ended with their test green on main. A check that began on an older main reports its red after that
        // green, and by time alone it read as a new failure.
        const green = prior && !report.incident ? greenOn(goalsNow()[prior.goalId]?.greenReceipt) ?? prior.after : undefined;
        if (green && !isLater(report.main, green)) { old++; continue; }
        // 12-29: of 30 waiting repairs measured anew 13 were green, and nearly every one had been seen red once, on one server.
        if (prior && !prior.closed && prior.waits !== undefined) {
          if (report.host === undefined || (report.host && prior.waits && serverName(report.host) !== serverName(prior.waits))) delete prior.waits;
          else prior.waits ||= report.host;
        }
        const said = report.said?.[testId], seen = report.host || report.main || said ? { seen: { ...(report.host ? { host: report.host } : {}), ...(report.main ? { main: report.main } : {}), ...(said ? { said } : {}) } } : {};
        if (prior && !prior.closed && (said || !prior.seen?.said)) Object.assign(prior, seen);
        if (prior && (!prior.closed || prior.closed >= report.at)) continue;
        // Every check in the same ratchet receipt shares its incident repair.
        const existing = report.incident;
        const hash = createHash('sha256').update(JSON.stringify([testId, report.at])).digest('hex').slice(0, 20).toUpperCase();
        const cell = prior?.unsteady ? failures(root).find(f => f.goalId === prior.unsteady) : undefined, unsteady = prior?.unsteady && !cell?.closed ? prior.unsteady : undefined;
        const greens = prior && !prior.unsteady ? lately(prior, now) : [];   // the cell is over: counted from the beginning
        const row: Row = { testId, owner: 'RECOVERY', reporter: report.reporter, firstSeen: report.at,
          goalId: existing ?? unsteady ?? 'FU-MAIN-' + hash, ...(unsteady ? { unsteady } : {}), ...(greens.length ? { greens } : {}), ...(report.host !== undefined && !existing ? { waits: report.host } : {}), ...(green ? { after: green } : {}), ...seen };
        if (prior) rows[rows.indexOf(prior)] = row; else rows.push(row);
        byTest.set(key, row);
      }
    }
    if (old) console.log(`LAND known tests: ${old} reds were seen on a main no later than the green of their repair, or name no commit: nothing comes back for them`);
    if (foreign) console.log(`LAND known tests: ${foreign} reds name a test file that main never had: they belong to the branch that wrote it`);
    for (const row of rows) if (row.closed && row.seen) delete row.seen;   // the failure record keeps it
    const save = () => writeJsonAtomic(path, { at: now.toISOString(), rows,
      known_failing_tests_on_main: rows.filter(r => !r.closed && r.waits === undefined).length, seen_on_one_server: rows.filter(r => !r.closed && r.waits !== undefined).length, red_and_green_lately: rows.filter(r => lately(r, now).length).length });
    save(); // persist identity before enqueue. A crash replays the same goal id.
    const open = rows.filter(r => !r.closed), asks: Row[] = [];
    if (open.length) {
      const tickets = new Map(failures(root).map(r => [r.goalId, r]));
      const goals = goalsNow();
      const merged = liveMergedPrs(root);
      const subjectOf = testSubjects(root, effectiveGit, open.map(row => row.testId));
      for (const row of open) {
        const subject = subjectOf(row.testId);
        if (subject && 'renamedTo' in subject) {
          row.testId = subject.renamedTo;
          continue;
        }
        if (subject && 'removed' in subject) {
          const ticket = tickets.get(row.goalId);
          if (ticket && !ticket.closed) await closeFailure(ticket.id, 'test-gone ' + subject.removed, root, +now, { git: effectiveGit });
          row.closed = now.toISOString();
          continue;
        }
        const ticket = tickets.get(row.goalId);
        if (ticket?.closed) { row.closed = new Date(ticket.closed).toISOString(); continue; }
        const goal = goals[row.goalId];
        // An already-open ratchet repair can land before the first LAND tick.
        const landed = reports.find(r => r.landed && r.incident === row.goalId);
        row.pr ??= landed?.landed ?? goal?.pr ?? (incident?.goalId === row.goalId ? incident.fixPr ?? undefined : undefined);
        if (goal) row.dispatched ??= goal.at;
        // A repair that ended with its test green is over. The next red after that is reported again, and the failure record says so.
        const green = goal?.status === 'done' ? greenSince(goal) : null;
        if (green !== null && Date.parse(row.firstSeen) <= green) { noteGreen(row, goal, green, now); row.closed = new Date(green).toISOString(); continue; }
        if (row.pr && (merged?.has(row.pr) || reports.some(r => r.landed === row.pr))) {
          fixed?.(goal?.repairKey ?? repairKey(row.testId), row.pr);
          // merged?.has(row.pr) or a land report already witnessed the merge; avoid re-querying GitHub inside closeFailure.
          if (ticket) await closeFailure(ticket.id, 'PR merged #' + row.pr, root, +now, { pr: n => ({ number: n, state: 'MERGED', mergedAt: now.toISOString(), body: '' }) });
          row.closed = now.toISOString();
        } else if (!row.dispatched && !row.pr && !ticket && row.waits === undefined) asks.push(row);
      }
      save();
    }
    for (const file of files) unlinkSync(file);
    // KNOWN-REDS-REACH-A-GOAL: each new goal takes seconds, and on 12-23 a tick with 796 of them ended before it reached the newest one or removed a
    // report. The newest failures go first, only so many a tick, and each is saved: the next tick goes on from there.
    let left = opsNumber('main-red.yaml#known_goals_per_tick', root);
    for (const row of rows.filter(r => !r.unsteady && lately(r, now).length >= UNSTEADY_TIMES).slice(0, left)) {
      const times = lately(row, now), id = 'FU-MAIN-' + createHash('sha256').update(JSON.stringify(['unsteady', row.testId, times.at(-1)!.at])).digest('hex').slice(0, 20).toUpperCase();
      row.unsteady = id; save();
      await submitFailure(`${row.testId} ${UNSTEADY} main: red and then green without a repair, ${times.length} times in ${UNSTEADY_DAYS} days`, { kind: 'test', ref: row.testId, goalId: id, by: 'unsteady',
        evidence: times.map((g, i) => `${i + 1}. Red${g.host ? ` on ${g.host}` : ''}, green on main ${g.main} at ${g.at}.${g.said ? `\nIt printed:\n${g.said}` : ' Its output was not kept.'}`).join('\n') }, root, +now);
      left -= 1;
    }
    asks.sort((a, b) => b.firstSeen.localeCompare(a.firstSeen));
    for (const row of asks.filter(r => !r.unsteady).slice(0, left)) {
      const submitted = await submitFailure(row.testId, { kind: 'test', ref: row.testId,
        goalId: row.goalId, by: row.reporter, evidence: redEvidence(root, row) }, root, +now);
      row.goalId = submitted.goalId ?? row.goalId;
      // a goal that still waits for the conductor is stamped when it is in the ledger (above)
      if (submitted.status !== 'new' && !submitted.queued) row.dispatched = now.toISOString();
      save();
    }
    return rows;
  } finally { release(); }
}
