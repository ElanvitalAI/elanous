import { cronMatches } from '../../domains/cron-match.js';
import { nextRuns } from '../../domains/next-runs.js';
import type { AppActionDeclaration, AppActionInput, AppActionResult } from './app-actions.js';
import type { AppScheduledJobDeclaration } from './app-contract.js';
import type { AppScheduledJobRun } from './app-db.js';
import type { NexusAppHost } from './app-host.js';

export interface AppScheduledJobStatus {
  readonly id: string;
  readonly title: string;
  readonly schedule: string;
  readonly timezone?: string;
  readonly nextRunAt: string | null;
  readonly lastRun: AppScheduledJobRun | null;
}

export type AppScheduledJobRunOnceResult =
  | { readonly ok: true; readonly run: AppScheduledJobRun }
  | { readonly ok: false; readonly reason: 'not-found' | 'already-running' };

export interface AppScheduledJobsService {
  list(appSlug: string): readonly AppScheduledJobStatus[] | null;
  runOnce(appSlug: string, jobId: string): Promise<AppScheduledJobRunOnceResult>;
  tick(at?: Date): Promise<void>;
  start(): void;
  stop(): void;
}

export interface AppScheduledJobsDeps {
  readonly appHost: Pick<
    NexusAppHost,
    'slugs' | 'getManifest' | 'isArchived' | 'runAppRpc' | 'recordScheduledJobRun' | 'listScheduledJobRuns' | 'hasScheduledJobSlot'
  >;
  readonly runAction?: (input: {
    readonly appSlug: string;
    readonly actionName: string;
    readonly declaration: AppActionDeclaration;
    readonly payload: AppActionInput;
  }) => Promise<AppActionResult>;
  readonly now?: () => Date;
  readonly pollIntervalMs?: number;
}

function firstErrorLine(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const line = raw.split(/\r?\n/).map(part => part.trim()).find(Boolean) ?? '';
  return (line || 'job failed').slice(0, 500);
}

function summarizeActionResult(result: AppActionResult): string {
  if ('text' in result && typeof result.text === 'string') return result.text.slice(0, 200);
  if ('title' in result && typeof result.title === 'string') return result.title.slice(0, 200);
  if ('jobId' in result && typeof result.jobId === 'string') return `queued:${result.jobId}`;
  return 'completed';
}

function resolveRpcRole(manifest: ReturnType<NexusAppHost['getManifest']>, rpcName: string): string {
  const rpcMap = manifest?.rpc as Record<string, { allow?: unknown }> | undefined;
  const allow = rpcMap?.[rpcName]?.allow;
  if (Array.isArray(allow)) {
    if (allow.includes('owner')) return 'owner';
    const first = allow.find((role): role is string => typeof role === 'string');
    if (first) return first;
  }
  return 'owner';
}

function resolveActionDeclaration(
  manifest: ReturnType<NexusAppHost['getManifest']>,
  actionName: string,
): AppActionDeclaration | undefined {
  const actions = manifest?.actions as Record<string, unknown> | undefined;
  const raw = actions?.[actionName];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (
    value.builtin !== 'stt' && value.builtin !== 'summarize' && value.builtin !== 'tts'
    && value.builtin !== 'generate' && value.builtin !== 'extract' && value.builtin !== 'translate'
  ) return undefined;
  if (!Array.isArray(value.uses) || !value.uses.every(item => typeof item === 'string')) return undefined;
  return {
    builtin: value.builtin,
    uses: value.uses as string[],
    ...(typeof value.async === 'boolean' ? { async: value.async } : {}),
    ...(typeof value.spend === 'string' ? { spend: value.spend } : {}),
  };
}

