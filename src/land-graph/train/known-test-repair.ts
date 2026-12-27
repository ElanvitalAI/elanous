import { repairKey } from './repair-pr.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { liveTrainRepo } from '../../kit/host-paths/live.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { liveMergedPrs, readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { closeFailure, failures, submitFailure } from '../../kit/failure-inbox/index.js';
import { inbox, type TestReport } from './known-tests.js';
import { ratchetIncident } from './main-red-state.js';

interface Row {
  testId: string;
  firstSeen: string;
  reporter: string;
  owner: 'RECOVERY';
  goalId: string;
  dispatched?: string;
  pr?: number;
  closed?: string;
}

/** The test file is the durable subject of a failure record. A missing file cannot be run green;
 * close it only when the removal commit is an ancestor of the measured main and both trees lack it.
 * A Git rename is not a removal: move the record to its new file and keep it open. */
function testSubjectChange(testId: string, git: GitRun): { removed: string } | { renamedTo: string } | undefined {
  const file = /^(\S+\.test\.[cm]?[jt]sx?) > /.exec(testId)?.[1];
  if (!file) return undefined;
  const onMain = git(['ls-tree', '-r', '--name-only', 'origin/main', '--', file]);
  if (onMain.status !== 0 || onMain.stdout.trim()) return undefined;
  const removed = git(['log', 'origin/main', '--diff-filter=D', '--format=%H', '--', file]);
  if (removed.status !== 0) return undefined;
  for (const commit of removed.stdout.split(/\s+/u).filter(Boolean)) {
    if (git(['merge-base', '--is-ancestor', commit, 'origin/main']).status !== 0) continue;
    const change = git(['diff-tree', '--no-commit-id', '--name-status', '-r', '-M', commit + '^', commit]);
    if (change.status !== 0) return undefined;
    const rename = change.stdout.split(/\r?\n/u).map(line => line.split('\t')).find(parts => parts[0]?.startsWith('R') && parts[1] === file && /\.test\.[cm]?[jt]sx?$/.test(parts[2] ?? ''));
    if (rename) return { renamedTo: rename[2]! + testId.slice(file.length) };
    const atRemoval = git(['ls-tree', '-r', '--name-only', commit, '--', file]);
    if (atRemoval.status === 0 && !atRemoval.stdout.trim()) return { removed: commit };
  }
  return undefined;
}

let liveSubjectCache: { repo: string; mainSha: string; entries: Map<string, { removed: string } | { renamedTo: string } | undefined> } | null = null;

function subjectFor(testId: string, git: GitRun | undefined): { removed: string } | { renamedTo: string } | undefined {
  if (git) return testSubjectChange(testId, git);
  const repo = liveTrainRepo();
  const liveGit = gitAt(repo);
  const head = liveGit(['rev-parse', '--verify', '-q', 'origin/main^{commit}']);
  const mainSha = head.status === 0 ? head.stdout.trim() : '';
  if (!mainSha) return undefined;
  if (!liveSubjectCache || liveSubjectCache.repo !== repo || liveSubjectCache.mainSha !== mainSha) {
    liveSubjectCache = { repo, mainSha, entries: new Map() };
  }
  if (liveSubjectCache.entries.has(testId)) return liveSubjectCache.entries.get(testId);
  const result = testSubjectChange(testId, liveGit);
  // An unknown result can be a transient Git failure; retry it on the next tick.
  if (result) liveSubjectCache.entries.set(testId, result);
  return result;
}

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
    const incident = ratchetIncident(root);
    for (const report of reports) {
      for (const testId of report.tests) {
        const key = repairKey(testId);
        const prior = byTest.get(key);
        if (prior && (!prior.closed || prior.closed >= report.at)) continue;
        // Every check in the same ratchet receipt shares its incident repair.
        const existing = report.incident;
        const hash = createHash('sha256').update(JSON.stringify([testId, report.at])).digest('hex').slice(0, 20).toUpperCase();
        const row: Row = { testId, owner: 'RECOVERY', reporter: report.reporter, firstSeen: report.at,
          goalId: existing ?? 'FU-MAIN-' + hash };
        if (prior) rows[rows.indexOf(prior)] = row; else rows.push(row);
        byTest.set(key, row);
      }
    }
    const save = () => writeJsonAtomic(path, { at: now.toISOString(), rows,
      known_failing_tests_on_main: rows.filter(r => !r.closed).length });
    save(); // persist identity before enqueue. A crash replays the same goal id.
    const open = rows.filter(r => !r.closed), asks: Row[] = [];
    if (open.length) {
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const tickets = new Map(failures(root).map(r => [r.goalId, r]));
      const goals = readLedger({ dir }).goals;
      const merged = liveMergedPrs(root);
      const effectiveGit = git ?? gitAt(liveTrainRepo());
      for (const row of open) {
        const subject = subjectFor(row.testId, git);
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
        if (row.pr && (merged?.has(row.pr) || reports.some(r => r.landed === row.pr))) {
          fixed?.(goal?.repairKey ?? repairKey(row.testId), row.pr);
          if (ticket) await closeFailure(ticket.id, 'PR merged #' + row.pr, root, +now);
          row.closed = now.toISOString();
        } else if (!row.dispatched && !row.pr && !ticket) asks.push(row);
      }
      save();
    }
    for (const file of files) unlinkSync(file);
    // KNOWN-REDS-REACH-A-GOAL: each new goal takes seconds, and on 12-23 a tick with 796 of them ended before it reached the newest one or removed a
    // report. The newest failures go first, only so many a tick, and each is saved: the next tick goes on from there.
    asks.sort((a, b) => b.firstSeen.localeCompare(a.firstSeen));
    for (const row of asks.slice(0, opsNumber('main-red.yaml#known_goals_per_tick', root))) {
      const submitted = await submitFailure(row.testId, { kind: 'test', ref: row.testId,
        goalId: row.goalId, by: row.reporter }, root, +now);
      row.goalId = submitted.goalId ?? row.goalId;
      // a goal that still waits for the conductor is stamped when it is in the ledger (above)
      if (submitted.status !== 'new' && !submitted.queued) row.dispatched = now.toISOString();
      save();
    }
    return rows;
  } finally { release(); }
}
