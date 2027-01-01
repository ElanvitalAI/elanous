// The graph records budget and assignment outcomes. Autopsies retain the failed attempt
// and the next dispatch excludes its host, so a retry has a different place to run.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { freemem, hostname, totalmem } from 'node:os';
import { resolve } from 'node:path';
import policyPack from '../../../graphs/policies/browser-workers.yaml';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import { resourceFacts } from '../../kit/resource-facts/facts.js';
import { hostsByTag } from '../../kit/resource-facts/route.js';
import type { BrowserDriver } from './browser-drivers.js';
import { openBrowserFleetBudget } from './browser-fleet-budget.js';
import { PNG_SIGNATURE } from './browser-fleet-ssh.js';
import { parseBrowserWorkerPolicy, runBrowserTask, type BrowserLedger, type BrowserRunRecord, type BrowserWorkerPolicy } from './browser-providers.js';
import { createBrowserWorkerAdapter, type AsideBrowserTaskRunner } from './browser-worker.js';
import type { WorkerRegistryStore } from './store.js';

export function parseBrowserFleetPolicy(raw: unknown = policyPack.fleet) {
  if (!raw || typeof raw !== 'object') throw Error('Browser fleet policy is missing.');
  const values = raw as Record<string, unknown>;
  const positive = (key: string) => {
    const value = values[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      throw Error(`Browser fleet policy requires a positive integer for ${key}.`);
    }
    return value;
  };
  if (typeof values.host_selector !== 'string' || !values.host_selector.trim()) throw Error('Browser fleet needs a host selector.');
  const remoteOnlyReasons = values.remote_only_reasons;
  if (!Array.isArray(remoteOnlyReasons) || !remoteOnlyReasons.every(reason => typeof reason === 'string')) {
    throw Error('Browser fleet policy requires a list of remote-only reasons.');
  }
  return {
    hostSelector: values.host_selector,
    remoteOnlyReasons: remoteOnlyReasons as string[],
    localMemoryBudgetMb: positive('local_memory_budget_mb'),
    localVisitMemoryMb: positive('local_visit_memory_mb'),
    remoteSlotsPerHost: positive('remote_slots_per_host'),
    localSlots: positive('local_slots'),
    maxScreenshotBytes: positive('max_screenshot_bytes'),
    actorTimeoutMs: positive('actor_timeout_ms'),
    inboxPollMs: positive('inbox_poll_ms'),
  };
}

type FleetPolicy = ReturnType<typeof parseBrowserFleetPolicy>;
type Visit = { url: string; goal?: string };
type VisitResult = {
  url: string; workerId: string | null; host: string | null; screenshotPath: string | null;
  ok: boolean; summary: string; overflow: string | null; stopped?: boolean;
};
type Autopsy = { workerId: string | null; host: string; url: string; reason: string };

export interface BrowserFleetOptions {
  store: WorkerRegistryStore;
  ledger: BrowserLedger;
  policy?: BrowserWorkerPolicy;
  fleetPolicy?: FleetPolicy;
  drivers: Readonly<Record<string, BrowserDriver>>;
  remoteRunner: AsideBrowserTaskRunner;
  visits: readonly Visit[];
  hosts?: readonly string[];
  localMemoryMb?: () => number;
  runId?: string;
  overflowReason?: string;
}

const graph = resolve(import.meta.dir, '../../../graphs/browser-world/browser-fleet.yaml');
const outcome = (name: string, result?: Record<string, unknown>) => ({ ok: name !== 'fail', outcome: name, result });
export function fleetHosts(selector: string, facts = resourceFacts({ fresh: true })): string[] {
  const local = hostname().toLowerCase().split('.')[0];
  return hostsByTag(selector, { facts: {
    ...facts,
    hosts: facts.hosts.filter(fact => !fact.hq && fact.host.toLowerCase().split('.')[0] !== local),
  } });
}

const memoryMb = () => Math.ceil((totalmem() - freemem()) / (1024 * 1024));

