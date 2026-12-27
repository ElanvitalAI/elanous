import type { Command } from 'commander';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { parseWorldPolicy } from './policy.js';
import { BROWSER_RUN_COMPLETE, StepLedger, validBrowserActorKey } from './receipts.js';

export interface BrowserCompletionKpi {
  day: string;
  tasks: number;
  completed: number;
  completedWithoutHint: number;
  assisted: number;
  uncorrelatedSteps: number;
  rate: number | null;
}

/** One UTC start-day cohort, derived from the existing receipts (no second ledger).
 * Only explicitly correlated actor runs are tasks. An absent completion stays in the denominator.
 * Later receipts update the original cohort; the last non-hint receipt must be a successful completion.
 * Human hints, handoff/takeover and decision cards conservatively count as assistance.
 */
export function browserCompletionKpi(ledger: StepLedger, day: string): BrowserCompletionKpi {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
    throw new Error('Use a valid UTC day (YYYY-MM-DD).');
  }
  const row: BrowserCompletionKpi = { day, tasks: 0, completed: 0, completedWithoutHint: 0, assisted: 0, uncorrelatedSteps: 0, rate: null };
  const runs = new Map<string, ReturnType<StepLedger['list']>>();
  for (const step of ledger.list().reverse()) {
    if (!validBrowserActorKey(step.actorId) || !validBrowserActorKey(step.run)) {
      if (step.at.slice(0, 10) === day) row.uncorrelatedSteps++;
      continue;
    }
    const key = JSON.stringify([step.actorId, step.run]);
    const steps = runs.get(key) ?? [];
    steps.push(step);
    runs.set(key, steps);
  }
  for (const steps of runs.values()) {
    // A completion or hint alone cannot manufacture an attempted task.
    const first = steps.find(s => s.action !== BROWSER_RUN_COMPLETE && s.action !== 'human-hint');
    if (!first || first.at.slice(0, 10) !== day) continue;
    row.tasks++;
    const assisted = steps.some(s => !!s.card || ['human-hint', 'handoff', 'takeover'].includes(s.action));
    if (assisted) row.assisted++;
    const last = steps.filter(s => s.action !== 'human-hint').at(-1)!;
    const completed = last.action === BROWSER_RUN_COMPLETE && last.status === 'ok' && !last.tool && !last.card && last.resultOnPage !== false;
    if (completed) row.completed++;
    if (completed && !assisted) row.completedWithoutHint++;
  }
  row.rate = row.tasks ? row.completedWithoutHint / row.tasks : null;
  return row;
}

export interface SyntheticBenchmarkTask {
  id: string;
  title: string;
  url: string;
  goal: string;
}

export interface SyntheticBenchmarkRow {
  taskId: string;
  url: string;
  status: 'completed' | 'failed' | 'skipped';
  skipReason: string | null;
  completionRate: number | null;
  ms: number;
  tokens: number;
  model: string | null;
  attempts: number;
}

export interface SyntheticBenchmarkEvent {
  type: 'browser.benchmark.executed';
  at: string;
  day: string;
  shadowMode: false;
  tasks: number;
  completed: number;
  skipped: number;
  failed: number;
  rows: SyntheticBenchmarkRow[];
}

export interface SyntheticBenchmarkPorts {
  tasks?: readonly SyntheticBenchmarkTask[];
  models?: readonly string[];
  now?: () => Date;
  checkSite?: (url: string) => Promise<{ ok: boolean; reason?: string }>;
  runTask?: (task: SyntheticBenchmarkTask, model: string) => Promise<{
    completed: boolean;
    hintUsed?: boolean;
    pageResult?: string | null;
    resultOnPage?: boolean;
    ms: number;
    tokens: number;
  }>;
}

const DEFAULT_BENCHMARK_TASKS: readonly SyntheticBenchmarkTask[] = [
  { id: 'form-submit', title: 'Form submit', url: 'https://bench.local/form', goal: 'Submit the synthetic form without hints.' },
  { id: 'table-filter', title: 'Table filter', url: 'https://bench.local/table', goal: 'Filter the table and read the target row.' },
];

