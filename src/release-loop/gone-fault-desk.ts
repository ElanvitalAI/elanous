import { gitAt } from '../git-fs/smart-run.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPipelineCheckPolicy } from '../kit/pipeline-check/index.js';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { submit, type DeskStore, type Job, type JobKinds } from '../kit/gate-desk/index.js';
import { offloadOutPaths } from '../kit/gate-desk/live.js';
import { writeMainRun } from '../kit/requirement-judge/main-run-record.js';
import { readJUnit } from '../self-dev/shard-aggregate.js';
import { withOpsValues } from '../kit/ops-values/reader.js';
import { FAULT_CELL, SENSITIVE_TOPIC_RE, closeGoneFaults, defaultReadPr, recordedTest, type CloseGoneFaultsOptions, type TestReading } from './fault-gone.js';
import { evidencePrRefs } from './green-triage.js';
import { failures, reopenStillRed } from '../kit/failure-inbox/index.js';
import { ledgerReadState, readLedger } from '../kit/fleet-conductor/graph-nodes.js';
import { cellBusyWhy, claimsFromHistory, loadCellBusyPolicy } from '../kit/cell-busy/index.js';
import { activeLease, cellWriterLeasePath, fileLeaseStore } from '../nexus/cell-writer-lease.js';
import { readHostLedgerStrict } from '../nexus/host-registry/store.js';
import { listChecklist, writeCellAnswers, type CellAnswer } from './checklist.js';
import { noteTestsGone } from './tests-lost.js';

const by = 'gone-faults';
const mark = '[fault-gone-reading] ';
export interface GonePolicy { filesPerRound: number; retryHours: number; runsPerDay: number; writeSeconds: number }
/** The file as shipped, with the values the operating ledger holds for it now (files a round, runs a day). */
export function loadGonePolicy(path: string, stateRoot?: string): GonePolicy {
  const y = withOpsValues('gone-faults.yaml', parse(readFileSync(path, 'utf8')), { stateRoot }) as { files_per_round?: unknown; retry_hours?: unknown; runs_per_day?: unknown; write_seconds?: unknown };
  if (!Number.isInteger(y.files_per_round) || Number(y.files_per_round) < 1 || typeof y.retry_hours !== 'number' || !Number.isFinite(y.retry_hours) || y.retry_hours <= 0 || !Number.isInteger(y.runs_per_day) || Number(y.runs_per_day) < 1
    || !Number.isInteger(y.write_seconds) || Number(y.write_seconds) < 1) throw new Error('Invalid gone-faults policy');
  return { filesPerRound: Number(y.files_per_round), retryHours: y.retry_hours, runsPerDay: Number(y.runs_per_day), writeSeconds: Number(y.write_seconds) };
}
const identity = (version: string, file: string) => createHash('sha256').update(JSON.stringify([version, file])).digest('hex');
const pending = (j: Job) => j.status === 'queued' || j.status === 'running';

/** A-RECORDED-TEST-IS-FOUND-BY-ITS-TITLE: the test of a run that a record means, undefined when no test fits, «unclear» when several do. A record says the describe
 *  names outer first or leaves some out; the report has them inner first. On 12-31 that alone kept 46 cells open whose test passed on two servers: «the test is not in its file».
 *  The full name comes first, then all names in any order, then the names that are there: one single test of the file has to fit. Another describe name never fits. */
export function testOfRecord<T extends { readonly file: string; readonly name: string }>(found: readonly T[], record: string): T | 'unclear' | undefined {
  const exact = found.filter(c => `${c.file} > ${c.name}` === record); if (exact.length) return exact.length === 1 ? exact[0] : 'unclear';
  const parts = (name: string): string[] => name.split(' > ').map(x => x.trim());
  const [file, ...rest] = record.split(' > '), want = parts(rest.join(' > ')), key = (x: readonly string[]): string => JSON.stringify([...x].sort());
  const here = found.filter(c => c.file === file), whole = here.filter(c => key(parts(c.name)) === key(want));
  const fit = whole.length ? whole : here.filter(c => { const has = parts(c.name); return want.includes(has.at(-1)!) && want.every(x => has.includes(x)); });
  // The reader calls a repeat of one title «… #2»: the record cannot say which of them it means.
  return fit.length > 1 || fit.length === 1 && here.some(c => c.name === `${fit[0]!.name} #2`) ? 'unclear' : fit[0];
}