/** Runs app-declared scheduled jobs through Nexus startup and persists outcomes in the app database. */
export function createAppScheduledJobs(deps: AppScheduledJobsDeps): AppScheduledJobsService {
  const now = deps.now ?? (() => new Date());
  const pollIntervalMs = Math.max(50, deps.pollIntervalMs ?? 15_000);
  const inFlight = new Set<string>();
  const claimedSlots = new Map<string, string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;

  const executeJob = async (
    appSlug: string,
    jobId: string,
    decl: AppScheduledJobDeclaration,
    trigger: 'scheduled' | 'manual',
    scheduledSlot: string | null,
  ): Promise<AppScheduledJobRun> => {
    const key = `${appSlug}:${jobId}`;
    inFlight.add(key);
    const startedAt = now().toISOString();
    try {
      const manifest = deps.appHost.getManifest(appSlug);
      let resultSummary = 'completed';
      if (decl.rpc) {
        if (!deps.appHost.runAppRpc) throw new Error('app-db-not-wired');
        const rows = deps.appHost.runAppRpc(appSlug, decl.rpc, decl.params, resolveRpcRole(manifest, decl.rpc));
        resultSummary = `rows=${rows.length}`;
      } else if (decl.action) {
        if (!deps.runAction) throw new Error('app-actions-not-wired');
        const declaration = resolveActionDeclaration(manifest, decl.action);
        if (!declaration) throw new Error(`action not found: ${decl.action}`);
        const result = await deps.runAction({
          appSlug,
          actionName: decl.action,
          declaration,
          payload: (decl.input ?? {}) as AppActionInput,
        });
        resultSummary = summarizeActionResult(result);
      } else {
        throw new Error('job has no rpc or action');
      }
      const finishedAt = now().toISOString();
      const recorded = deps.appHost.recordScheduledJobRun?.(appSlug, {
        jobId, status: 'succeeded', trigger, scheduledSlot, startedAt, finishedAt, resultSummary,
      });
      return recorded ?? { id: 0, jobId, status: 'succeeded', trigger, scheduledSlot, startedAt, finishedAt, resultSummary };
    } catch (error) {
      const finishedAt = now().toISOString();
      const errorLine = firstErrorLine(error);
      const recorded = deps.appHost.recordScheduledJobRun?.(appSlug, {
        jobId, status: 'failed', trigger, scheduledSlot, startedAt, finishedAt, errorLine,
      });
      return recorded ?? { id: 0, jobId, status: 'failed', trigger, scheduledSlot, startedAt, finishedAt, errorLine };
    } finally {
      inFlight.delete(key);
    }
  };

  return {
    list(appSlug) {
      const manifest = deps.appHost.getManifest(appSlug);
      if (!manifest) return null;
      const jobs = manifest.scheduledJobs;
      if (!jobs) return [];
      const current = now();
      return Object.entries(jobs).map(([id, decl]) => {
        const nextRunAt = nextRuns(
          decl.schedule,
          current,
          1,
          decl.timezone ? { timeZone: decl.timezone } : undefined,
        )[0] ?? null;
        const lastRun = deps.appHost.listScheduledJobRuns?.(appSlug, id, 1)[0] ?? null;
        return {
          id,
          title: decl.title ?? id,
          schedule: decl.schedule,
          ...(decl.timezone ? { timezone: decl.timezone } : {}),
          nextRunAt,
          lastRun,
        };
      });
    },
    async runOnce(appSlug, jobId) {
      const manifest = deps.appHost.getManifest(appSlug);
      const decl = manifest?.scheduledJobs?.[jobId];
      if (!manifest || !decl) return { ok: false, reason: 'not-found' };
      const key = `${appSlug}:${jobId}`;
      if (inFlight.has(key)) return { ok: false, reason: 'already-running' };
      const run = await executeJob(appSlug, jobId, decl, 'manual', null);
      return { ok: true, run };
    },
    async tick(at) {
      if (stopped) return;
      const current = at ?? now();
      const minuteFloor = new Date(Math.floor(current.getTime() / 60_000) * 60_000);
      const scheduledSlot = minuteFloor.toISOString().slice(0, 16);
      const pending: Promise<unknown>[] = [];
      for (const appSlug of deps.appHost.slugs) {
        if (deps.appHost.isArchived(appSlug)) continue;
        const manifest = deps.appHost.getManifest(appSlug);
        if (!manifest?.scheduledJobs) continue;
        for (const [jobId, decl] of Object.entries(manifest.scheduledJobs)) {
          if (!cronMatches(decl.schedule, minuteFloor, decl.timezone ? { timeZone: decl.timezone } : undefined)) continue;
          const key = `${appSlug}:${jobId}`;
          if (inFlight.has(key)) continue;
          if (claimedSlots.get(key) === scheduledSlot) continue;
          if (deps.appHost.hasScheduledJobSlot?.(appSlug, jobId, scheduledSlot)) {
            claimedSlots.set(key, scheduledSlot);
            continue;
          }
          claimedSlots.set(key, scheduledSlot);
          pending.push(executeJob(appSlug, jobId, decl, 'scheduled', scheduledSlot));
        }
      }
      await Promise.all(pending);
    },
    start() {
      if (stopped || timer) return;
      timer = setInterval(() => {
        if (!stopped) void this.tick();
      }, pollIntervalMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      void this.tick();
    },
    stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
    },
  };
}
