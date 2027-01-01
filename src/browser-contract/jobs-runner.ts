import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BROWSER_JOBS, type BrowserJob, type JobEvidence, type JobId } from './jobs.js';

export type JobBody = 'elanous' | 'aside';
export interface JobRow {
  runId: string;
  job: JobId;
  body: JobBody;
  status: 'done' | 'not done' | 'not measured';
  timeMs: number;
  steps: number;
  asks: number;
  reason: string;
  at: string;
}

/** A box must belong only to this run. Closing it must stop any outstanding work. */
export interface JobBox {
  perform(job: BrowserJob, signal: AbortSignal, count: { step(): void; ask(): void }): Promise<void>;
  evidence(job: BrowserJob, signal: AbortSignal): Promise<JobEvidence>;
  close(): Promise<void>;
}
export interface JobBodyAdapter {
  /** Why no measurement can be made, when known without opening a box. */
  unavailableReason?: string;
  /** An unavailable body must return null, without touching a person's browser. */
  createBox(runId: string): Promise<JobBox | null>;
  /** End run-scoped resources such as a fixture server after all rows are written. */
  close?(): Promise<void>;
}

const bodyUnavailableCodes = new Set(['desktop-not-running', 'desktop-ambiguous', 'desktop-instance-not-found', 'no-body', 'no-bridge', 'bridge-unavailable', 'missing-feature', 'command-not-found', 'limit', 'box-limit']);
const isBodyUnavailable = (code: string | undefined): boolean => {
  if (!code) return false;
  const leaf = code.split(':').at(-1);
  return bodyUnavailableCodes.has(leaf ?? code) || code.startsWith('desktop-');
};

/** Run a suite sequentially. A new box is required for each job so a timed-out job cannot affect the next. */
export async function runBrowserJobs(options: {
  body: JobBody; adapter: JobBodyAdapter; job?: JobId; limitMs: number;
  /** Separate, finite budget for cleanup so an unresponsive body cannot stall the suite. */
  cleanupLimitMs?: number;
}): Promise<JobRow[]> {
  if (!Number.isFinite(options.limitMs) || options.limitMs <= 0) throw new Error('Job limit must be positive.');
  const cleanupLimit = options.cleanupLimitMs ?? options.limitMs;
  if (!Number.isFinite(cleanupLimit) || cleanupLimit <= 0) throw new Error('Cleanup limit must be positive.');
  const jobs = options.job ? BROWSER_JOBS.filter(j => j.id === options.job) : BROWSER_JOBS;
  if (!jobs.length) throw new Error('Unknown browser job.');
  const runId = randomUUID();
  const rows: JobRow[] = [];
  let currentAbort: AbortController | undefined;
  let interrupt: ((error: Error) => void) | undefined;
  let interrupted = false;
  const onInterrupt = () => { interrupted = true; currentAbort?.abort(); interrupt?.(new Error('interrupted')); };
  process.once('SIGINT', onInterrupt);
  try { for (const job of jobs) {
    if (interrupted) break;
    const start = Date.now();
    const row: JobRow = { runId, job: job.id, body: options.body, status: 'not done', timeMs: 0, steps: 0, asks: 0, reason: '', at: new Date(start).toISOString() };
    let box: JobBox | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    currentAbort = abort;
    const stopped = new Promise<never>((_, reject) => { interrupt = reject; });
    try {
      // Creation is included in the limit. If it completes after the limit or after Ctrl+C, dispose of the late box.
      const creation = options.adapter.createBox(`${runId}-${job.id}`).then(async created => {
        if (abort.signal.aborted && created) { await created.close(); return null; }
        return created;
      });
      // Bound creation and execution so a stalled body cannot block subsequent jobs.
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => {
        abort.abort(); reject(new Error('time limit exceeded'));
      }, options.limitMs); });
      box = await Promise.race([creation, timeout, stopped]);
      if (!box) { row.status = 'not measured'; row.reason = options.adapter.unavailableReason ?? 'body unavailable'; }
      else {
        const active = box;
        const result = (async () => {
          await active.perform(job, abort.signal, { step: () => { if (!abort.signal.aborted) row.steps++; }, ask: () => { if (!abort.signal.aborted) row.asks++; } });
          return active.evidence(job, abort.signal);
        })();
        const evidence = await Promise.race([result, timeout, stopped]);
        if (job.check(evidence)) { row.status = 'done'; row.reason = 'result verified'; }
        else row.reason = 'result not verified';
      }
    } catch (error) {
      const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code : undefined;
      row.reason = error instanceof Error && error.message === 'time limit exceeded' ? error.message
        : code === 'question-unanswered' ? 'question unanswered'
          : code === 'question-denied' ? 'question denied'
          : code === 'question-timeout' ? 'question timed out'
            : code === 'interrupted' || (error instanceof Error && error.message === 'interrupted') ? 'interrupted'
            : code?.startsWith('step-timeout:') ? code.replace('step-timeout:', 'step timed out (') + ')' : code ? `browser step refused (${code})` : 'execution error';
      if (code && !['question-unanswered', 'question-denied', 'question-timeout', 'interrupted', 'aborted'].includes(code)) {
        row.status = isBodyUnavailable(code) ? 'not measured' : 'not done';
      }
    } finally {
      if (timer) clearTimeout(timer);
      abort.abort();
      currentAbort = undefined;
      interrupt = undefined;
      if (box) {
        let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([box.close(), new Promise<never>((_, reject) => {
            // Bound cleanup separately so a stuck close cannot stall the suite.
            cleanupTimer = setTimeout(() => reject(new Error('cleanup time limit exceeded')), cleanupLimit);
          })]);
        } catch {
          row.status = 'not done';
          row.reason = row.reason ? `${row.reason}; box cleanup failed or timed out` : 'box cleanup failed or timed out';
        } finally { if (cleanupTimer) clearTimeout(cleanupTimer); }
      }
      row.timeMs = Date.now() - start;
    }
    rows.push(row);
  } } finally {
    process.removeListener('SIGINT', onInterrupt);
    try { await options.adapter.close?.(); }
    catch {
      const row = rows.at(-1);
      if (row) {
        row.status = 'not done';
        row.reason = row.reason ? `${row.reason}; run cleanup failed` : 'run cleanup failed';
      }
    }
  }
  return rows;
}

