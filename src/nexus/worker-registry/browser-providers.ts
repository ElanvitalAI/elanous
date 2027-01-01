// BROWSER-WORKER-ASIDE-EGO · BROWSER-WORKER-CLOUD-ADAPTER (대표 12-03 07:5x · 12-04 15:35 «엘라누스 브라우저»).
// The Elanous browser worker: one kind=browser worker (browser-worker.ts adapter · Nexus WorkerRegistryStore rows) that
// drives whichever browser graphs/policies/browser-workers.yaml offers — the desktop app's built-in browser, ego lite,
// Aside (the person's browser, explicit profile only), or a cloud browser as overflow only.
// Three faces:
//   observe   = every run writes one run record (runs.jsonl: command · provider · session facts · screenshot · attempts)
//               and every worker is a registry row with spawn/output/result events.
//   judge     = probes (installed? configured? profile chosen?) and typed driver errors decide the route and the retry.
//   repair/hand-off = a transient failure retries once, then the next local browser; nothing local → the overflow slot
//               (policy reasons only, metered against the daily cap); cap reached or slot empty → stop + a card for the person.
// Co-evolution feed: friction.jsonl (failures · slowness · missing features · overflow · cap) grouped by provider is what
// goes back to Aside / ego lite / the cloud provider; summarizeFriction() is that report.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policyPack from '../../../graphs/policies/browser-workers.yaml';
import {
  BrowserDriverError,
  createAsideDriver,
  createCloudHttpDriver,
  createDesktopBridgeDriver,
  createEgoLiteDriver,
  type BrowserDriver,
  type BrowserDriverErrorCode,
  type BrowserSessionFacts,
  type BrowserVisitRequest, type BrowserVisitResult,
  type ExecFn,
  type WhichFn,
  type DesktopBridgeSeam,
} from './browser-drivers.js';
import { createBrowserWorkerAdapter, type AsideBrowserTaskRunner, type AsideTaskSpawnInput } from './browser-worker.js';
import type { WorkerRegistryStore } from './store.js';

// --- policy -----------------------------------------------------------------------------------------------------------

export type BrowserDriverKind = 'desktop-bridge' | 'ego-browser' | 'aside-repl' | 'cloud-http';
const DRIVER_KINDS: readonly BrowserDriverKind[] = ['desktop-bridge', 'ego-browser', 'aside-repl', 'cloud-http'];

export interface BrowserProviderDecl {
  readonly id: string;
  readonly label: string;
  readonly tier?: number;
  readonly driver: BrowserDriverKind;
  readonly runtime: 'local' | 'cloud';
  readonly session: 'machine' | 'human' | 'remote';
  readonly capabilities?: readonly string[];
  readonly command?: string;
  readonly profileEnv?: string;
  readonly accountEnv?: string;
  readonly endpointEnv?: string;
  readonly tokenEnv?: string;
}

export interface BrowserWorkerPolicy {
  readonly tiers?: Readonly<Record<number, string>>;
  readonly localOrder: readonly string[];
  readonly providers: Readonly<Record<string, BrowserProviderDecl>>;
  readonly overflowReasons: readonly string[];
  readonly dailyMinutesCap: number;
  readonly minBilledMinutes: number;
  readonly visitMs: number;
  readonly slowMs: number;
  readonly cloudPollMs: number;
  readonly textMaxChars: number;
  readonly asideMaxFrames: number;
  readonly ledgerDir: string;
}

function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`browser-workers policy: ${path} must be a non-negative number`);
  return v;
}
function optStr(v: unknown): string | undefined { return typeof v === 'string' && v.trim() ? v.trim() : undefined; }

function parseCapabilities(v: unknown, path: string): readonly string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`browser-workers policy: ${path} must be a list of capability names`);
  return v.map((item) => {
    const cap = optStr(item);
    if (!cap) throw new Error(`browser-workers policy: ${path} must contain non-empty strings`);
    return cap;
  });
}

function parseTierNumber(v: unknown, path: string): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) {
    throw new Error(`browser-workers policy: ${path} must be a positive integer`);
  }
  return v;
}