function hasScreenshot(path: string | null, maxBytes: number, sha256?: string): boolean {
  if (!path) return false;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size < PNG_SIGNATURE.length || stat.size > maxBytes) return false;
      // Read one extra byte when hashing so growth after stat also fails validation.
      const bytes = Buffer.alloc(sha256 === undefined ? PNG_SIGNATURE.length : stat.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = readSync(fd, bytes, length, bytes.length - length, null);
        if (count === 0) break;
        length += count;
      }
      if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return false;
      return sha256 === undefined || (length === stat.size
        && createHash('sha256').update(bytes.subarray(0, length)).digest('hex') === sha256.toLowerCase());
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

function localResult(rec: BrowserRunRecord, maxBytes: number): VisitResult {
  const ok = rec.ok && hasScreenshot(rec.screenshotPath, maxBytes);
  const failureDetail = rec.card?.body ?? rec.friction.filter(f => !f.recovered).at(-1)?.detail;
  return {
    ok, workerId: rec.workerId, host: null, url: rec.requestedUrl,
    screenshotPath: ok ? rec.screenshotPath : null, overflow: rec.overflow,
    summary: ok ? rec.textHead : failureDetail ?? 'The worker did not return a valid PNG screenshot.',
  };
}

export async function runBrowserFleet(opts: BrowserFleetOptions) {
  const fleet = opts.fleetPolicy ?? parseBrowserFleetPolicy();
  const policy = opts.policy ?? parseBrowserWorkerPolicy();
  const runId = opts.runId ?? `fleet-${randomUUID()}`;
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw Error('Invalid browser fleet run ID.');
  if (!opts.visits.length) throw Error('A browser fleet needs at least one visit.');
  for (const visit of opts.visits) {
    const url = URL.parse(visit.url);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw Error('Browser fleet visits require HTTP(S) URLs without credentials.');
    }
  }
  const hosts = [...new Set(opts.hosts ?? fleetHosts(fleet.hostSelector))];
  const memory = opts.localMemoryMb ?? memoryMb;
  const localMemoryBeforeMb = memory();
  const adapter = createBrowserWorkerAdapter({ store: opts.store, runner: opts.remoteRunner });
  const jobs = opts.visits.map((visit, index) => ({
    visit, id: `${runId}-${index + 1}`, tried: new Set<string>(),
    result: { url: visit.url, workerId: null, host: null, screenshotPath: null, ok: false, summary: 'No fleet worker was available.', overflow: null } as VisitResult,
  }));
  const autopsies: Autopsy[] = [];
  const pending = () => jobs.filter(job => !job.result.ok && !job.result.stopped);
  const remoteOnly = opts.overflowReason != null && fleet.remoteOnlyReasons.includes(opts.overflowReason);
  const localDrivers = Object.fromEntries(Object.entries(opts.drivers)
    .filter(([id]) => policy.providers[id]?.runtime === 'local'));
  const localPolicy = { ...policy, overflowReasons: [] };
  const runLocalOrCloud = async (job: typeof jobs[number], overflowReason?: string) => {
    try {
      const rec = await runBrowserTask({
        ...job.visit, store: opts.store, ledger: opts.ledger, command: 'elanous work browser fleet',
        runId: `${job.id}-${overflowReason ? 'cloud' : 'local'}`,
        policy: overflowReason ? policy : localPolicy, drivers: overflowReason ? opts.drivers : localDrivers, overflowReason,
      });
      job.result = localResult(rec, fleet.maxScreenshotBytes);
    } catch (error) {
      job.result.summary = error instanceof Error ? error.message : String(error);
    }
  };

  async function remoteVisit(job: typeof jobs[number], host: string) {
    const id = `${job.id}-remote-${job.tried.size + 1}`;
    job.tried.add(host);
    job.result = { ...job.result, workerId: id, host, screenshotPath: null, summary: 'The worker failed.' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (async () => {
      await adapter.spawn({ ...job.visit, id, host, fanout: runId, goal: job.visit.goal?.trim() || `Read ${job.visit.url}` });
      return await adapter.collect(id);
    })();
    void attempt.catch(() => undefined);
    try {
      const timeout = new Promise<never>((_, reject) => {
        // Bound a hung remote attempt so its queue slot can be released.
        timer = setTimeout(() => {
          reject(new Error(`Browser job timed out after ${fleet.actorTimeoutMs} ms.`));
        }, fleet.actorTimeoutMs);
      });
      const collected = await Promise.race([attempt, timeout]);
      const screenshot = collected.artifacts?.find(artifact =>
        hasScreenshot(artifact.path, fleet.maxScreenshotBytes, artifact.sha256))?.path ?? null;
      job.result = {
        ...job.result, ok: collected.ok && screenshot !== null, screenshotPath: screenshot,
        stopped: collected.issues?.includes('stopped'),
        summary: collected.ok && !screenshot ? 'The worker did not return a valid PNG screenshot.' : collected.summary,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await adapter.stop(id, reason).catch(() => undefined);
      job.result.summary = reason;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (!job.result.ok && !job.result.stopped) {
      autopsies.push({ workerId: id, host, url: job.visit.url, reason: job.result.summary });
    }
  }

  async function dispatch(reassign: boolean) {
    const queue = pending().filter(job => (job.tried.size > 0) === reassign);
    const lanes = Array.from({ length: fleet.remoteSlotsPerHost }, () => hosts).flat();
    await Promise.all(lanes.map(async host => {
      for (let index = queue.findIndex(job => !job.tried.has(host)); index >= 0; index = queue.findIndex(job => !job.tried.has(host))) {
        const [job] = queue.splice(index, 1);
        await remoteVisit(job!, host);
      }
    }));
    return outcome('ok');
  }

  const handlers: Record<string, InProcessHandler> = {
    'fleet-budget'() {
      const sampledMb = memory();
      const localSlots = remoteOnly ? 0 : Math.min(fleet.localSlots, Math.max(0,
        Math.floor((fleet.localMemoryBudgetMb - sampledMb) / fleet.localVisitMemoryMb)));
      return outcome('ok', { local: localSlots > 0, localSlots, localMemoryBeforeMb, sampledMb });
    },
    async 'fleet-local'() {
      const budget = openBrowserFleetBudget(opts.ledger.dir);
      let deferred = 0;
      try {
        const results = await Promise.allSettled(jobs.slice(0, fleet.localSlots).map(async job => {
          const reservation = budget.acquire(memory, fleet.localMemoryBudgetMb, fleet.localVisitMemoryMb);
          if (reservation === null) {
            deferred++;
            return;
          }
          try {
            await runLocalOrCloud(job);
          } finally {
            budget.release(reservation);
          }
        }));
        for (const result of results) {
          if (result.status === 'rejected') throw result.reason;
        }
      } finally {
        budget.close();
      }
      return outcome('ok', { deferred });
    },
    'fleet-fanout': () => dispatch(false),
    'fleet-reassign': () => dispatch(true),
    'fleet-verify'() {
      if (jobs.every(job => job.result.ok)) return outcome('ok');
      if (autopsies.length && !diagnosed) return outcome('retry');
      return outcome('overflow');
    },
    'fleet-autopsy'() {
      diagnosed = true;
      return outcome('ok', { attempts: [...autopsies] });
    },
    'fleet-overflow-facts'() {
      const reason = opts.overflowReason;
      const approved = Boolean(reason && policy.overflowReasons.includes(reason) && pending().length);
      if (!approved && reason && !policy.overflowReasons.includes(reason)) {
        for (const job of pending()) job.result.summary += ' Cloud overflow was denied by policy.';
      }
      return outcome('ok', { approved, reason: reason ?? null });
    },
    async 'fleet-cloud'() {
      for (const job of pending()) await runLocalOrCloud(job, opts.overflowReason);
      return outcome(jobs.every(job => job.result.ok) ? 'ok' : 'fail');
    },
  };
  let diagnosed = false;
  const state = await runGraph(graph, {
    input: { fleet: runId, visits: jobs.length }, quiet: true, routeGraphEvents: false,
    deps: { root: opts.ledger.dir, inProcessHandlers: handlers },
  });
  return {
    ok: state.status === 'done', visits: jobs.map(job => job.result), autopsies,
    localMemoryBeforeMb, localMemoryAfterMb: memory(),
  };
}
