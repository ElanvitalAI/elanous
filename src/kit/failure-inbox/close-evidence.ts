import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Failure } from './index.js';
import { policiesDir } from '../ops-values/reader.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { readWorldView } from '../../resource-ledger/room-view.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { ledgerReadState, loadFleetConductorPolicy, readLedger } from '../fleet-conductor/graph-nodes.js';
import { coverLine } from './detail.js';
import { plainTest } from './test-name.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import type { TestReading } from '../../release-loop/fault-gone.js';

export const cleanupEvidence = /^(pr-closed|superseded-by|merged-into|subject-gone|test-gone|test-never|test green|obsolete-backfill)(?:\s|$)/i;
/** The test file a test failure names (`file > suite > case`) · null = not a test failure. */
export const failingFile = (row: Pick<Failure, 'kind' | 'ref'>): string | null =>
  ['test', 'main-red'].includes(row.kind) ? /^(\S+\.test\.[cm]?[jt]sx?) > /.exec(plainTest(row.ref ?? ''))?.[1] ?? null : null;
/** What one repair fixes: the failing test file, or for a loop or other failure the message without its numbers and commit ids
 *  (12-22: 22 waiting repairs said «Body hand-tab: stalled», one per tab). Host failures go to HEAL and PR failures belong to their head. */
export const repairScope = (row: Pick<Failure, 'kind' | 'ref' | 'line'>): string | null => {
  const file = failingFile(row);
  if (file) return `file ${file}`;
  if (row.kind !== 'loop' && row.kind !== 'other') return null;
  return `${row.kind} ${row.line.replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, '#').replace(/\d+/g, '#')}`;
};
/** The incident a row was merged into · null = closed another way or open. */
export const mergedInto = (row: Pick<Failure, 'closed' | 'proof'>): string | null =>
  row.closed === undefined ? null : /^merged-into (\S+)$/.exec(row.proof ?? '')?.[1] ?? null;
/** The other cases an incident repairs too: read from the rows merged into it, so one close is one write and a stop in the middle loses none. */
export const coversOf = (rows: readonly Failure[], id: string): Failure[] => rows.filter(r => mergedInto(r) === id);
export const conductorDir = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
export function closePolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'failure-inbox.yaml'), 'utf8')).close;
  const n = (key: string) => { if (!Number.isFinite(p?.[key])) throw Error('Invalid failure close policy'); return Math.floor(Math.max(1, Math.min(Number.MAX_SAFE_INTEGER / 86_400_000, p[key]))); };
  return { ageMs: n('backfill_age_days') * 86_400_000, bulkMax: n('bulk_max') };
}
export type CloseDeps = { pr?: (n: number) => { number: number; state: string; mergedAt: string | null; body: string }; /** Why an unrelated merged PR ended this failure. */ reason?: string; /** Override the conductor repository git runner. */ git?: GitRun };

