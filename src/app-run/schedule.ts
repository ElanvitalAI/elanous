import { randomUUID } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AppActionDeclaration, AppActionInput, AppActionResult } from '../nexus/apps/app-actions.js';
import type { AppJobDeclaration, AppManifest } from '../nexus/apps/app-contract.js';
import type { AppLifecycleSnapshot } from '../nexus/apps/app-lifecycle-ledger.js';
import type { NexusAppHost } from '../nexus/apps/app-host.js';
import { DEFAULT_APP_RUN_POLICY, periodToMs, type AppRunPolicy } from './policy.js';

export type AppJobTriggerKind = 'scheduled' | 'late' | 'manual';
export type AppJobRunStatus = 'running' | 'ok' | 'error';

export interface AppJobRunRecord {
  readonly id: string;
  readonly appSlug: string;
  readonly jobName: string;
  readonly triggerKind: AppJobTriggerKind;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly status: AppJobRunStatus;
  readonly errorLine: string | null;
}

export interface AppScheduledJobView {
  readonly appSlug: string;
  readonly name: string;
  readonly every: string;
  readonly at: string | null;
  readonly run: string;
  readonly nextRunAt: string;
  readonly lastRunAt: string | null;
  readonly lastStatus: 'ok' | 'error' | null;
  readonly lastError: string | null;
  readonly lastLateRun: boolean;
  readonly running: boolean;
  readonly recentRuns: readonly AppJobRunRecord[];
}

export interface AppJobRunOutcome {
  readonly started: boolean;
  readonly reason?: 'already-running' | 'app-stopped-or-archived' | 'job-not-found';
  readonly run?: AppJobRunRecord;
}

export interface AppJobSchedulerDeps {
  readonly databasePath: string;
  readonly host: Pick<NexusAppHost, 'slugs' | 'getManifest' | 'runRpc' | 'isArchived'>;
  readonly lifecycleSnapshot?: (appSlug: string) => Pick<AppLifecycleSnapshot, 'status'> | null | undefined;
  readonly runAction?: (input: {
    readonly appSlug: string;
    readonly actionName: string;
    readonly declaration: AppActionDeclaration;
    readonly payload: AppActionInput;
  }) => Promise<AppActionResult>;
  readonly policy?: AppRunPolicy;
  readonly now?: () => Date;
  readonly id?: () => string;
}

export interface AppJobScheduler {
  syncAll(): void;
  tick(options?: { readonly startup?: boolean }): Promise<{
    readonly started: number;
    readonly skippedRunning: number;
    readonly skippedStopped: number;
  }>;
  listJobs(appSlug: string): readonly AppScheduledJobView[];
  runOnce(appSlug: string, jobName: string): Promise<AppJobRunOutcome>;
  start(): void;
  stop(): void;
  close(): void;
}

interface ScheduleRow {
  app_slug: string;
  job_name: string;
  every: string;
  at_time: string | null;
  run_target: string;
  next_run_at: string;
  last_run_at: string | null;
  last_status: 'ok' | 'error' | null;
  last_error: string | null;
  last_late_run: number;
  running_run_id: string | null;
  running_started_at: string | null;
}

interface RunRow {
  id: string;
  app_slug: string;
  job_name: string;
  trigger_kind: AppJobTriggerKind;
  started_at: string;
  ended_at: string | null;
  status: AppJobRunStatus;
  error_line: string | null;
}

const SECRET_RE = /(?:sk-|xai-|ghp_|gho_|github_pat_|AKIA|AIza|\bAQ\.|xoxb-)[A-Za-z0-9_-]{6,}/g;

function sanitizeErrorLine(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'job failed');
  const oneLine = raw.replace(/[\r\n\t]+/g, ' ').trim().replace(SECRET_RE, '[redacted]');
  return (oneLine || 'job failed').slice(0, 240);
}

export function computeNextRunAt(job: Pick<AppJobDeclaration, 'every' | 'at'>, from: Date): Date {
  const ms = periodToMs(job.every);
  if (!ms) throw new Error(`unsupported job period: ${job.every}`);
  if (job.every === '1d' && job.at) {
    const [hh, mm] = job.at.split(':').map(Number);
    const candidate = new Date(from.getTime());
    candidate.setUTCHours(hh!, mm!, 0, 0);
    if (candidate.getTime() <= from.getTime()) {
      candidate.setUTCDate(candidate.getUTCDate() + 1);
    }
    return candidate;
  }
  return new Date(from.getTime() + ms);
}

function toRunRecord(row: RunRow): AppJobRunRecord {
  return {
    id: row.id,
    appSlug: row.app_slug,
    jobName: row.job_name,
    triggerKind: row.trigger_kind,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status,
    errorLine: row.error_line,
  };
}