/** One immutable file per invocation avoids lost updates between concurrent writers. */
export async function saveBrowserJobRows(dir: string, rows: readonly JobRow[]): Promise<void> {
  if (!rows.length) return;
  await mkdir(dir, { recursive: true });
  const name = randomUUID();
  const tmp = join(dir, `.${name}.tmp`);
  await writeFile(tmp, JSON.stringify(rows), { flag: 'wx', mode: 0o600 });
  await rename(tmp, join(dir, `${name}.json`));
}

export async function loadBrowserJobRows(dir: string): Promise<JobRow[]> {
  let names: string[];
  try { names = await readdir(dir); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const rows: JobRow[] = [];
  for (const name of names.filter(n => n.endsWith('.json')).sort()) {
    const data: unknown = JSON.parse(await readFile(join(dir, name), 'utf8'));
    if (!Array.isArray(data)) throw new Error(`Invalid benchmark results: ${name}`);
    rows.push(...data as JobRow[]);
  }
  return rows;
}

export function formatBrowserJobTable(rows: readonly JobRow[]): string {
  const cell = (job: JobId, body: JobBody) => {
    const row = rows.filter(r => r.job === job && r.body === body)
      .sort((a, b) => b.at.localeCompare(a.at) || b.runId.localeCompare(a.runId))[0];
    if (!row) return 'not measured';
    if (row.status === 'not measured') return row.reason ? `not measured; ${row.reason}` : 'not measured';
    return `${row.status}; ${row.timeMs}ms; ${row.steps} steps; ${row.asks} asks; ${row.reason}`;
  };
  return ['Job | Elanous | Aside', '--- | --- | ---', ...BROWSER_JOBS.map(j => `${j.id} | ${cell(j.id, 'elanous')} | ${cell(j.id, 'aside')}`)].join('\n');
}