/** 45 records of 12-31 name no test: a module or the program failed between the tests. They are measured by the file itself: it ran, ended well and no test of it failed. */
const NO_TEST = / > unhandled error between tests\b/u;

/** Translate a complete one-file JUnit receipt. An unreadable, partial or infra result is never a pass. */
export function deskReading(job: Job, stateRoot: string, tests: readonly string[]): TestReading | null {
  if (!job.host || job.status !== 'done' || job.result?.rc === null || job.result?.rc === undefined || !job.params.file || !job.params.snapshot) return null;
  // A partial receipt must not be mistaken for a completed test, even if it contains a testcase failure.
  if (job.cancellation || job.result.stoppedWhy || job.result.solverOutcome === 'not-measured' || job.result.rc >= 128 || /\b(time[ -]?out|timed out|killed|interrupt(?:ed|ion))\b/iu.test(job.result.why ?? '')) return null;
  try {
    const xml = readFileSync(offloadOutPaths(stateRoot, job.key).stdout, 'utf8');
    const found = readJUnit(xml, [job.params.file]);
    if (!found) return null;
    const cases: Record<string, 'pass' | 'fail' | 'skip' | 'unclear' | null> = {};
    const failureLines: Record<string, string> = {}, matchedTests: Record<string, string> = {};
    for (const test of tests) {
      if (NO_TEST.test(test)) { cases[test] = job.result.rc === 0 && found.some(c => !c.skipped) && !found.some(c => c.failure) ? 'pass' : 'fail'; continue; }
      const one = testOfRecord(found, test);
      cases[test] = one === 'unclear' ? one : one ? (one.skipped ? 'skip' : one.failure ? (/\b(time[ -]?out|timed out)\b/iu.test(one.failure) ? 'unclear' : 'fail') : 'pass') : null;
      if (one && one !== 'unclear') {
        matchedTests[test] = `${one.file} > ${one.name}`;
        if (one.failure && !one.skipped && cases[test] === 'fail') failureLines[test] = one.failure.trim().split(/\r?\n/u)[0]!.trim();
      }
    }
    // A failed process with no failed testcase, or a successful process claiming failures,
    // is not a completed consistent receipt.
    if ((job.result.rc !== 0 && !found.some(c => c.failure)) || (job.result.rc === 0 && found.some(c => c.failure))) return null;
    return { file: job.params.file, main: job.params.snapshot, host: job.host, cases, failureLines, matchedTests };
  } catch { return null; }
}

/** One test file with the runner and the 60 seconds a test of the main sweep, which recorded these tests as red, and with the web app's packages.
 *  With `bun test` alone 23 tests of two files read red on 12-29 only because of bun's 5 seconds or a missing package.
 *  The path stands in the command itself: a runner that gets no path runs every test there is. */
export function goneTestCommand(file: string): string[] {
  if (!/^[\w@][\w@./-]*\.test\.tsx?$/u.test(file) || file.includes('..')) throw new Error(`not one test file: ${file}`);
  return ['sh', '-c', '(cd apps/pwa && bun install --frozen-lockfile) >&2 || exit 75; f=$(mktemp); trap "rm -f \\"$f\\"" EXIT; '
    + `bun run scripts/test-deterministic.ts --timeout=60000 --reporter=junit --reporter-outfile="$f" ${file} >&2; rc=$?; test -f "$f" && cat "$f"; exit "$rc"`];
}