const MODEL_LIMIT_RE = /model[-_ ]?limit|rate[-_ ]?limit|quota|429|token[-_ ]?limit|output limit/i;

function validUtcDay(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
    throw new Error('Use a valid UTC day (YYYY-MM-DD).');
  }
  return day;
}

function readDailyRows(jsonlPath: string): BrowserCompletionKpi[] {
  if (!existsSync(jsonlPath)) return [];
  const raw = readFileSync(jsonlPath, 'utf8');
  return raw.split('\n').filter(s => s.trim()).map(line => JSON.parse(line) as BrowserCompletionKpi);
}

/** Seal exactly one daily KPI row per UTC day into <ledger.dir>/daily-kpi.jsonl (no shadow mode). */
export function sealDailyBrowserCompletionKpi(ledger: StepLedger, day: string): BrowserCompletionKpi {
  validUtcDay(day);
  const dailyDir = join(ledger.dir, 'daily-kpi');
  const dayFile = join(dailyDir, `${day}.json`);
  const jsonlPath = join(ledger.dir, 'daily-kpi.jsonl');
  mkdirSync(dailyDir, { recursive: true });
  const release = acquireLockSync(join(dailyDir, 'daily-kpi.lock'));
  try {
    let row: BrowserCompletionKpi;
    if (existsSync(dayFile)) {
      row = JSON.parse(readFileSync(dayFile, 'utf8')) as BrowserCompletionKpi;
    } else {
      row = browserCompletionKpi(ledger, day);
      const tmp = join(dailyDir, `${day}.${randomUUID()}.tmp`);
      writeFileSync(tmp, `${JSON.stringify(row)}\n`, 'utf8');
      renameSync(tmp, dayFile);
    }
    const existing = readDailyRows(jsonlPath);
    if (!existing.some(r => r.day === day)) {
      appendFileSync(jsonlPath, `${JSON.stringify(row)}\n`, 'utf8');
    }
    return row;
  } finally {
    release();
  }
}