function parseTiersMap(raw: unknown): Readonly<Record<number, string>> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('browser-workers policy: tiers must be a mapping');
  }
  const out: Record<number, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const idx = Number(k);
    if (!Number.isSafeInteger(idx) || idx <= 0) throw new Error(`browser-workers policy: tiers key ${k} must be a positive integer`);
    const name = optStr(v);
    if (!name) throw new Error(`browser-workers policy: tiers.${k} must be a non-empty string`);
    out[idx] = name;
  }
  return out;
}

/** Parse graphs/policies/browser-workers.yaml. A malformed file throws (the worker refuses and says why). */
export function parseBrowserWorkerPolicy(raw: unknown = policyPack): BrowserWorkerPolicy {
  const p = (raw ?? {}) as Record<string, any>;
  const tiers = parseTiersMap(p.tiers);
  const providers: Record<string, BrowserProviderDecl> = {};
  for (const [id, d] of Object.entries((p.providers ?? {}) as Record<string, any>)) {
    if (!DRIVER_KINDS.includes(d?.driver)) throw new Error(`browser-workers policy: providers.${id}.driver must be one of ${DRIVER_KINDS.join(' · ')}`);
    if (d.runtime !== 'local' && d.runtime !== 'cloud') throw new Error(`browser-workers policy: providers.${id}.runtime must be local or cloud`);
    if (!['machine', 'human', 'remote'].includes(d.session)) throw new Error(`browser-workers policy: providers.${id}.session must be machine · human · remote`);
    const tier = parseTierNumber(d.tier, `providers.${id}.tier`);
    providers[id] = {
      id,
      label: optStr(d.label) ?? id,
      ...(tier !== undefined ? { tier } : {}),
      driver: d.driver,
      runtime: d.runtime,
      session: d.session,
      capabilities: parseCapabilities(d.capabilities, `providers.${id}.capabilities`),
      command: optStr(d.command),
      profileEnv: optStr(d.profile_env),
      accountEnv: optStr(d.account_env),
      endpointEnv: optStr(d.endpoint_env),
      tokenEnv: optStr(d.token_env),
    };
  }
  const localOrder = Array.isArray(p.local_order) ? p.local_order.map(String) : [];
  for (const id of localOrder) {
    if (!providers[id]) throw new Error(`browser-workers policy: local_order names unknown provider ${id}`);
    if (providers[id]!.runtime !== 'local') throw new Error(`browser-workers policy: local_order provider ${id} is not local`);
  }
  return {
    tiers,
    localOrder,
    providers,
    overflowReasons: Array.isArray(p.overflow?.reasons) ? p.overflow.reasons.map(String) : [],
    dailyMinutesCap: num(p.overflow?.daily_minutes_cap, 'overflow.daily_minutes_cap'),
    minBilledMinutes: num(p.overflow?.min_billed_minutes, 'overflow.min_billed_minutes'),
    visitMs: num(p.timeouts?.visit_ms, 'timeouts.visit_ms'),
    slowMs: num(p.timeouts?.slow_ms, 'timeouts.slow_ms'),
    cloudPollMs: num(p.timeouts?.cloud_poll_ms, 'timeouts.cloud_poll_ms'),
    textMaxChars: num(p.text_max_chars, 'text_max_chars'),
    asideMaxFrames: p.aside_continuation?.max_frames === undefined ? 20 : num(p.aside_continuation.max_frames, 'aside_continuation.max_frames'),
    ledgerDir: optStr(p.ledger?.dir) ?? 'browser-workers',
  };
}

export interface DriverDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly exec?: ExecFn;
  readonly which?: WhichFn;
  readonly desktop?: DesktopBridgeSeam;
  readonly fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Overrides for a provider's explicit choice (CLI --profile / --account for Aside). */
  readonly profile?: string;
  readonly account?: string;
}