export interface DeskRoundInput { version: string; repo: string; main: string; now: Date; policy: GonePolicy; stateRoot: string; store: DeskStore; kinds: JobKinds;
  /** How a pull request ended; `gh` when absent. */ readPr?: CloseGoneFaultsOptions['readPr']; /** Its title and text; `gh` when absent. */ prText?: CloseGoneFaultsOptions['prText']; /** Milliseconds, for the time of the visit; the machine's when absent. */ clock?: () => number }
/** What one round did. `waiting` = cells of a red test that are still open after it · `runsToday` = test runs asked for in the last 24 hours. */
export interface GoneRound { readonly waiting: number; readonly submitted: number; readonly completed: number; readonly runsToday: number; readonly why?: string;
  /** Cells ended because their test is on main no more, and how many of those tests went without a word. */ readonly testsGone?: number; readonly testsLost?: number;
  /** Files with both runs back whose cells wait for the next visit. */ readonly left?: number;
  /** Cells of recorded type errors: ended, and still open by reason. */ readonly types?: { readonly completed: number; readonly open: Readonly<Record<string, number>> };
  /** Cells made for the scene of another cell: ended with it, and still open by reason. */ readonly targets?: { readonly completed: number; readonly open: Readonly<Record<string, number>> } }
/** One nonblocking desk pass. Jobs and checklist evidence are the only state.
 *  It does not look at the landings: until 12-29 it asked nothing while a landing check stood in the queue, one always did, and 1,739 cells were
 *  never read. The desk itself puts `offload-run` behind the landing checks and gives it only free room (job-kinds.yaml). */