async function defaultCheckSite(url: string): Promise<{ ok: boolean; reason?: string }> {
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
    return res.ok ? { ok: true } : { ok: false, reason: `site-unavailable: HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, reason: `site-unavailable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Run the synthetic benchmark without shadow mode, recording an execution event and per-task table. */
export async function runSyntheticBrowserBenchmark(ledger: StepLedger, ports: SyntheticBenchmarkPorts = {}): Promise<SyntheticBenchmarkEvent> {
  const now = (ports.now ?? (() => new Date()))();
  const day = now.toISOString().slice(0, 10);
  const tasks = ports.tasks ?? DEFAULT_BENCHMARK_TASKS;
  const models = ports.models ?? parseWorldPolicy().browserModelRoles['read-snapshot'].routes;
  const checkSite = ports.checkSite ?? defaultCheckSite;
  const runTask = ports.runTask ?? (async () => { throw new Error('No synthetic benchmark runner configured.'); });

  const rows: SyntheticBenchmarkRow[] = [];
  for (const task of tasks) {
    const started = Date.now();
    const site = await checkSite(task.url);
    if (!site.ok) {
      rows.push({
        taskId: task.id, url: task.url, status: 'skipped',
        skipReason: site.reason?.trim() || 'site-unavailable',
        completionRate: null, ms: Date.now() - started, tokens: 0, model: null, attempts: 0,
      });
      continue;
    }
    let settled: SyntheticBenchmarkRow | null = null;
    let lastError = 'No benchmark model succeeded.';
    let totalMs = 0;
    let totalTokens = 0;
    let attempts = 0;
    for (const model of models) {
      attempts++;
      try {
        const res = await runTask(task, model);
        totalMs += res.ms;
        totalTokens += res.tokens;
        const hasOnPageResult =
          res.resultOnPage !== undefined
            ? res.resultOnPage === true
            : res.pageResult !== undefined
              ? typeof res.pageResult === 'string' && res.pageResult.trim().length > 0
              : true;
        const completedWithResult = res.completed && hasOnPageResult;
        const ok = completedWithResult && !res.hintUsed;
        settled = {
          taskId: task.id, url: task.url,
          status: completedWithResult ? 'completed' : 'failed',
          skipReason: null,
          completionRate: ok ? 1 : 0,
          ms: totalMs, tokens: totalTokens, model, attempts,
        };
        break;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (!MODEL_LIMIT_RE.test(lastError)) break;
      }
    }
    rows.push(settled ?? {
      taskId: task.id, url: task.url, status: 'failed',
      skipReason: lastError, completionRate: 0,
      ms: totalMs || (Date.now() - started), tokens: totalTokens, model: null, attempts,
    });
  }

  const event: SyntheticBenchmarkEvent = {
    type: 'browser.benchmark.executed',
    at: now.toISOString(),
    day,
    shadowMode: false,
    tasks: rows.length,
    completed: rows.filter(r => r.status === 'completed').length,
    skipped: rows.filter(r => r.status === 'skipped').length,
    failed: rows.filter(r => r.status === 'failed').length,
    rows,
  };
  mkdirSync(ledger.dir, { recursive: true });
  appendFileSync(join(ledger.dir, 'benchmark-events.jsonl'), `${JSON.stringify(event)}\n`, 'utf8');
  return event;
}

export function formatSyntheticBenchmarkTable(event: SyntheticBenchmarkEvent): string {
  const header = 'taskId\tstatus\tcompletionRate\tms\ttokens\tmodel\tskipReason';
  const lines = event.rows.map(r => [
    r.taskId,
    r.status,
    r.completionRate === null ? 'null' : String(r.completionRate),
    String(r.ms),
    String(r.tokens),
    r.model ?? '-',
    r.skipReason ?? '-',
  ].join('\t'));
  return [header, ...lines].join('\n');
}

/** Shared public CLI entry, also exercised by the supervisors scene with an isolated ledger. */
export function registerBrowserCompletionKpi(
  world: Command,
  ledger = () => new StepLedger(getElanousConfigDir(), parseWorldPolicy()),
  benchmarkPorts: SyntheticBenchmarkPorts = {},
): void {
  world.command('kpi')
    .description('One UTC start-day row: completed browser tasks without recorded human assistance / all actor tasks')
    .option('--day <date>', 'UTC cohort day (YYYY-MM-DD); defaults to today')
    .option('--json', 'JSON output')
    .action((o: { day?: string; json?: boolean }) => {
      const row = browserCompletionKpi(ledger(), o.day ?? new Date().toISOString().slice(0, 10));
      console.log(o.json ? JSON.stringify(row) : `${row.day} browser completion without hints: ${row.completedWithoutHint}/${row.tasks} (${row.rate === null ? 'unmeasured' : `${(row.rate * 100).toFixed(1)}%`}) · assisted ${row.assisted} · uncorrelated steps ${row.uncorrelatedSteps}`);
    });
  world.command('daily [day]')
    .description('Seal exactly one daily no-hint browser completion KPI row for a UTC day')
    .action((day?: string) => {
      const target = day ?? new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const row = sealDailyBrowserCompletionKpi(ledger(), target);
      console.log(JSON.stringify(row));
    });
  if (benchmarkPorts.runTask) {
    world.command('benchmark')
      .description('Run the synthetic browser benchmark and emit its execution event and per-task table')
      .action(async () => {
        const event = await runSyntheticBrowserBenchmark(ledger(), benchmarkPorts);
        console.log(formatSyntheticBenchmarkTable(event));
        console.log(JSON.stringify(event));
      });
  }
  world.command('hint <actorId> <runId>')
    .description('Record that a person supplied a hint to a browser task (no hint content is stored)')
    .action((actorId: string, run: string) => {
      if (!validBrowserActorKey(actorId) || !validBrowserActorKey(run)) throw new Error('Supply valid browser actor and run IDs.');
      ledger().record({ actorId, run, surface: 'cli', kind: 'decide', action: 'human-hint', url: '', title: '', input: '', status: 'ok', result: 'Human hint supplied.', ms: 0 });
    });
}