/** Build one driver per declared provider. */
export function buildBrowserDrivers(policy: BrowserWorkerPolicy, deps: DriverDeps = {}): Record<string, BrowserDriver> {
  const env = deps.env ?? process.env;
  const read = (name?: string): string | null => (name && env[name]?.trim() ? env[name]!.trim() : null);
  const out: Record<string, BrowserDriver> = {};
  for (const d of Object.values(policy.providers)) {
    switch (d.driver) {
      case 'desktop-bridge': out[d.id] = createDesktopBridgeDriver({ provider: d.id, seam: deps.desktop }); break;
      case 'ego-browser': out[d.id] = createEgoLiteDriver({ provider: d.id, command: d.command ?? 'ego-browser', exec: deps.exec, which: deps.which }); break;
      case 'aside-repl': out[d.id] = createAsideDriver({
        provider: d.id,
        command: d.command ?? 'aside',
        profile: deps.profile ?? read(d.profileEnv),
        account: deps.account ?? read(d.accountEnv),
        exec: deps.exec,
        which: deps.which,
      }); break;
      case 'cloud-http': out[d.id] = createCloudHttpDriver({
        provider: d.id,
        endpoint: read(d.endpointEnv),
        token: read(d.tokenEnv),
        pollMs: policy.cloudPollMs,
        fetchImpl: deps.fetchImpl,
      }); break;
    }
  }
  return out;
}

// --- ledger -----------------------------------------------------------------------------------------------------------

export type FrictionKind =
  | 'unavailable' | 'refused' | 'missing-feature' | 'failed' | 'timeout' | 'slow'
  | 'record-write-failed' | 'overflow' | 'cap-reached' | 'no-provider';

export interface FrictionRow {
  readonly at: string;
  readonly runId: string;
  readonly provider: string;
  readonly kind: FrictionKind;
  readonly code?: BrowserDriverErrorCode;
  readonly detail: string;
  readonly recovered: boolean;
  readonly ms?: number;
}

export interface BrowserCard {
  readonly title: string;
  readonly body: string;
  readonly reason: string;
}

export interface BrowserAttempt {
  readonly provider: string;
  readonly ok: boolean;
  readonly code?: BrowserDriverErrorCode;
  readonly ms: number;
}

export interface BrowserRunRecord {
  readonly runId: string;
  readonly at: string;
  readonly command: string;
  readonly workerId: string | null;
  readonly workerState: string | null;
  readonly goal: string;
  readonly requestedUrl: string;
  readonly ok: boolean;
  readonly provider: string | null;
  readonly overflow: string | null;
  readonly url: string | null;
  readonly title: string | null;
  readonly textChars: number;
  readonly textHead: string;
  readonly screenshotPath: string | null;
  readonly screenshotBytes: number;
  readonly session: BrowserSessionFacts | null;
  readonly attempts: readonly BrowserAttempt[];
  readonly friction: readonly FrictionRow[];
  readonly card: BrowserCard | null;
  readonly ms: number;
  readonly injected: string[];
}

export interface BrowserLedger {
  readonly dir: string;
  appendRun(rec: BrowserRunRecord): void;
  appendFriction(row: FrictionRow): void;
  readRuns(): BrowserRunRecord[];
  readFriction(): FrictionRow[];
  cloudMinutes(day: string): number;
  addCloudMinutes(day: string, minutes: number): void;
}

function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as T]; } catch { return []; } });
}

export function createBrowserLedger(dir: string): BrowserLedger {
  const ensure = () => mkdirSync(dir, { recursive: true });
  const minutesPath = join(dir, 'cloud-minutes.json');
  const readMinutes = (): Record<string, number> => {
    try { return JSON.parse(readFileSync(minutesPath, 'utf8')) as Record<string, number>; } catch { return {}; }
  };
  return {
    dir,
    appendRun(rec) {
      ensure();
      appendFileSync(join(dir, 'runs.jsonl'), `${JSON.stringify(rec)}\n`);
    },
    appendFriction(row) { ensure(); appendFileSync(join(dir, 'friction.jsonl'), `${JSON.stringify(row)}\n`); },
    readRuns: () => readJsonl<BrowserRunRecord>(join(dir, 'runs.jsonl')),
    readFriction: () => readJsonl<FrictionRow>(join(dir, 'friction.jsonl')),
    cloudMinutes: (day) => readMinutes()[day] ?? 0,
    addCloudMinutes(day, minutes) {
      ensure();
      const m = readMinutes();
      m[day] = (m[day] ?? 0) + minutes;
      writeFileSync(minutesPath, JSON.stringify(m));
    },
  };
}