export function createAppJobScheduler(deps: AppJobSchedulerDeps): AppJobScheduler {
  const policy = deps.policy ?? DEFAULT_APP_RUN_POLICY;
  const now = deps.now ?? (() => new Date());
  const nextId = deps.id ?? randomUUID;
  mkdirSync(dirname(deps.databasePath), { recursive: true });
  const db = new Database(deps.databasePath, { create: true });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_job_schedules (
      app_slug TEXT NOT NULL,
      job_name TEXT NOT NULL,
      every TEXT NOT NULL,
      at_time TEXT,
      run_target TEXT NOT NULL,
      next_run_at TEXT NOT NULL,
      last_run_at TEXT,
      last_status TEXT,
      last_error TEXT,
      last_late_run INTEGER NOT NULL DEFAULT 0,
      running_run_id TEXT,
      running_started_at TEXT,
      PRIMARY KEY (app_slug, job_name)
    );
    CREATE TABLE IF NOT EXISTS app_job_runs (
      id TEXT PRIMARY KEY,
      app_slug TEXT NOT NULL,
      job_name TEXT NOT NULL,
      trigger_kind TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      status TEXT NOT NULL,
      error_line TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_app_job_runs_lookup
      ON app_job_runs (app_slug, job_name, started_at DESC);
  `);

  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const inFlight = new Set<string>();

  const assertOpen = () => {
    if (closed) throw new Error('app job scheduler is closed');
  };

  const isAppRunnable = (appSlug: string): boolean => {
    if (!deps.host.getManifest(appSlug)) return false;
    try {
      if (deps.host.isArchived?.(appSlug)) return false;
    } catch {
      return false;
    }
    const lifecycle = deps.lifecycleSnapshot?.(appSlug);
    if (lifecycle && (lifecycle.status === 'paused' || lifecycle.status === 'trashed' || lifecycle.status === 'purged')) {
      return false;
    }
    return true;
  };

  const recoverStaleRuns = (startup: boolean) => {
    const runningRows = db.query(
      'SELECT app_slug, job_name, running_run_id, running_started_at FROM app_job_schedules WHERE running_run_id IS NOT NULL',
    ).all() as Array<{ app_slug: string; job_name: string; running_run_id: string; running_started_at: string | null }>;
    const currentMs = now().getTime();
    const endedAt = new Date(currentMs).toISOString();
    for (const row of runningRows) {
      const key = `${row.app_slug}:${row.job_name}`;
      if (inFlight.has(key)) continue;
      const startedMs = row.running_started_at ? Date.parse(row.running_started_at) : 0;
      const expired = !Number.isFinite(startedMs) || currentMs - startedMs >= policy.jobs.runTimeoutMs;
      if (!startup && !expired) continue;
      db.query(
        'UPDATE app_job_runs SET status = ?, ended_at = ?, error_line = ? WHERE id = ? AND status = ?',
      ).run('error', endedAt, 'job run interrupted before completion', row.running_run_id, 'running');
      db.query(
        'UPDATE app_job_schedules SET running_run_id = NULL, running_started_at = NULL, last_run_at = ?, last_status = ?, last_error = ? WHERE app_slug = ? AND job_name = ? AND running_run_id = ?',
      ).run(endedAt, 'error', 'job run interrupted before completion', row.app_slug, row.job_name, row.running_run_id);
    }
  };

  const syncApp = (appSlug: string, manifest: AppManifest) => {
    const jobs = manifest.jobs ?? [];
    const existingRows = db.query('SELECT * FROM app_job_schedules WHERE app_slug = ?').all(appSlug) as ScheduleRow[];
    const existingByName = new Map(existingRows.map(row => [row.job_name, row]));
    const declaredNames = new Set(jobs.map(job => job.name));
    for (const existing of existingRows) {
      if (!declaredNames.has(existing.job_name)) {
        db.query('DELETE FROM app_job_schedules WHERE app_slug = ? AND job_name = ?').run(appSlug, existing.job_name);
      }
    }
    const current = now();
    for (const job of jobs) {
      const existing = existingByName.get(job.name);
      if (!existing) {
        db.query(
          'INSERT INTO app_job_schedules (app_slug, job_name, every, at_time, run_target, next_run_at) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(appSlug, job.name, job.every, job.at ?? null, job.run, computeNextRunAt(job, current).toISOString());
      } else if (existing.every !== job.every || (existing.at_time ?? null) !== (job.at ?? null) || existing.run_target !== job.run) {
        db.query(
          'UPDATE app_job_schedules SET every = ?, at_time = ?, run_target = ?, next_run_at = ? WHERE app_slug = ? AND job_name = ?',
        ).run(job.every, job.at ?? null, job.run, computeNextRunAt(job, current).toISOString(), appSlug, job.name);
      }
    }
  };

  const syncAll = () => {
    assertOpen();
    const slugs = new Set(deps.host.slugs);
    const storedSlugs = db.query('SELECT DISTINCT app_slug FROM app_job_schedules').all() as Array<{ app_slug: string }>;
    for (const { app_slug } of storedSlugs) {
      if (!slugs.has(app_slug)) {
        db.query('DELETE FROM app_job_schedules WHERE app_slug = ?').run(app_slug);
      }
    }
    for (const slug of slugs) {
      const manifest = deps.host.getManifest(slug);
      if (manifest) syncApp(slug, manifest);
    }
  };

  const executeJob = async (
    appSlug: string,
    job: AppJobDeclaration,
    triggerKind: AppJobTriggerKind,
  ): Promise<AppJobRunOutcome> => {
    const key = `${appSlug}:${job.name}`;
    if (inFlight.has(key)) return { started: false, reason: 'already-running' };
    const runId = nextId();
    const startedAt = now();
    const startedIso = startedAt.toISOString();
    const nextRunIso = triggerKind === 'manual' ? null : computeNextRunAt(job, startedAt).toISOString();

    const claim = nextRunIso
      ? db.query(
        'UPDATE app_job_schedules SET running_run_id = ?, running_started_at = ?, next_run_at = ? WHERE app_slug = ? AND job_name = ? AND running_run_id IS NULL',
      ).run(runId, startedIso, nextRunIso, appSlug, job.name)
      : db.query(
        'UPDATE app_job_schedules SET running_run_id = ?, running_started_at = ? WHERE app_slug = ? AND job_name = ? AND running_run_id IS NULL',
      ).run(runId, startedIso, appSlug, job.name);

    if (claim.changes === 0) {
      return { started: false, reason: 'already-running' };
    }

    inFlight.add(key);
    db.query(
      'INSERT INTO app_job_runs (id, app_slug, job_name, trigger_kind, started_at, ended_at, status, error_line) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)',
    ).run(runId, appSlug, job.name, triggerKind, startedIso, 'running');

    let status: 'ok' | 'error' = 'ok';
    let errorLine: string | null = null;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const manifest = deps.host.getManifest(appSlug);
      if (!manifest) throw new Error(`app not found: ${appSlug}`);
      const rpcs = manifest.rpc as Readonly<Record<string, unknown>> | undefined;
      const actions = manifest.actions as Readonly<Record<string, AppActionDeclaration>> | undefined;

      const work = (async () => {
        if (rpcs && Object.hasOwn(rpcs, job.run)) {
          if (!deps.host.runRpc) throw new Error('app rpc boundary is not wired');
          deps.host.runRpc(appSlug, job.run, {}, 'owner');
          return;
        }
        if (actions && Object.hasOwn(actions, job.run)) {
          if (!deps.runAction) throw new Error('app action boundary is not wired');
          await deps.runAction({ appSlug, actionName: job.run, declaration: actions[job.run]!, payload: {} });
          return;
        }
        throw new Error(`declared target not found: ${job.run}`);
      })();

      const timeout = new Promise<never>((_, reject) => {
        // wait-reason: enforce policy per-job execution timeout from graphs/policies/app-run.yaml
        timeoutHandle = setTimeout(() => reject(new Error(`job timed out after ${policy.jobs.runTimeoutMs}ms`)), policy.jobs.runTimeoutMs);
      });

      await Promise.race([work, timeout]);
    } catch (error) {
      status = 'error';
      errorLine = sanitizeErrorLine(error);
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      inFlight.delete(key);
    }

    const endedIso = now().toISOString();
    if (!closed) {
      db.query(
        'UPDATE app_job_runs SET ended_at = ?, status = ?, error_line = ? WHERE id = ?',
      ).run(endedIso, status, errorLine, runId);
      db.query(
        'UPDATE app_job_schedules SET running_run_id = NULL, running_started_at = NULL, last_run_at = ?, last_status = ?, last_error = ?, last_late_run = ? WHERE app_slug = ? AND job_name = ? AND running_run_id = ?',
      ).run(endedIso, status, errorLine, triggerKind === 'late' ? 1 : 0, appSlug, job.name, runId);
      db.query(
        `DELETE FROM app_job_runs WHERE app_slug = ? AND job_name = ? AND id NOT IN (
          SELECT id FROM app_job_runs WHERE app_slug = ? AND job_name = ? ORDER BY started_at DESC LIMIT ?
        )`,
      ).run(appSlug, job.name, appSlug, job.name, policy.jobs.maxHistoryPerJob);
    }

    return {
      started: true,
      run: {
        id: runId,
        appSlug,
        jobName: job.name,
        triggerKind,
        startedAt: startedIso,
        endedAt: endedIso,
        status,
        errorLine,
      },
    };
  };

  const tick = async (options?: { readonly startup?: boolean }) => {
    assertOpen();
    recoverStaleRuns(options?.startup === true);
    syncAll();
    const current = now();
    const currentIso = current.toISOString();
    const dueRows = db.query('SELECT * FROM app_job_schedules WHERE next_run_at <= ?').all(currentIso) as ScheduleRow[];
    let started = 0;
    let skippedRunning = 0;
    let skippedStopped = 0;
    const executions: Promise<AppJobRunOutcome>[] = [];

    for (const row of dueRows) {
      const job: AppJobDeclaration = {
        name: row.job_name,
        every: row.every,
        ...(row.at_time ? { at: row.at_time } : {}),
        run: row.run_target,
      };
      if (row.running_run_id !== null || inFlight.has(`${row.app_slug}:${row.job_name}`)) {
        skippedRunning++;
        continue;
      }
      if (!isAppRunnable(row.app_slug)) {
        skippedStopped++;
        db.query('UPDATE app_job_schedules SET next_run_at = ? WHERE app_slug = ? AND job_name = ?')
          .run(computeNextRunAt(job, current).toISOString(), row.app_slug, row.job_name);
        continue;
      }
      const overdueMs = current.getTime() - Date.parse(row.next_run_at);
      const periodMs = periodToMs(job.every) ?? policy.jobs.minPeriodMs;
      const isLate = options?.startup === true
        ? overdueMs > policy.jobs.tickIntervalMs
        : overdueMs > Math.max(periodMs, policy.jobs.tickIntervalMs);
      if (isLate && policy.jobs.missedRunPolicy === 'skip') {
        db.query('UPDATE app_job_schedules SET next_run_at = ? WHERE app_slug = ? AND job_name = ?')
          .run(computeNextRunAt(job, current).toISOString(), row.app_slug, row.job_name);
        continue;
      }
      executions.push(executeJob(row.app_slug, job, isLate ? 'late' : 'scheduled'));
    }

    const results = await Promise.all(executions);
    for (const result of results) {
      if (result.started) started++;
      else if (result.reason === 'already-running') skippedRunning++;
    }
    return { started, skippedRunning, skippedStopped };
  };

  const listJobs = (appSlug: string): readonly AppScheduledJobView[] => {
    assertOpen();
    const manifest = deps.host.getManifest(appSlug);
    if (manifest) syncApp(appSlug, manifest);
    const rows = db.query('SELECT * FROM app_job_schedules WHERE app_slug = ? ORDER BY job_name ASC').all(appSlug) as ScheduleRow[];
    return rows.map(row => {
      const runs = db.query(
        'SELECT * FROM app_job_runs WHERE app_slug = ? AND job_name = ? ORDER BY started_at DESC LIMIT 10',
      ).all(appSlug, row.job_name) as RunRow[];
      return {
        appSlug: row.app_slug,
        name: row.job_name,
        every: row.every,
        at: row.at_time,
        run: row.run_target,
        nextRunAt: row.next_run_at,
        lastRunAt: row.last_run_at,
        lastStatus: row.last_status,
        lastError: row.last_error,
        lastLateRun: row.last_late_run === 1,
        running: row.running_run_id !== null,
        recentRuns: runs.map(toRunRecord),
      };
    });
  };

  const runOnce = async (appSlug: string, jobName: string): Promise<AppJobRunOutcome> => {
    assertOpen();
    const manifest = deps.host.getManifest(appSlug);
    if (!manifest) return { started: false, reason: 'job-not-found' };
    syncApp(appSlug, manifest);
    const job = manifest.jobs?.find(item => item.name === jobName);
    if (!job) return { started: false, reason: 'job-not-found' };
    if (!isAppRunnable(appSlug)) return { started: false, reason: 'app-stopped-or-archived' };
    return executeJob(appSlug, job, 'manual');
  };

  return {
    syncAll,
    tick,
    listJobs,
    runOnce,
    start() {
      assertOpen();
      if (timer) return;
      void tick({ startup: true }).catch(() => { /* fail-soft background startup tick */ });
      // wait-reason: periodic poll for scheduled app jobs per graphs/policies/app-run.yaml
      timer = setInterval(() => {
        void tick().catch(() => { /* fail-soft background tick */ });
      }, policy.jobs.tickIntervalMs);
    },
    stop() {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    },
    close() {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