export function tickGoneDesk(p: DeskRoundInput): GoneRound {
  if (!/^[0-9a-f]{40}$/u.test(p.main)) throw new Error('Invalid main commit');
  const now = p.now.getTime();
  if (p.store.unreadJobs?.()) return { waiting: 0, submitted: 0, completed: 0, runsToday: 0, why: 'the jobs of the desk cannot be read' };
  const allJobs = p.store.list().filter(j => j.by === by && j.kind === 'offload-run');
  const rows = listChecklist(p.version).items.flatMap(cell => {
    const test = FAULT_CELL.test(cell.id) && cell.status === 'yellow' ? recordedTest(cell) : null;
    if (!test) return [];
    const line = (cell.evidence ?? '').split('\n').filter(l => l.startsWith(mark)).at(-1);
    const time = line ? Date.parse(line.slice(mark.length).split(' · ')[0]!) : NaN;
    return [{ cell, test, file: test.split(' > ')[0]!, at: Number.isFinite(time) ? time : 0 }];
  });
  const due = rows.filter(r => !r.at || now - r.at >= p.policy.retryHours * 3_600_000), clock = p.clock ?? (() => performance.now());
  const files = [...new Set([...due]
    .sort((a, b) => a.at - b.at || a.cell.id.localeCompare(b.cell.id)).map(r => r.file))].slice(0, p.policy.filesPerRound);
  const git = gitAt(p.repo), read: { group: typeof due; first?: Job; second?: Job; readings: TestReading[] }[] = [];
  let submitted = 0, completed = 0, left = 0, runsToday = allJobs.filter(j => now - Date.parse(j.submittedAt) < 86_400_000).length;
  for (const file of files) {
    try {
    // Only the cells without an answer: a visit that was cut short had made the pair of runs too old for the cells it did not reach.
    const group = due.filter(r => r.file === file);
    // A file that main has no more cannot run anywhere: git is the reading (12-31: 28 cells said «a test reading could not be read» every day).
    if (git(['cat-file', '-e', `${p.main}^{commit}`]).status === 0 && !git(['ls-tree', '--name-only', p.main, '--', file]).stdout.trim()) {
      read.push({ group, readings: [{ file, main: p.main, host: 'git', cases: Object.fromEntries(group.map(r => [r.test, null])) }] }); continue;
    }
    const id = identity(p.version, file);
    // A pair remains pinned to its original main even when origin/main advances.
    const jobs = allJobs.filter(j => j.params.gone_id === id && Date.parse(j.submittedAt) > Math.max(...group.map(r => r.at)))
      .sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));
    // Do not fall back to an older first run while a newer round has only its second receipt.
    const newestRound = jobs[0]?.params.gone_round;
    const first = newestRound ? jobs.find(j => j.params.gone_server === '0' && j.params.gone_round === newestRound) : undefined;
    const second = first && jobs.find(j => j.params.gone_server === '1' && j.params.gone_round === first.params.gone_round);
    const submitJob = (server: number, commit: string, round: string, avoid?: string) => {
      if (runsToday >= p.policy.runsPerDay || p.store.unreadJobs?.()) return;
      // JUnit from the remote machine, made only with software of the measured main.
      const cmd = goneTestCommand(file);
      const params: Record<string, string> = { repo: p.repo, snapshot: commit, cmd: JSON.stringify(cmd), cwd: '.', exclude_hq: '1', nonce: `${round}-${server}`, file, gone_id: id, gone_server: String(server), gone_round: round, ...(avoid ? { avoid_hosts: avoid } : {}) };
      const result = submit(p.store, p.kinds, { kind: 'offload-run', by, params }, now);
      if (!result.reused) { submitted++; runsToday++; }
    };
    if (!first) { if (!jobs.length) submitJob(0, p.main, `${now}-${id.slice(0, 12)}`); else read.push({ group, readings: [] }); continue; }
    if (pending(first)) continue;
    if (!first.host) {
      // Terminal infra failure: record a reason instead of creating a job every tick.
    } else if (!second) { submitJob(1, first.params.snapshot!, first.params.gone_round!, first.host); continue; }
    else if (pending(second)) continue;
    const readings = [first, second].filter((j): j is Job => !!j).map(j => deskReading(j, p.stateRoot, group.map(r => r.test))).filter((r): r is TestReading => !!r);
    read.push({ group, first, ...(second ? { second } : {}), readings });
    } catch { /* An unreadable desk job or cell cannot stop other files. */ }
  }
  // One write for the answers of all files of this visit: each write reads and stores the whole board.
  // A write that does not come through is the last one of the visit: these cells get no line, so the next visit reads the same two runs again.
  // The time counts from the first write, so that a visit with slow reading still writes once.
  let began: number | undefined;
  const hasTime = () => { const at = clock(); return at - (began ??= at) < p.policy.writeSeconds * 1000; }; // not-policy: unit conversion
  let answers: ReturnType<typeof closeGoneFaults>;
  try { answers = closeGoneFaults(p.version, read.flatMap(r => r.readings), { repo: p.repo, now: () => p.now, dryRun: false, repairOf: () => undefined, hasTime, ...(p.readPr ? { readPr: p.readPr } : {}), ...(p.prText ? { prText: p.prText } : {}) }); }
  catch (error) {
    console.error('gone-faults: the answers of this visit are not written', error);
    answers = read.flatMap(r => r.group.map(row => ({ cell: row.cell.id, closed: false, why: 'the board could not be read', unwritten: true as const })));
  }
  // Only the newest complete pair can bring back the original repair. Failure of a different
  // test, an interrupted run, or a snapshot predating the landing is not a recurrence.
  const redNotes = new Map<string, string>(), redRetry = new Set<string>();
  let inbox: ReturnType<typeof failures> = [];
  let goals: ReturnType<typeof readLedger>['goals'] = {}, factsReadable = false;
  try {
    inbox = failures(p.stateRoot);
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', p.stateRoot);
    if (ledgerReadState({ dir }) === 'ok') { goals = readLedger({ dir }).goals; factsReadable = true; }
  } catch { /* unread inbox or ledger: no reopening */ }
  for (const { group, first, second, readings } of read) for (const row of group) {
    try {
      const sensitive = SENSITIVE_TOPIC_RE.exec([row.cell.title, row.cell.body, row.cell.doneCriterion, row.cell.evidence].join('\n'));
      if (sensitive) { redNotes.set(row.cell.id, `a person reads it (${sensitive[1]})`); continue; }
      if (!first || !second || readings.length !== 2 || first.key === second.key) continue;
      const [a, b] = readings as [TestReading, TestReading];
      if (!a.host || !b.host || a.main !== b.main || a.cases[row.test] !== 'fail' || b.cases[row.test] !== 'fail') continue;
      const aliases = new Map<string, string>();
      for (const [key, host] of Object.entries(readHostLedgerStrict(join(p.stateRoot, 'nexus', 'host-registry.json'))?.hosts ?? {})) {
        for (const name of [key, host.host, ...(host.aliases ?? [])]) aliases.set(name.trim().toLowerCase(), host.host.trim().toLowerCase());
      }
      const machine = (host: string) => aliases.get(host.trim().toLowerCase()) ?? host.trim().toLowerCase();
      if (!machine(a.host) || !machine(b.host) || machine(a.host) === machine(b.host)) continue;
      if (!a.matchedTests?.[row.test] || a.matchedTests[row.test] !== b.matchedTests?.[row.test]) continue;
      if (!factsReadable) { redNotes.set(row.cell.id, 'the failure inbox or fleet ledger could not be read'); redRetry.add(row.cell.id); continue; }
      const line = a.failureLines?.[row.test];
      if (!line || /\b(time[ -]?out|timed out|timeout|test timed out)\b/iu.test([line, b.failureLines?.[row.test]].join(' '))) continue;
      const guardedFailure = SENSITIVE_TOPIC_RE.exec([line, b.failureLines?.[row.test]].join(' '));
      if (guardedFailure) { redNotes.set(row.cell.id, `a person reads it (${guardedFailure[1]})`); continue; }
      if (!b.failureLines?.[row.test] || !/^[0-9a-f]{40}$/u.test(a.main) || git(['merge-base', '--is-ancestor', a.main, 'refs/remotes/origin/main']).status !== 0) continue;
      // The board may have changed since its snapshot was read; never hand an old observation to a new cell state.
      const board = listChecklist(p.version), current = board.items.find(c => c.id === row.cell.id);
      if (!current || current.status !== row.cell.status || current.title !== row.cell.title || current.body !== row.cell.body || current.evidence !== row.cell.evidence || current.doneCriterion !== row.cell.doneCriterion) continue;
      const busy = cellBusyWhy({ ...current, version: p.version }, { nowMs: now, claims: claimsFromHistory(board.history) }, loadCellBusyPolicy());
      const lease = activeLease(fileLeaseStore(cellWriterLeasePath(p.stateRoot)).readStrict!(), p.version, current.id, now);
      if (busy || lease) { redNotes.set(row.cell.id, busy ?? `leased by ${lease!.seat}`); continue; }
      const matches = inbox.filter(r => (r.goalId ?? r.cell ?? r.structCell ?? `FU-MAIN-${r.id}`) === row.cell.id);
      if (matches.length !== 1) continue;
      const record = matches[0]!;
      // An explicit repair link is stronger than incidental PRs mentioned in board evidence.
      // Several earlier repairs are normal; take the newest linked landing on this snapshot.
      const goalPr = goals[row.cell.id]?.pr;
      const refs = [...new Set([...(goalPr ? [goalPr] : []), ...[...(record.repairPrs ?? [])].reverse(), ...evidencePrRefs(row.cell.evidence ?? '').reverse()])];
      const readPr = p.readPr ?? defaultReadPr(p.repo);
      let repair: { pr: number; commit: string } | undefined;
      for (const pr of refs) {
        const info = readPr(pr);
        if (!info || !info.state) { redNotes.set(row.cell.id, `#${pr} could not be read`); redRetry.add(row.cell.id); break; }
        const state = info.state.toUpperCase();
        if (state === 'OPEN') { redNotes.set(row.cell.id, `#${pr} is still open`); break; }
        if (state === 'CLOSED') continue;
        if (state !== 'MERGED') { redNotes.set(row.cell.id, `#${pr} has unreadable state`); redRetry.add(row.cell.id); break; }
        if (!info.mergeCommit || !/^[0-9a-f]{40}$/u.test(info.mergeCommit) || !info.files) { redNotes.set(row.cell.id, `#${pr} landing or files could not be read`); redRetry.add(row.cell.id); break; }
        const guarded = SENSITIVE_TOPIC_RE.exec(info.files.join('\n'));
        if (guarded) { redNotes.set(row.cell.id, `a person reads it (${guarded[1]})`); break; }
        if (git(['merge-base', '--is-ancestor', info.mergeCommit, a.main]).status !== 0) { redNotes.set(row.cell.id, `main predates repair #${pr}`); break; }
        repair = { pr, commit: info.mergeCommit }; break;
      }
      if (!repair) continue;
      const { pr, commit } = repair;
      const reading = `${first.key}:${second.key}`;
      const outcome = reopenStillRed(p.stateRoot, row.cell.id, { reading, at: p.now.toISOString(), test: row.test, main: a.main, hosts: [a.host, b.host], line, pr, commit }, p.now);
      if (outcome === 'busy') { redNotes.set(row.cell.id, 'the fleet ledger is busy; read again'); redRetry.add(row.cell.id); }
      else if (outcome === 'reopened') redNotes.set(row.cell.id, `repair #${pr} landed at ${commit} but ${row.test} still failed on ${a.host} and ${b.host} at ${a.main}: ${line}`);
    } catch { redNotes.set(row.cell.id, 'the post-landing red could not be checked'); redRetry.add(row.cell.id); }
  }
  const open: CellAnswer[] = [], unwritten = new Set([...answers.filter(a => a.unwritten).map(a => a.cell), ...redRetry]);
  for (const { group, first, second } of read) for (const row of group) {
    const answer = answers.find(a => a.cell === row.cell.id);
    if (answer?.closed) { completed++; continue; }
    if (answer?.passed && first && second) try {
      writeMainRun(p.stateRoot, { v: 1, kind: 'main-run', cell: row.cell.id, test: answer.passed.test, main: answer.passed.main, landings: answer.passed.landings,
        runs: [first, second].map(j => ({ host: j.host!, command: j.params.cmd!, rc: j.result!.rc!, endedAt: j.endedAt! })), at: p.now.toISOString() });
    } catch { /* no record: the judge reads the scene as before */ }
    if (!answer?.unwritten && !redRetry.has(row.cell.id)) open.push({ item: row.cell, evidence: [row.cell.evidence, `${mark}${p.now.toISOString()} · ${redNotes.get(row.cell.id) ?? answer?.why ?? 'A test reading could not be read'}`].filter(Boolean).join('\n') });
  }
  if (unwritten.size) for (const { item } of open) unwritten.add(item.id);
  else {
    const refused = writeCellAnswers(p.version, open, by, false, hasTime);
    for (const [id, no] of refused) if (no.unwritten) unwritten.add(id);
    if (refused.size) console.error('gone-faults: not written, read again next time', [...refused].slice(0, 5));
  }
  const gone = answers.flatMap(a => a.closed && a.gone ? [{ cell: a.cell, ...a.gone }] : []);
  noteTestsGone(p.stateRoot, gone, p.now);
  left += read.filter(r => r.group.some(row => unwritten.has(row.cell.id))).length;
  return { waiting: rows.length - completed, submitted, completed, runsToday, ...(gone.length ? { testsGone: gone.length, testsLost: gone.filter(g => g.lost).length } : {}), ...(left ? { left } : {}), ...(runsToday >= p.policy.runsPerDay ? { why: `the ${p.policy.runsPerDay} runs of a day are used` } : {}) };
}