/** The co-evolution report: friction grouped by provider and kind (what goes back to each browser's makers). */
export function summarizeFriction(rows: readonly FrictionRow[]): Array<{ provider: string; kind: FrictionKind; count: number; recovered: number; last: string; lastDetail: string }> {
  const groups = new Map<string, { provider: string; kind: FrictionKind; count: number; recovered: number; last: string; lastDetail: string }>();
  for (const r of rows) {
    const key = `${r.provider}\u0000${r.kind}`;
    const g = groups.get(key) ?? { provider: r.provider, kind: r.kind, count: 0, recovered: 0, last: r.at, lastDetail: r.detail };
    g.count += 1;
    if (r.recovered) g.recovered += 1;
    if (r.at >= g.last) { g.last = r.at; g.lastDetail = r.detail; }
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.provider.localeCompare(b.provider));
}

// --- injection (test universe only) ------------------------------------------------------------------------------------

export interface BrowserInjection {
  /** The first visit's read fails (`every` → every visit). */
  readonly failRead?: 'first' | 'every';
  readonly failScreenshot?: 'first' | 'every';
  /** The first run-record write fails. */
  readonly failRecord?: boolean;
  /** Every visit waits this long before starting. */
  readonly delayMs?: number;
  /** Every local browser probes as unavailable. */
  readonly localUnavailable?: boolean;
}

/** Parse `--inject a,b,c` values: fail-read · fail-read! (every) · fail-screenshot[!] · fail-record · delay=<ms> · local-unavailable. */
export function parseBrowserInjection(raw: string | undefined): BrowserInjection {
  const out: { -readonly [K in keyof BrowserInjection]: BrowserInjection[K] } = {};
  for (const tok of (raw ?? '').split(',').map((t) => t.trim()).filter(Boolean)) {
    if (tok === 'fail-read' || tok === 'fail-read!') out.failRead = tok.endsWith('!') ? 'every' : 'first';
    else if (tok === 'fail-screenshot' || tok === 'fail-screenshot!') out.failScreenshot = tok.endsWith('!') ? 'every' : 'first';
    else if (tok === 'fail-record') out.failRecord = true;
    else if (tok === 'local-unavailable') out.localUnavailable = true;
    else if (/^delay=\d+$/.test(tok)) out.delayMs = Number(tok.slice(6));
    else throw new Error(`unknown injection «${tok}» (known: fail-read[!] · fail-screenshot[!] · fail-record · delay=<ms> · local-unavailable)`);
  }
  return out;
}

export function describeInjection(inj: BrowserInjection): string[] {
  const out: string[] = [];
  if (inj.failRead) out.push(`fail-read${inj.failRead === 'every' ? '!' : ''}`);
  if (inj.failScreenshot) out.push(`fail-screenshot${inj.failScreenshot === 'every' ? '!' : ''}`);
  if (inj.failRecord) out.push('fail-record');
  if (inj.delayMs !== undefined) out.push(`delay=${inj.delayMs}`);
  if (inj.localUnavailable) out.push('local-unavailable');
  return out;
}

function injectDriver(driver: BrowserDriver, inj: BrowserInjection, local: boolean): BrowserDriver {
  let visits = 0;
  return {
    ...driver, // keeps driver extras (cloud lastMinutes) visible to the meter
    probe: async () => (local && inj.localUnavailable
      ? { ok: false, code: 'unavailable', reason: 'injected: local browser unavailable' }
      : driver.probe()),
    async visit(req) {
      visits += 1;
      if (inj.delayMs) {
        if (inj.delayMs >= req.timeoutMs) {
          await new Promise((r) => setTimeout(r, req.timeoutMs));
          throw new BrowserDriverError('timeout', `injected: ${driver.provider} answered after the ${req.timeoutMs} ms limit`);
        }
        await new Promise((r) => setTimeout(r, inj.delayMs));
      }
      if (inj.failRead && (inj.failRead === 'every' || visits === 1)) throw new BrowserDriverError('read-failed', `injected: ${driver.provider} page read failed`);
      const res = await driver.visit(req);
      if (inj.failScreenshot && (inj.failScreenshot === 'every' || visits === 1)) throw new BrowserDriverError('screenshot-failed', `injected: ${driver.provider} screenshot read failed`);
      return res;
    },
  };
}

// --- routing ----------------------------------------------------------------------------------------------------------

export type BrowserRoute =
  | { readonly kind: 'run'; readonly candidates: readonly string[]; readonly overflow: string | null }
  | { readonly kind: 'card'; readonly card: BrowserCard };

const TRANSIENT: readonly BrowserDriverErrorCode[] = ['read-failed', 'screenshot-failed', 'timeout'];

