import { createHash } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { msgStoreMail } from '../../kit/incident/live.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { landingOwner } from '../../org/land-authority.js';
import { rowLive } from '../../kit/ops-values/index.js';
import { resolveOpsValues } from '../../kit/ops-values/reader.js';
import { withFileLockSync } from '../../storage/file-lock.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** The serve loop calls this at every intake of green PRs; the train ledger alone is some 80 MB, so the question is asked at most this often … */
const LOOK_EVERY_MS = 10 * 60_000; // not-policy: how often the ledgers are read
const RETRY_MS = 60_000; // not-policy: when a message that did not go out is tried again
/** … and only the end of a ledger is read, growing until it holds the whole hour. */
const TAIL_BYTES = 4 * 1024 * 1024; // not-policy: read size
const STATE_FILE = 'land-graph/system-job-zero-success.json';

export type JobMail = (key: string, to: string, body: string, meta: { actionRequired: boolean }) => unknown;

export interface SystemJobSpec {
  readonly name: string;
  readonly owner: string;
  readonly ledger: (stateRoot: string, ledgerFile?: string) => string;
  /** Asked only after an hour without one row, which stays quiet for the other jobs: why this one should have written · null = it was never switched on here. */
  readonly quiet?: (stateRoot: string, now: number) => string | null;
  readonly classify: (row: Record<string, unknown>) => 'success' | { readonly failure: string } | null;
}

/** job → reason → when it was told: two reasons that take turns at the top are each told once a day. */
type Told = Record<string, Record<string, number>>;
interface State { readonly lookedAt: number; readonly told: Told }

export interface SystemJobTell {
  readonly job: string;
  readonly owner: string;
  readonly key: string;
  readonly body: string;
  readonly unread: boolean;
  readonly attempts: number;
  readonly topReason: string;
  readonly topCount: number;
}

const reasonOf = (raw: unknown, fallback: string): string => {
  if (typeof raw === 'string' && raw.trim()) return raw.replace(/\s+/g, ' ').trim().slice(0, 200);
  return fallback.replace(/\s+/g, ' ').trim().slice(0, 200) || 'unknown';
};

const rowAtMs = (at: unknown): number => {
  if (typeof at === 'number' && Number.isFinite(at)) return at;
  if (typeof at === 'string') return Date.parse(at);
  return NaN;
};

const GOAL_RUNS = 'goal-to-main.yaml#runs_at_once';
const reasonSlug = (reason: string): string => createHash('sha256').update(reason).digest('hex').slice(0, 12);

/** GOAL-WALKS-QUIET-TELLS — S: the graph that takes a goal to main starts by itself. C (12-25): the value that lets it start ended at 09:00, the runs went
 *  back to none, and nobody was told for six hours. Q: who says so? A: this look at its rows. A place where a person never set the value is not asked. */
function goalWalksQuiet(stateRoot: string, now: number): string | null {
  const { rows, unreadable } = resolveOpsValues(stateRoot), row = rows.find(r => r.key === GOAL_RUNS);
  if (unreadable) return `${GOAL_RUNS} cannot be read`;
  if (!row) return null;
  if (!rowLive(row, now)) return `${GOAL_RUNS} ended at ${row.until} (it was ${String(row.value)}, set by ${row.by}); no new run starts until it is set again`;
  return Number(row.value) > 0 ? `${GOAL_RUNS} is ${String(row.value)}, so runs should start: look for a refill that stands, runs that end at once (land-graph/goal-runs/*.err), no open pull request to take, or runs that wait`
    : `${GOAL_RUNS} is 0, set by ${row.by}: ${row.why}`;
}