/** Verify the receipt separately from its relationship to the incident. */
export function verifyMergedPr(n: number, deps: CloseDeps = {}): void {
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('Invalid PR number');
  let p: { number: number; state: string; mergedAt: string | null };
  if (deps.pr) p = deps.pr(n);
  else {
    const r = runGhCliWithResult(['pr', 'view', String(n), '--json', 'number,state,mergedAt,body']);
    if (!r.ok) throw Error('PR evidence unavailable');
    p = JSON.parse(r.stdout.toString('utf8'));
  }
  if (p.number !== n || p.state !== 'MERGED' || !p.mergedAt) throw Error('PR evidence is not merged');
}
export class CloseEvidenceUnknown extends Error {}
const mainGit = () => gitAt(loadFleetConductorPolicy().ship.cwd.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()));
function ancestor(git: GitRun, a: string, b: string): boolean {
  const result = git(['merge-base', '--is-ancestor', a, b]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new CloseEvidenceUnknown(`Cannot verify ${a.slice(0, 12)} on ${b}: git exit ${result.status ?? 'unknown'}${result.stderr ? `: ${result.stderr.trim()}` : ''}`);
}
/** No commit of main ever held this file. A path outside the repository is never on main. A history that is cut short or cannot be read proves nothing. */
export function neverOnMain(git: GitRun, file: string): boolean {
  if (file.startsWith('/')) return true;
  const shallow = git(['rev-parse', '--is-shallow-repository']), history = git(['log', '-1', '--format=%H', 'origin/main', '--', file]);
  if (shallow.status !== 0 || shallow.stdout.trim() !== 'false' || history.status !== 0)
    throw new CloseEvidenceUnknown(`Cannot read the history of main: ${history.stderr.trim() || shallow.stderr.trim() || 'it is cut short'}`);
  return !history.stdout.trim();
}
export function verifyCleanup(row: Failure, proof: string, rows: Failure[], root: string, now: number, deps: CloseDeps = {}): void {
  const deny = () => { throw Error('Unverified closure evidence: ' + proof); };
  const ledger = () => {
    const dir = conductorDir(root);
    if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
    return readLedger({ dir });
  };
  const pr = (n: number) => {
    if (deps.pr) return deps.pr(n);
    if (!Number.isSafeInteger(n) || n <= 0) throw Error('Invalid PR number');
    const r = runGhCliWithResult(['pr', 'view', String(n), '--json', 'number,state,mergedAt,body']);
    if (!r.ok) throw Error('PR evidence unavailable');
    return JSON.parse(r.stdout.toString('utf8')) as ReturnType<NonNullable<CloseDeps['pr']>>;
  };
  const closed = /^pr-closed #([1-9]\d*)$/.exec(proof);
  if (closed) {
    const n = Number(closed[1]), linked = row.kind === 'pr' ? Number(row.ref?.replace('#', '')) : row.goalId && ledger().goals[row.goalId]?.pr;
    const p = pr(n);
    if (n !== linked || p.number !== n || p.state !== 'CLOSED' || p.mergedAt !== null) deny();
    return;
  }
  const superseded = /^superseded-by (\S+)$/.exec(proof);
  if (superseded) {
    const ref = superseded[1]!;
    if (/^#[1-9]\d*$/.test(ref)) {
      if (row.kind === 'pr' && Number(row.ref?.replace('#', '')) === Number(ref.slice(1))) deny();
      const p = pr(Number(ref.slice(1)));
      // The replacement itself must name this incident, not merely exist.
      if (p.number !== Number(ref.slice(1)) || !['OPEN', 'MERGED'].includes(p.state) ||
          !p.body.split(/\s+/).includes('failure:' + row.id)) deny();
    } else {
      const replacement = rows.find(r => r.id === ref);
      const sameBundleKind = row.ref?.startsWith('main-types:') && replacement?.ref?.startsWith('main-types:');
      if (!replacement || replacement.id === row.id || replacement.closed !== undefined || replacement.submitted <= row.submitted ||
          replacement.kind !== row.kind || (!sameBundleKind && replacement.ref !== row.ref) || (row.goalId !== undefined && replacement.goalId === row.goalId) ||
          (!sameBundleKind && (row.signature ? replacement.signature !== row.signature : replacement.line !== row.line))) deny();
    }
    return;
  }
  // Several cases of one test file, or one failure seen in several places, are one repair: the open incident that stays carries the names of the rest.
  const merged = /^merged-into (\S+)$/.exec(proof);
  if (merged) {
    const kept = rows.find(r => r.id === merged[1]);
    const intoMainTypesBundle = row.ref?.startsWith('main-types:') && !row.goalId && kept?.ref?.startsWith('main-types:') && !!kept.goalId;
    if (!kept || kept.id === row.id || kept.closed !== undefined || kept.pendingProof || coversOf(rows, row.id).length ||
        (!intoMainTypesBundle && (!repairScope(row) || repairScope(kept) !== repairScope(row)))) deny();
    // The kept repair must still be able to tell its worker about this case: it was not launched yet, and the list fits its text.
    // A goal read from the board has no goalId on its record, only its name.
    if (readLedger({ dir: conductorDir(root) }).goals[kept!.goalId ?? 'FU-RECOVERY-' + kept!.id]?.status === 'placed') deny();
    if ([...coversOf(rows, kept!.id), row].map(coverLine).join('\n').length > loadFleetConductorPolicy().write.factsMaxChars) deny();
    return;
  }
  // TEST-GONE: a failing test whose file main does not have can never be measured green. The named commit of main and main as it is now must both be without it.
  const gone = /^test-gone ([0-9a-f]{40})$/.exec(proof);
  if (gone) {
    const file = failingFile(row), git = deps.git ?? mainGit();
    if (!file) deny();
    if (!ancestor(git, gone[1]!, 'origin/main')) deny();
    // An arbitrary later commit with the file absent is not the commit that removed it.
    // Detect renames across the whole tree: a rename must not be treated as a deletion.
    const changes = git(['diff-tree', '--root', '--no-commit-id', '--name-status', '-r', '-M', gone[1]!]);
    if (changes.status !== 0 || !changes.stdout.split('\n').includes('D\t' + file)) deny();
    for (const at of [gone[1]!, 'origin/main']) {
      const has = git(['ls-tree', '-r', '--name-only', at, '--', file!]);
      if (has.status !== 0) throw new CloseEvidenceUnknown(`Cannot read ${at}: ${has.stderr.trim() || `git exit ${has.status}`}`);
      if (has.stdout.trim()) deny();
    }
    return;
  }
  // TEST-NEVER: a helper wrote the test on its own branch and reported it red (12-29: 34 waiting main repairs, 28 files). Main never had it, so main cannot be repaired.
  const never = /^test-never ([0-9a-f]{40})$/.exec(proof);
  if (never) {
    const file = failingFile(row), git = deps.git ?? mainGit();
    if (!file || !ancestor(git, never[1]!, 'origin/main')) deny();
    if (!neverOnMain(git, file!)) deny();
    return;
  }
  if (proof === 'subject-gone') {
    if (!['host', 'loop', 'other'].includes(row.kind) || !row.ref) deny();
    const actors = readWorldView(resourceLedgerPath(root), new Date(now)).actors;
    const ref = row.ref!, worker = ref.startsWith('worker:') ? ref.slice(7) : null;
    let host: unknown;
    try { host = JSON.parse(row.evidence ?? '{}').host; } catch { /* no mapping */ }
    const allowed = row.kind === 'host' ? ['host', 'vm'] : ['seat', 'pane', 'run', 'process', 'hand-workspace', 'loop'];
    const matches = actors.filter(a => allowed.includes(a.kind) && (a.id === ref || (row.kind === 'host' && ['host', 'vm'].includes(a.kind) && a.host === ref) ||
      (worker !== null && ((a.id === 'seat:' + worker) || (a.kind === 'pane' && a.purpose === worker && a.host === host)))));
    if (!matches.length || matches.some(a => !a.registered || a.declaredState !== 'off' ||
      (['host', 'vm'].includes(a.kind) && !['retired', 'removed'].includes(String(a.meta.registryState))))) deny();
    return;
  }
  if (proof === 'obsolete-backfill') {
    const batch = row.ref?.startsWith('batch:') ? ledger().batches[row.ref.slice(6)] : undefined;
    const at = batch ? Date.parse(batch.lostAt ?? batch.at) : NaN;
    if (!batch || !['lost', 'refused'].includes(batch.state) || row.kind !== 'loop' ||
        !Number.isFinite(at) || at >= row.submitted || now - at <= closePolicy().ageMs) deny();
    return;
  }
  if (/^test green(?:\s|$)/i.test(proof)) {
    if (row.kind === 'loop') verifyLoopGreen(row, proof, now);
    else verifyTestGreen(row, proof, deps);
    return;
  }
  deny();
}

/** A loop receipt is the graph runner's persisted run state, not a test-file reading. */
function verifyLoopGreen(row: Failure, proof: string, now: number): void {
  const receiptPath = /^test green(?:\s+(.*))?$/is.exec(proof.trim())?.[1]?.trim() ?? '';
  if (!receiptPath) throw Error('Unreadable test receipt: missing receipt path');
  let receipt: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(receiptPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('expected an object');
    receipt = parsed as Record<string, unknown>;
  } catch (error) {
    throw Error(`Unreadable test receipt (${receiptPath}): ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!row.ref || receipt.graphId !== row.ref) throw Error(`Loop receipt does not name failure loop ${row.ref ?? '(missing)'}`);
  if (receipt.status !== 'done' || receipt.dryRun !== false || typeof receipt.runId !== 'string' || !receipt.runId.trim())
    throw Error('Loop receipt is not a completed live run');
  const started = typeof receipt.startedAt === 'string' ? Date.parse(receipt.startedAt) : NaN;
  const finished = typeof receipt.finishedAt === 'string' ? Date.parse(receipt.finishedAt) : NaN;
  if (!Number.isFinite(started) || started <= (row.lastSeen ?? row.submitted)) throw Error('Loop receipt predates the last failure or has no valid start time');
  if (!Number.isFinite(finished) || finished < started || finished > now) throw Error('Loop receipt has an invalid finish time');
}

function parseTestReadings(raw: string, receiptPath: string): TestReading[] {
  const trimmed = raw.trim();
  if (!trimmed) throw Error(`Unreadable test receipt (${receiptPath}): empty receipt`);
  const validate = (item: unknown, index: number): TestReading => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw Error(`Unreadable test receipt (${receiptPath}): entry ${index + 1} is not an object`);
    }
    const r = item as Partial<TestReading>;
    if (typeof r.file !== 'string' || !r.file.trim() ||
        typeof r.host !== 'string' || !r.host.trim() ||
        typeof r.main !== 'string' || !/^[0-9a-f]{40}$/i.test(r.main) ||
        !r.cases || typeof r.cases !== 'object' || Array.isArray(r.cases)) {
      throw Error(`Unreadable test receipt (${receiptPath}): entry ${index + 1} requires file, host, 40-char main commit, and cases`);
    }
    return r as TestReading;
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).filter(l => l.trim());
    return lines.map((line, i) => {
      try {
        return validate(JSON.parse(line), i);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Unreadable test receipt')) throw err;
        throw Error(`Unreadable test receipt (${receiptPath}): invalid JSON at line ${i + 1}`);
      }
    });
  }
  if (Array.isArray(parsed)) {
    if (!parsed.length) throw Error(`Unreadable test receipt (${receiptPath}): empty receipt`);
    return parsed.map((item, i) => validate(item, i));
  }
  return [validate(parsed, 0)];
}

/** Verify a `test green <receipt>` proof against the test reading file, test name, main commit, and server. */
const SERVERS = 2; // not-policy: one server can pass a test that another one fails
function wholeFileGreen(readings: readonly TestReading[]): boolean {
  return new Set(readings.map(r => r.host)).size >= SERVERS && new Set(readings.map(r => r.main)).size === 1 && readings.every(r => {
    const ends = Object.values(r.cases);
    return r.rc === 0 && ends.includes('pass') && ends.every(end => end === 'pass' || end === 'skip' || end === 'todo');
  });
}
export function verifyTestGreen(row: Pick<Failure, 'id' | 'kind' | 'ref' | 'head'>, proof: string, deps: CloseDeps = {}): void {
  const receiptPath = /^test green(?:\s+(.*))?$/is.exec(proof.trim())?.[1]?.trim() ?? '';
  if (!receiptPath) throw Error('Unreadable test receipt: missing receipt path');
  let raw: string;
  try {
    raw = readFileSync(receiptPath, 'utf8');
  } catch (err) {
    throw Error(`Unreadable test receipt (${receiptPath}): ${err instanceof Error ? err.message : String(err)}`);
  }
  const readings = parseTestReadings(raw, receiptPath);
  const file = failingFile(row);
  const test = plainTest(row.ref ?? ''), testName = file ? test.slice(file.length + 3).trim() : '';
  if (!file || !row.ref || !testName) {
    throw Error(`Missing test name on failure ${row.id}`);
  }
  const fileReadings = readings.filter(r => r.file === file);
  if (!fileReadings.length) {
    throw Error(`Receipt has no test reading for file ${file}`);
  }
  const matches = fileReadings.flatMap(r => {
    if (Object.hasOwn(r.cases, test)) return [{ reading: r, status: r.cases[test] }];
    if (Object.hasOwn(r.cases, testName)) return [{ reading: r, status: r.cases[testName] }];
    return [];
  });
  // NAME-IS-GONE (12-29: 107 waiting main repairs named a test that its file no longer has, and the file was green on two servers): the whole file ran
  // green on two servers on one main and none of its cases has that name, so nothing is left to repair.
  if (!matches.length && !wholeFileGreen(fileReadings)) {
    throw Error(`Missing test name in receipt: ${row.ref}`);
  }
  const git = deps.git ?? mainGit();
  const checkedCommits = new Set<string>();
  for (const { reading, status } of matches.length ? matches : fileReadings.map(reading => ({ reading, status: 'pass' as const }))) {
    if (status === 'fail') {
      throw Error(`Test failed on ${reading.host} at ${reading.main.slice(0, 12)}: ${row.ref}`);
    }
    if (status === 'skip') {
      throw Error(`Test skipped on ${reading.host} at ${reading.main.slice(0, 12)}: ${row.ref}`);
    }
    if (status !== 'pass') {
      throw Error(`Test did not pass (${String(status)}) on ${reading.host} at ${reading.main.slice(0, 12)}: ${row.ref}`);
    }
    const commit = reading.main.toLowerCase();
    if (!checkedCommits.has(commit)) {
      if (!ancestor(git, commit, 'origin/main')) {
        throw Error(`Commit ${commit.slice(0, 12)} is not on origin/main`);
      }
      if (row.head && /^[0-9a-f]{40}$/i.test(row.head) &&
          ancestor(git, row.head, 'origin/main') &&
          !ancestor(git, row.head, commit)) {
        throw Error(`Receipt commit ${commit.slice(0, 12)} predates failure ${row.head.slice(0, 12)}`);
      }
      checkedCommits.add(commit);
    }
  }
}

export function verifyHostReady(row: Failure, proof: string, root: string, now: number) {
  // The train's receipt is a measured gate head (RED still proves the host ran the gate).
  if (/^host ready [a-f0-9]{40}$/i.test(proof) && row.by === 'TRAIN-MANAGER' && row.ref === 'fleet-capacity') {
    const { mainRedStatePath } = require('../silence-sources/index.js') as typeof import('../silence-sources/index.js');
    const measurement = JSON.parse(readFileSync(mainRedStatePath(root), 'utf8'));
    if (measurement.head === proof.split(' ').at(-1) && Date.parse(measurement.checkedAt) >= row.submitted && Date.parse(measurement.checkedAt) <= now) return;
  }
  const match = /^host ready ([^\s/]+)(?:\/([^\s/]+) measured (\S+))?$/.exec(proof);
  if (match) {
    const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const { capabilityView, healBundleView } = require('../host-readiness/capability.js') as typeof import('../host-readiness/capability.js');
    const host = resourceFacts({ ledgerPath: resourceLedgerPath(root), now: new Date(now), fresh: true }).hosts.find(h => h.host === match[1]);
    const gap = row.by === 'HEAL' && row.ref === 'fleet-capacity' &&
      row.line === `Capability gap ${match[1]}/${match[2]}: restore granted abilities and remeasure.`;
    const linked = row.ref === match[1] || gap;
    if (host && linked && capabilityView(host, now).capabilities.includes('base') &&
        (!match[2] || ((gap ? healBundleView : capabilityView)(host, now).bundles.includes(match[2]) && Number.isFinite(Date.parse(match[3]!)) && Date.parse(match[3]!) >= row.submitted && Date.parse(match[3]!) <= now))) return;
  }
  throw Error('Host readiness evidence unavailable; use verified cleanup evidence for stale incidents');
}