function frictionKindFor(code: BrowserDriverErrorCode): FrictionKind {
  if (code === 'unavailable' || code === 'refused' || code === 'missing-feature' || code === 'timeout') return code;
  return 'failed';
}

/** Choose who takes a task: requested provider → local order (first probe that answers, then the rest as fallbacks) →
 *  overflow slot (policy reasons only · daily cap). Every probe that does not answer becomes a friction row. */
export async function routeBrowserTask(opts: {
  policy: BrowserWorkerPolicy;
  drivers: Readonly<Record<string, BrowserDriver>>;
  ledger: BrowserLedger;
  runId: string;
  now: () => Date;
  /** Explicit cloud selection requires an approved overflow reason and shares the normal overflow budget. */
  requested?: string;
  overflowReason?: string;
  friction: FrictionRow[];
}): Promise<BrowserRoute> {
  const { policy, drivers, ledger, runId, now, friction } = opts;
  const note = (row: Omit<FrictionRow, 'at' | 'runId'>) => {
    const full = { at: now().toISOString(), runId, ...row };
    friction.push(full);
    ledger.appendFriction(full);
  };
  const probeOk = async (id: string, recovered: boolean): Promise<boolean> => {
    const d = drivers[id];
    if (!d) { note({ provider: id, kind: 'no-provider', detail: `provider ${id} is not declared`, recovered }); return false; }
    const p = await d.probe();
    if (p.ok) return true;
    note({ provider: id, kind: frictionKindFor(p.code), code: p.code, detail: p.reason, recovered });
    return false;
  };

  const requestedProvider = opts.requested ? policy.providers[opts.requested] : undefined;
  if (opts.requested) {
    if (!requestedProvider) {
      return { kind: 'card', card: { reason: 'unknown-provider', title: 'Browser task needs you', body: `There is no browser called «${opts.requested}». Known: ${Object.keys(policy.providers).join(', ')}.` } };
    }
    if (requestedProvider.runtime === 'local') {
      if (await probeOk(opts.requested, false)) return { kind: 'run', candidates: [opts.requested], overflow: null };
      return { kind: 'card', card: { reason: 'requested-unavailable', title: 'Browser task needs you', body: `${requestedProvider.label} cannot take this task right now (${friction.at(-1)?.detail ?? 'unavailable'}).` } };
    }
    if (!opts.overflowReason) {
      return { kind: 'card', card: { reason: 'overflow-reason-required', title: 'Cloud browser needs an overflow reason', body: 'Choose a local browser or provide an allowed overflow reason.' } };
    }
  }

  let reason = opts.overflowReason ?? null;
  if (reason && !policy.overflowReasons.includes(reason)) {
    return { kind: 'card', card: { reason: 'overflow-reason-not-allowed', title: 'Browser task needs you', body: `«${reason}» is not a reason to use a cloud browser. Allowed: ${policy.overflowReasons.join(', ')}.` } };
  }
  if (!reason) {
    const ready: string[] = [];
    for (const id of policy.localOrder) if (await probeOk(id, false)) ready.push(id);
    if (ready.length > 0) return { kind: 'run', candidates: ready, overflow: null };
    reason = 'local-unavailable';
  }

  const cloud = requestedProvider ?? Object.values(policy.providers).find((p) => p.runtime === 'cloud');
  if (!cloud || !(await probeOk(cloud.id, false))) {
    return { kind: 'card', card: { reason: 'no-overflow-provider', title: 'Browser task needs you', body: 'No browser on this machine can take this task and no cloud browser is connected. Open the Elanous desktop app or ego lite, or connect a cloud browser, then retry.' } };
  }
  const day = now().toISOString().slice(0, 10);
  const used = ledger.cloudMinutes(day);
  if (used + policy.minBilledMinutes > policy.dailyMinutesCap) {
    note({ provider: cloud.id, kind: 'cap-reached', detail: `cloud browser minutes today ${used}/${policy.dailyMinutesCap} — task stopped`, recovered: false });
    return { kind: 'card', card: { reason: 'cap-reached', title: 'Cloud browser limit reached', body: `Today's cloud browser minutes are used up (${used} of ${policy.dailyMinutesCap}). Approve more minutes or run it on this machine.` } };
  }
  note({ provider: cloud.id, kind: 'overflow', detail: `task sent to ${cloud.label} (${reason})`, recovered: true });
  return { kind: 'run', candidates: [cloud.id], overflow: reason };
}