export function systemJobs(owner = landingOwner()): readonly SystemJobSpec[] {
  return [
    {
      name: 'clash-repairs',
      owner,
      ledger: (stateRoot) => join(stateRoot, 'land-graph', 'head-moves.jsonl'),
      classify: (row) => {
        if (row.synthetic === true) return null;
        if (row.cell || row.handoffTries) return null; // the handoff to a repair, written on the row of an end that was counted already
        if (row.event === 'success') return 'success';
        if (row.event === 'retry' || row.event === 'clash' || row.event === 'skip') {
          return { failure: reasonOf(row.why, String(row.event)) };
        }
        return null;
      },
    },
    {
      name: 'goal-repairs',
      owner,
      quiet: goalWalksQuiet,
      ledger: (stateRoot) => join(stateRoot, 'land-graph', 'goal-to-main.jsonl'),
      classify: (row) => {
        if (row.synthetic === true) return null;
        if (row.outcome === 'already') return 'success';
        if ((row.node === 'land' || row.node === 'confirm') && row.outcome === 'ok') return 'success';
        if (row.node === 'repair' && row.outcome === 'ok' && !row.why) return 'success';
        if (row.outcome === 'red' || row.outcome === 'person' || (row.node === 'repair' && typeof row.why === 'string' && row.why.trim().length > 0)) {
          return { failure: reasonOf(row.why, typeof row.code === 'string' && row.code ? row.code : String(row.outcome ?? 'failed')) };
        }
        return null;
      },
    },
    {
      name: 'hand-backs',
      owner,
      ledger: (stateRoot, ledgerFile) => ledgerFile ?? join(stateRoot, 'land-graph', 'train.jsonl'),
      classify: (row) => {
        if (row.synthetic === true) return null;
        if (row.event === 'train.landed' || row.event === 'individual.landed') return 'success';
        if (row.event === 'train.handed-back') {
          return { failure: reasonOf(row.why, 'handed-back') };
        }
        return null;
      },
    },
  ];
}

const rowOf = (line: string): Record<string, unknown> | null => {
  try { const row = JSON.parse(line) as unknown; return row && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : null; } catch { return null; }
};
const atOfLine = (line: string): number => rowAtMs(rowOf(line)?.at);

type ReadOutcome =
  | { readonly kind: 'ok'; readonly successes: number; readonly failures: readonly string[]; /** rows of this hour, also the ones that say neither */ readonly rows: number }
  | { readonly kind: 'unread'; readonly detail: string };

function readJobWindow(path: string, job: SystemJobSpec, now: number): ReadOutcome {
  const since = now - HOUR_MS;
  let lines: string[] = [];
  try {
    const fd = openSync(path, 'r');
    try {
      const size = fstatSync(fd).size;
      for (let bytes = Math.min(size, TAIL_BYTES); ; bytes = Math.min(size, bytes * 4)) {
        const buf = Buffer.alloc(bytes); let got = 0;
        while (got < bytes) { const n = readSync(fd, buf, got, bytes - got, size - bytes + got); if (!n) break; got += n; }
        lines = buf.toString('utf8', 0, got).split('\n');
        if (bytes === size) break;
        lines.shift();                                                  // begins inside a row
        const first = lines.map(atOfLine).find(Number.isFinite);
        if (first !== undefined && first <= since) break;
      }
    } finally { closeSync(fd); }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'ok', successes: 0, failures: [], rows: 0 };
    return { kind: 'unread', detail: e instanceof Error ? e.message : String(e) };
  }
  lines.pop();                                                          // empty, or a row still being written
  let successes = 0, broken = 0, rows = 0;
  const failures: string[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const row = rowOf(line);
    if (!row) { broken++; continue; }
    const at = rowAtMs(row.at);
    if (!Number.isFinite(at) || at <= since || at > now) continue;
    if (row.synthetic !== true) rows++;
    const verdict = job.classify(row);
    if (verdict === 'success') successes++;
    else if (verdict) failures.push(verdict.failure);
  }
  // One spoilt row does not hide the others; a ledger whose rows say nothing about this hour while some cannot be read is unread.
  if (broken && !successes && !failures.length) return { kind: 'unread', detail: `${broken} unparseable ledger lines` };
  return { kind: 'ok', successes, failures, rows };
}