// --- runner: the worker contract over a route ----------------------------------------------------------------------------

interface PendingTask {
  readonly input: AsideTaskSpawnInput;
  readonly abort: AbortController;
  done: boolean;
  result: (BrowserVisitResult & { provider: string }) | null;
  error: BrowserDriverError | null;
  promise: Promise<void>;
}

export interface BrowserRunOutcome {
  readonly result: (BrowserVisitResult & { provider: string }) | null;
  readonly error: BrowserDriverError | null;
  readonly attempts: BrowserAttempt[];
}

/** Implements the browser worker runner (spawn · observe · send · steer · collect · stop) over the routed candidates:
 *  a transient failure retries once on the same browser, then the next candidate; every failure is a friction row. */
export function createRoutedBrowserRunner(opts: {
  policy: BrowserWorkerPolicy;
  drivers: Readonly<Record<string, BrowserDriver>>;
  candidates: readonly string[];
  overflow: string | null;
  ledger: BrowserLedger;
  runId: string;
  screenshotPath: string;
  friction: FrictionRow[];
  now: () => Date;
  signal?: AbortSignal;
  preview?: BrowserVisitRequest['preview'];
}): AsideBrowserTaskRunner & { outcome(workerId: string): BrowserRunOutcome | null } {
  const { policy, drivers, ledger, runId, friction, now } = opts;
  const tasks = new Map<string, PendingTask>();
  const attempts = new Map<string, BrowserAttempt[]>();
  // Visit rows are only collected here: whether a failure was recovered is known when the task ends, so the caller
  // (runBrowserTask) writes them to the ledger once, judged.
  const note = (row: Omit<FrictionRow, 'at' | 'runId'>) => { friction.push({ at: now().toISOString(), runId, ...row }); };
  const noteNow = (row: Omit<FrictionRow, 'at' | 'runId'>) => {
    const full = { at: now().toISOString(), runId, ...row };
    friction.push(full);
    ledger.appendFriction(full);
  };

  const run = async (t: PendingTask): Promise<void> => {
    const log: BrowserAttempt[] = [];
    attempts.set(t.input.id, log);
    for (const id of opts.candidates) {
      const driver = drivers[id]!;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        if (t.abort.signal.aborted || opts.signal?.aborted) { t.error = new BrowserDriverError('refused', 'stopped'); return; }
        const started = Date.now();
        const visitAbort = new AbortController();
        const signals = opts.signal ? [t.abort.signal, opts.signal, visitAbort.signal] : [t.abort.signal, visitAbort.signal];
        let visitTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          const visitPromise = driver.visit({
            url: t.input.url ?? '',
            goal: t.input.goal,
            screenshotPath: opts.screenshotPath,
            preview: opts.preview,
            timeoutMs: policy.visitMs,
            textMaxChars: policy.textMaxChars,
            signal: AbortSignal.any(signals),
          });
          void visitPromise.catch(() => undefined);
          const timeoutPromise = new Promise<never>((_, reject) => {
            // Bound a hung driver visit and abort it before releasing the local budget.
            visitTimer = setTimeout(() => {
              visitAbort.abort();
              reject(new BrowserDriverError('timeout', `visit timed out after ${policy.visitMs} ms`));
            }, policy.visitMs);
          });
          const res = await Promise.race([visitPromise, timeoutPromise]);
          const ms = Date.now() - started;
          log.push({ provider: id, ok: true, ms });
          if (ms > policy.slowMs) note({ provider: id, kind: 'slow', detail: `visit took ${ms} ms (slow above ${policy.slowMs} ms)`, recovered: true, ms });
          if (policy.providers[id]?.runtime === 'cloud') {
            const reported = (driver as { lastMinutes?: () => number | null }).lastMinutes?.() ?? null;
            ledger.addCloudMinutes(now().toISOString().slice(0, 10), Math.max(policy.minBilledMinutes, reported ?? Math.ceil(ms / 60_000)));
          }
          t.result = { ...res, provider: id };
          return;
        } catch (err) {
          const e = err instanceof BrowserDriverError ? err : new BrowserDriverError('provider-error', err instanceof Error ? err.message : String(err));
          const ms = Date.now() - started;
          log.push({ provider: id, ok: false, code: e.code, ms });
          t.error = e;
          const retrySame = attempt === 1 && TRANSIENT.includes(e.code);
          note({ provider: id, kind: frictionKindFor(e.code), code: e.code, detail: e.message, recovered: false, ms });
          if (!retrySame) break;
        } finally {
          if (visitTimer !== undefined) clearTimeout(visitTimer);
        }
      }
    }
  };

  return {
    async spawn(input) {
      if (!input.url || !/^(https?|data|about):/i.test(input.url)) throw new Error('browser worker needs an http(s) url');
      const t: PendingTask = { input, abort: new AbortController(), done: false, result: null, error: null, promise: Promise.resolve() };
      t.promise = run(t).finally(() => { t.done = true; });
      tasks.set(input.id, t);
      return { taskRef: `${opts.candidates[0]}:${runId}` };
    },
    async observe(workerId) {
      const t = tasks.get(workerId);
      if (!t) return { state: 'failed' };
      if (!t.done) return { state: 'working' };
      // Finished but not collected yet: report the facts and leave the state to collect (done/failed).
      if (t.result) return { url: t.result.url, title: t.result.title, text: t.result.text, screenshotPath: t.result.screenshotPath ?? undefined };
      return { state: 'failed', text: t.error?.message };
    },
    async send(workerId, command) {
      // One visit per task in this first cut: a follow-up command is the next task (missing feature, recorded).
      noteNow({ provider: opts.candidates[0] ?? 'browser', kind: 'missing-feature', detail: `follow-up command not supported yet: ${command.slice(0, 80)}`, recovered: false });
      return { ok: false, output: 'Follow-up commands run as a new browser task.' };
    },
    async steer(_workerId, directive) {
      noteNow({ provider: opts.candidates[0] ?? 'browser', kind: 'missing-feature', detail: `steer not supported yet: ${directive.slice(0, 80)}`, recovered: false });
    },
    async collect(workerId) {
      const t = tasks.get(workerId);
      if (!t) return { ok: false, summary: 'unknown browser task' };
      await t.promise;
      if (t.result) {
        return {
          ok: true,
          summary: `${t.result.title || t.result.url} — read ${t.result.text.length} chars via ${t.result.provider}`,
          evidence: t.result.screenshotPath ? [t.result.screenshotPath] : [],
          artifacts: t.result.screenshotPath && existsSync(t.result.screenshotPath)
            ? [{ path: t.result.screenshotPath, sha256: createHash('sha256').update(readFileSync(t.result.screenshotPath)).digest('hex') }]
            : [],
        };
      }
      return { ok: false, summary: t.error?.message ?? 'browser task failed', issues: t.error ? [t.error.code] : [] };
    },
    stop(workerId) {
      tasks.get(workerId)?.abort.abort();
    },
    outcome(workerId) {
      const t = tasks.get(workerId);
      if (!t || !t.done) return null;
      return { result: t.result, error: t.result ? null : t.error, attempts: attempts.get(workerId) ?? [] };
    },
  };
}

// --- one task, end to end ------------------------------------------------------------------------------------------------

export interface RunBrowserTaskOpts {
  readonly store: WorkerRegistryStore;
  readonly ledger: BrowserLedger;
  readonly policy?: BrowserWorkerPolicy;
  readonly drivers: Readonly<Record<string, BrowserDriver>>;
  readonly url: string;
  readonly goal?: string;
  readonly provider?: string;
  readonly overflowReason?: string;
  readonly injection?: BrowserInjection;
  readonly command: string;
  readonly owner?: string;
  readonly now?: () => Date;
  readonly runId?: string;
  readonly signal?: AbortSignal;
  readonly preview?: BrowserVisitRequest['preview'];
}

/** Spawn a browser worker for one URL, observe it, collect the result envelope, and write the run record.
 *  Returns the record (also when the task stopped with a card or failed). */
export async function runBrowserTask(opts: RunBrowserTaskOpts): Promise<BrowserRunRecord> {
  const policy = opts.policy ?? parseBrowserWorkerPolicy();
  const now = opts.now ?? (() => new Date());
  const startedAt = Date.now();
  const runId = opts.runId ?? `bw-${now().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
  const injection = opts.injection ?? {};
  const friction: FrictionRow[] = [];
  const drivers: Record<string, BrowserDriver> = {};
  for (const [id, d] of Object.entries(opts.drivers)) drivers[id] = injectDriver(d, injection, policy.providers[id]?.runtime === 'local');
  const goal = opts.goal?.trim() || `Read ${opts.url}`;
  const screenshotPath = join(opts.ledger.dir, 'shots', `${runId}.png`);

  const base = {
    runId, at: now().toISOString(), command: opts.command, goal, requestedUrl: opts.url, injected: describeInjection(injection),
  };
  let failRecordOnce = injection.failRecord === true;
  const finish = (rec: BrowserRunRecord): BrowserRunRecord => {
    try {
      if (failRecordOnce) { failRecordOnce = false; throw new Error('injected: run record write failed'); }
      opts.ledger.appendRun(rec);
    } catch (err) {
      const row: FrictionRow = { at: now().toISOString(), runId, provider: rec.provider ?? 'browser', kind: 'record-write-failed', detail: `run record write failed: ${err instanceof Error ? err.message : String(err)} — retried`, recovered: true };
      opts.ledger.appendFriction(row);
      const patched = { ...rec, friction: [...rec.friction, row] };
      try { opts.ledger.appendRun(patched); } catch (err2) {
        opts.ledger.appendFriction({ ...row, recovered: false, detail: `run record retry failed: ${err2 instanceof Error ? err2.message : String(err2)}` });
      }
      return patched;
    }
    return rec;
  };

  const route = await routeBrowserTask({ policy, drivers, ledger: opts.ledger, runId, now, requested: opts.provider, overflowReason: opts.overflowReason, friction });
  if (route.kind === 'card') {
    return finish({
      ...base, workerId: null, workerState: null, ok: false, provider: null, overflow: null, url: null, title: null, textChars: 0, textHead: '',
      screenshotPath: null, screenshotBytes: 0, session: null, attempts: [], friction, card: route.card, ms: Date.now() - startedAt,
    });
  }

  const routeRows = friction.length;
  const runner = createRoutedBrowserRunner({ policy, drivers, candidates: route.candidates, overflow: route.overflow, ledger: opts.ledger, runId, screenshotPath, friction, now, signal: opts.signal, preview: opts.preview });
  const adapter = createBrowserWorkerAdapter({ store: opts.store, runner, now });
  const workerId = `browser-${runId}`;
  await adapter.spawn({ id: workerId, goal, url: opts.url, owner: opts.owner });
  await adapter.observe(workerId);
  const collected = await adapter.collect(workerId);
  await adapter.observe(workerId).catch(() => undefined);
  const outcome = runner.outcome(workerId);
  const res = outcome?.result ?? null;
  // A failure before a later success on the same task is recovered: mark those rows (the ledger keeps the raw line; the
  // record carries the judged one).
  const visitRows = friction.slice(routeRows);
  const judged = visitRows.map((f) => (res && !f.recovered && (f.kind === 'failed' || f.kind === 'timeout') && f.ms !== undefined
    ? { ...f, recovered: true, detail: `${f.detail} — recovered by ${res.provider}` }
    : f));
  for (const f of judged) if (f.ms !== undefined || f.kind === 'slow') opts.ledger.appendFriction(f);
  const recoveredFriction = [...friction.slice(0, routeRows), ...judged];
  const shotBytes = res?.screenshotPath && existsSync(res.screenshotPath) ? statSync(res.screenshotPath).size : 0;
  const row = opts.store.getWorker(workerId);
  return finish({
    ...base,
    workerId,
    workerState: row?.actualState ?? null,
    ok: collected.ok,
    provider: res?.provider ?? route.candidates[0] ?? null,
    overflow: route.overflow,
    url: res?.url ?? null,
    title: res?.title ?? null,
    textChars: res?.text.length ?? 0,
    textHead: (res?.text ?? '').slice(0, 200),
    screenshotPath: res?.screenshotPath ?? null,
    screenshotBytes: shotBytes,
    session: res?.session ?? null,
    attempts: outcome?.attempts ?? [],
    friction: recoveredFriction,
    card: collected.ok ? null : { reason: 'task-failed', title: 'Browser task failed', body: collected.summary },
    ms: Date.now() - startedAt,
  });
}