function topFailure(failures: readonly string[]): { reason: string; count: number } {
  const counts = new Map<string, number>();
  for (const f of failures) counts.set(f, (counts.get(f) ?? 0) + 1);
  const [reason, count] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]!;
  return { reason, count };
}

function readState(path: string): State {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<State> | null;
    return { lookedAt: Number(raw?.lookedAt) || 0, told: raw?.told && typeof raw.told === 'object' ? raw.told : {} };
  } catch {
    return { lookedAt: 0, told: {} };
  }
}

/**
 * Check all named system jobs over the last hour; notify each job's owner once per 24h per reason
 * (or immediately on a new reason) when a job has attempts and zero successes, or when its ledger is unread.
 */
export function tellSystemJobZeroSuccess(
  stateRoot: string,
  now = Date.now(),
  opts: { readonly ledgerFile?: string; readonly mail?: JobMail; readonly jobs?: readonly SystemJobSpec[] } = {},
): SystemJobTell[] {
  const statePath = join(stateRoot, STATE_FILE);
  mkdirSync(dirname(statePath), { recursive: true });
  const mail = opts.mail ?? msgStoreMail('LAND-GRAPH');
  const jobs = opts.jobs ?? systemJobs();
  // Read without the lock first: nearly every call ends here.
  if (now - readState(statePath).lookedAt < LOOK_EVERY_MS) return [];
  return withFileLockSync(`${statePath}.lock`, () => {
    const state = readState(statePath);
    if (now - state.lookedAt < LOOK_EVERY_MS) return [];
    const told: Told = {}, sent: SystemJobTell[] = [];
    let unsent = false;
    for (const job of jobs) {
      const outcome = readJobWindow(job.ledger(stateRoot, opts.ledgerFile), job, now);
      const recent = Object.fromEntries(Object.entries(state.told[job.name] ?? {}).filter(([, at]) => now - at < DAY_MS));
      if (outcome.kind === 'ok' && outcome.successes > 0) continue;       // it works again: the next stop is news
      told[job.name] = recent;
      if (outcome.kind === 'ok' && outcome.rows) delete recent.quiet;     // it writes again: the next quiet hour is news
      const quiet = outcome.kind === 'ok' && !outcome.rows ? job.quiet?.(stateRoot, now) ?? null : null;
      if (outcome.kind === 'ok' && !outcome.failures.length && !quiet) continue;    // nothing to do in this hour
      const unread = outcome.kind === 'unread';
      const top = quiet ? { reason: quiet, count: 0 } : unread ? { reason: `unread: ${outcome.detail}`, count: 0 } : topFailure(outcome.failures);
      const attempts = unread ? 0 : outcome.failures.length;
      const slug = quiet ? 'quiet' : unread ? 'unread' : reasonSlug(top.reason);
      if (recent[slug] !== undefined) continue;
      const body = quiet ? `System job ${job.name}: not one row in 1h — ${quiet}` : unread
        ? `System job ${job.name}: ledger unread (${outcome.detail}) — not counted as success`
        : `System job ${job.name}: ${attempts} tries, 0 successes in 1h — top reason: ${top.reason} (${top.count}/${attempts})`;
      const key = `system-job-zero-success:${job.name}:${Math.floor(now / DAY_MS)}:${slug}`;
      try {
        if (mail(key, job.owner, body, { actionRequired: true }) === null) { unsent = true; continue; }
      } catch {
        unsent = true; continue;
      }
      recent[slug] = now;
      sent.push({ job: job.name, owner: job.owner, key, body, unread, attempts, topReason: top.reason, topCount: top.count });
    }
    writeJsonAtomic(statePath, { lookedAt: unsent ? now - LOOK_EVERY_MS + RETRY_MS : now, told } satisfies State);
    return sent;
  }, { breakDeadHolder: true });
}
