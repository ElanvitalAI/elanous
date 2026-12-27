// kit/watchdog-plane — Independent dead-man watchdog plane for all 6 core loops (no shared DB).
//
// Reads & writes isolated per-loop atomic JSON beat files under `<stateRoot>/watchdog-plane/loops/<loop>.json`,
// episode state under `<stateRoot>/watchdog-plane/state.json`, and alert history under
// `<stateRoot>/watchdog-plane/alerts.jsonl`. Never opens or mutates `messages.db`, `graph-trigger-registry.db`,
// or any other shared SQLite database, so DB lock/corruption stalls cannot blind or block the watchdog plane.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

export const CORE_LOOP_IDS = [
  'trigger-tick',
  'train-serve',
  'els',
  'nexus',
  'gate-desk',
  'review-loop',
] as const;

export type CoreLoopId = (typeof CORE_LOOP_IDS)[number];

export interface CoreLoopPolicy {
  readonly everyMin: number;
  readonly staleAfterMin: number;
  readonly wakeEveryMin: number;
  readonly cardAfterMin: number;
  readonly cardEveryH: number;
}

export interface WatchdogPlanePolicy {
  readonly version: number;
  readonly defaults: CoreLoopPolicy;
  readonly msPerMin: number;
  readonly msPerHour: number;
  readonly maxErrLen: number;
  readonly loops: Readonly<Record<CoreLoopId, CoreLoopPolicy>>;
}

export interface CoreLoopBeat {
  readonly loop: CoreLoopId;
  readonly at: string;
  readonly ok: boolean;
  readonly saw: number;
  readonly lastOkAt: string | null;
  readonly err?: string;
  readonly detail?: string;
}

export interface CoreLoopEpisodeState {
  readonly staleSince: string | null;
  readonly unknownSince: string | null;
  readonly lastWakeAt: string | null;
  readonly lastAlertAt: string | null;
  readonly lastUnknownAlertAt: string | null;
}

export type WatchdogLoopStatus = 'ok' | 'stale' | 'unknown' | 'recovered' | 'not-installed';

export interface CoreLoopVerdict {
  readonly loop: CoreLoopId;
  readonly status: WatchdogLoopStatus;
  readonly ageMin: number | null;
  readonly staleAfterMin: number;
  readonly lastBeatAt: string | null;
  readonly lastOkAt: string | null;
  readonly lastError: string | null;
  readonly woke: boolean;
  readonly alerted: boolean;
  readonly line: string;
}

export interface WatchdogPlaneState {
  readonly episodes: Readonly<Record<string, CoreLoopEpisodeState>>;
}

export interface WatchdogPlaneAlert {
  readonly at: string;
  readonly loop: CoreLoopId;
  readonly status: 'stale' | 'unknown' | 'recovered';
  readonly line: string;
  readonly err?: string;
}

export interface WatchdogSweepResult {
  readonly checkedAt: string;
  readonly stateRoot: string;
  readonly sharedDbUsed: false;
  readonly loops: readonly CoreLoopVerdict[];
  readonly alerts: readonly WatchdogPlaneAlert[];
  readonly summary: {
    readonly ok: number;
    readonly recovered: number;
    readonly stale: number;
    readonly unknown: number;
    readonly notInstalled: number;
    readonly woke: number;
    readonly alerted: number;
  };
}

export interface RecordBeatOpts {
  readonly stateRoot: string;
  readonly at?: Date | string;
  readonly saw?: number;
  readonly ok?: boolean;
  readonly err?: string;
  readonly detail?: string;
  readonly policyPath?: string;
}

export interface SweepWatchdogOpts {
  readonly stateRoot: string;
  readonly now?: Date;
  readonly loops?: readonly string[];
  readonly installed?: ReadonlySet<CoreLoopId> | readonly CoreLoopId[];
  readonly policyPath?: string;
  readonly wake?: (loop: CoreLoopId, verdict: { ageMin: number | null; lastError: string | null }) => Promise<{ ok: boolean; detail?: string }>;
  readonly onAlert?: (alert: WatchdogPlaneAlert) => Promise<void> | void;
}

const CORE_LOOP_SET = new Set<string>(CORE_LOOP_IDS);
const EMPTY_EPISODE: CoreLoopEpisodeState = {
  staleSince: null,
  unknownSince: null,
  lastWakeAt: null,
  lastAlertAt: null,
  lastUnknownAlertAt: null,
};

/** Type guard for the 6 canonical core loops monitored by the watchdog plane. */
export function isCoreLoopId(id: string): id is CoreLoopId {
  return CORE_LOOP_SET.has(id);
}

/** Policy file path in the repo checkout (`graphs/policies/watchdog-plane.yaml`). */
export function watchdogPlanePolicyPath(root = resolve(import.meta.dir, '../../..')): string {
  return join(root, 'graphs', 'policies', 'watchdog-plane.yaml');
}

function readNum(obj: Record<string, unknown> | undefined, key: string, allowZero = false): number {
  const v = obj?.[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || (allowZero ? v < 0 : v <= 0)) {
    throw new Error(`watchdog-plane policy: ${key} must be a ${allowZero ? 'number >= 0' : 'positive number'}`);
  }
  return v;
}

function parseLoopPolicy(raw: Record<string, unknown> | undefined, fallback: CoreLoopPolicy): CoreLoopPolicy {
  if (!raw) return fallback;
  return {
    everyMin: raw.every_min === undefined ? fallback.everyMin : readNum(raw, 'every_min'),
    staleAfterMin: raw.stale_after_min === undefined ? fallback.staleAfterMin : readNum(raw, 'stale_after_min'),
    wakeEveryMin: raw.wake_every_min === undefined ? fallback.wakeEveryMin : readNum(raw, 'wake_every_min'),
    cardAfterMin: raw.card_after_min === undefined ? fallback.cardAfterMin : readNum(raw, 'card_after_min', true),
    cardEveryH: raw.card_every_h === undefined ? fallback.cardEveryH : readNum(raw, 'card_every_h'),
  };
}

/** Parse and validate `graphs/policies/watchdog-plane.yaml` (fail-closed on invalid schema). */
export function parseWatchdogPlanePolicy(text: string): WatchdogPlanePolicy {
  const doc = (parse(text) ?? {}) as {
    version?: unknown;
    defaults?: Record<string, unknown>;
    loops?: Record<string, Record<string, unknown>>;
  };
  if (doc.version !== 1) throw new Error('watchdog-plane policy: version must be 1');
  const defaultsRecord = doc.defaults;
  const defaults: CoreLoopPolicy = {
    everyMin: readNum(defaultsRecord, 'every_min'),
    staleAfterMin: readNum(defaultsRecord, 'stale_after_min'),
    wakeEveryMin: readNum(defaultsRecord, 'wake_every_min'),
    cardAfterMin: readNum(defaultsRecord, 'card_after_min', true),
    cardEveryH: readNum(defaultsRecord, 'card_every_h'),
  };
  const msPerMin = readNum(defaultsRecord, 'ms_per_min');
  const msPerHour = readNum(defaultsRecord, 'ms_per_hour');
  const maxErrLen = readNum(defaultsRecord, 'max_err_len');
  const loops = {} as Record<CoreLoopId, CoreLoopPolicy>;
  for (const id of CORE_LOOP_IDS) {
    loops[id] = parseLoopPolicy(doc.loops?.[id], defaults);
  }
  return { version: 1, defaults, msPerMin, msPerHour, maxErrLen, loops };
}

/** Load and parse the watchdog plane policy YAML from disk. */
export function loadWatchdogPlanePolicy(path = watchdogPlanePolicyPath()): WatchdogPlanePolicy {
  return parseWatchdogPlanePolicy(readFileSync(path, 'utf8'));
}

export function watchdogPlaneDir(stateRoot: string): string {
  return join(stateRoot, 'watchdog-plane');
}

export function coreLoopBeatPath(stateRoot: string, loopId: CoreLoopId): string {
  return join(watchdogPlaneDir(stateRoot), 'loops', `${loopId}.json`);
}

export function watchdogStatePath(stateRoot: string): string {
  return join(watchdogPlaneDir(stateRoot), 'state.json');
}

export function watchdogAlertsPath(stateRoot: string): string {
  return join(watchdogPlaneDir(stateRoot), 'alerts.jsonl');
}

function writeJsonAtomic(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data)}\n`);
  renameSync(tmp, path);
}

/** Read one isolated loop beat file. Returns `null` if absent, `undefined` if corrupted/unreadable. */
export function readCoreLoopBeat(stateRoot: string, loopId: CoreLoopId): CoreLoopBeat | null | undefined {
  const path = coreLoopBeatPath(stateRoot, loopId);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<CoreLoopBeat>;
    if (
      parsed.loop !== loopId
      || typeof parsed.at !== 'string'
      || !Number.isFinite(Date.parse(parsed.at))
      || typeof parsed.ok !== 'boolean'
      || typeof parsed.saw !== 'number'
      || (parsed.lastOkAt !== null && (typeof parsed.lastOkAt !== 'string' || !Number.isFinite(Date.parse(parsed.lastOkAt))))
    ) {
      return undefined;
    }
    return parsed as CoreLoopBeat;
  } catch {
    return undefined;
  }
}

/** Record an isolated atomic beat for one core loop without touching any shared database. */
export function recordCoreLoopBeat(loopId: string, opts: RecordBeatOpts): CoreLoopBeat {
  if (!isCoreLoopId(loopId)) {
    throw new Error(`watchdog-plane: unknown core loop ${JSON.stringify(loopId)}`);
  }
  const policy = loadWatchdogPlanePolicy(opts.policyPath);
  const atDate = opts.at instanceof Date ? opts.at : opts.at ? new Date(opts.at) : new Date();
  if (!Number.isFinite(atDate.getTime())) {
    throw new Error('watchdog-plane: invalid beat timestamp');
  }
  const atIso = atDate.toISOString();
  const errText = opts.err?.trim() ? opts.err.trim().slice(0, policy.maxErrLen) : undefined;
  const ok = opts.ok ?? !errText;
  const prev = readCoreLoopBeat(opts.stateRoot, loopId);
  const prevLastOkAt = prev && prev !== undefined ? prev.lastOkAt : null;
  const lastOkAt = ok ? atIso : prevLastOkAt;
  const beat: CoreLoopBeat = {
    loop: loopId,
    at: atIso,
    ok,
    saw: Math.max(0, Math.floor(opts.saw ?? 0)),
    lastOkAt,
    ...(errText ? { err: errText } : {}),
    ...(opts.detail?.trim() ? { detail: opts.detail.trim().slice(0, policy.maxErrLen) } : {}),
  };
  writeJsonAtomic(coreLoopBeatPath(opts.stateRoot, loopId), beat);
  return beat;
}

/** Fail-soft beat helper safe to call directly from the 6 core loop entry points. */
export function recordCoreLoopBeatSafe(loopId: string, opts: RecordBeatOpts): CoreLoopBeat | null {
  try {
    return recordCoreLoopBeat(loopId, opts);
  } catch {
    return null;
  }
}

function readPlaneState(path: string): WatchdogPlaneState {
  if (!existsSync(path)) return { episodes: {} };
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<WatchdogPlaneState>;
    if (!raw || typeof raw.episodes !== 'object' || raw.episodes === null) return { episodes: {} };
    return { episodes: raw.episodes };
  } catch {
    return { episodes: {} };
  }
}

/** Detect which of the 6 core loops are installed on disk via non-DB markers and existing beat files. */
export function detectInstalledCoreLoops(
  stateRoot: string,
  explicit?: ReadonlySet<CoreLoopId> | readonly CoreLoopId[],
): Set<CoreLoopId> {
  if (explicit) {
    const out = new Set<CoreLoopId>();
    for (const id of explicit) {
      if (isCoreLoopId(id)) out.add(id);
    }
    return out;
  }
  const markers: Readonly<Record<CoreLoopId, readonly string[]>> = {
    'trigger-tick': ['graph-trigger-registry.db', join('loops', 'trigger-clock')],
    'train-serve': [join('land-graph', 'train')],
    els: ['els'],
    nexus: ['nexus'],
    'gate-desk': ['gate-desk'],
    'review-loop': [join('loop-agents', 'review-loop')],
  };
  const installed = new Set<CoreLoopId>();
  for (const id of CORE_LOOP_IDS) {
    if (existsSync(coreLoopBeatPath(stateRoot, id)) || markers[id].some((rel) => existsSync(join(stateRoot, rel)))) {
      installed.add(id);
    }
  }
  return installed;
}

function elapsedSinceMs(iso: string | null, nowMs: number): number {
  if (!iso) return Infinity;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? nowMs - parsed : Infinity;
}

/**
 * Sweep all target loops on the isolated watchdog plane.
 * Never opens `messages.db` or any shared DB; out-of-condition loops (`not-installed` / unknown)
 * are untouched and never trigger wakes or alerts.
 */
export async function sweepWatchdogPlane(opts: SweepWatchdogOpts): Promise<WatchdogSweepResult> {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const policy = loadWatchdogPlanePolicy(opts.policyPath);
  const installed = detectInstalledCoreLoops(opts.stateRoot, opts.installed);
  const requested = opts.loops?.length ? opts.loops : CORE_LOOP_IDS;
  const statePath = watchdogStatePath(opts.stateRoot);
  const prevState = readPlaneState(statePath);
  const nextEpisodes: Record<string, CoreLoopEpisodeState> = { ...prevState.episodes };
  const alerts: WatchdogPlaneAlert[] = [];
  const verdicts: CoreLoopVerdict[] = [];
  let stateChanged = false;

  const emitAlert = async (alert: WatchdogPlaneAlert): Promise<void> => {
    alerts.push(alert);
    mkdirSync(dirname(watchdogAlertsPath(opts.stateRoot)), { recursive: true });
    appendFileSync(watchdogAlertsPath(opts.stateRoot), `${JSON.stringify(alert)}\n`);
    await opts.onAlert?.(alert);
  };

  for (const rawId of requested) {
    if (!isCoreLoopId(rawId)) continue;
    const loopPolicy = policy.loops[rawId];
    if (!installed.has(rawId)) {
      verdicts.push({
        loop: rawId,
        status: 'not-installed',
        ageMin: null,
        staleAfterMin: loopPolicy.staleAfterMin,
        lastBeatAt: null,
        lastOkAt: null,
        lastError: null,
        woke: false,
        alerted: false,
        line: `${rawId}: not-installed`,
      });
      continue;
    }

    const ep: CoreLoopEpisodeState = { ...EMPTY_EPISODE, ...prevState.episodes[rawId] };
    const beat = readCoreLoopBeat(opts.stateRoot, rawId);

    if (beat === undefined) {
      const unknownSince = ep.unknownSince ?? nowIso;
      const sinceUnknownMs = elapsedSinceMs(unknownSince, nowMs);
      const sinceCardMs = elapsedSinceMs(ep.lastUnknownAlertAt, nowMs);
      const shouldAlert = sinceUnknownMs >= loopPolicy.cardAfterMin * policy.msPerMin
        && sinceCardMs >= loopPolicy.cardEveryH * policy.msPerHour;
      const line = `${rawId}: beat file unreadable since ${unknownSince}`;
      if (shouldAlert) {
        await emitAlert({ at: nowIso, loop: rawId, status: 'unknown', line });
      }
      nextEpisodes[rawId] = {
        ...ep,
        unknownSince,
        lastUnknownAlertAt: shouldAlert ? nowIso : ep.lastUnknownAlertAt,
      };
      stateChanged = true;
      verdicts.push({
        loop: rawId,
        status: 'unknown',
        ageMin: null,
        staleAfterMin: loopPolicy.staleAfterMin,
        lastBeatAt: null,
        lastOkAt: null,
        lastError: 'unreadable beat ledger',
        woke: false,
        alerted: shouldAlert,
        line,
      });
      continue;
    }

    const lastOkAt = beat?.lastOkAt ?? null;
    const lastError = beat?.err ?? null;
    const ageMs = elapsedSinceMs(lastOkAt, nowMs);
    const ageMin = Number.isFinite(ageMs) ? Math.max(0, Math.round((ageMs / policy.msPerMin) * 10) / 10) : null;
    const stale = ageMin === null || ageMin > loopPolicy.staleAfterMin;

    if (!stale) {
      const hadEpisode = Boolean(ep.staleSince || ep.unknownSince);
      if (hadEpisode) {
        delete nextEpisodes[rawId];
        stateChanged = true;
      }
      const status: WatchdogLoopStatus = hadEpisode ? 'recovered' : 'ok';
      const errSuffix = lastError ? ` (latest pass errored: ${lastError})` : '';
      const line = hadEpisode
        ? `${rawId}: recovered (ok beat ${ageMin}m ago)${errSuffix}`
        : `${rawId}: ok (${ageMin}m ago)${errSuffix}`;
      if (hadEpisode) {
        await emitAlert({ at: nowIso, loop: rawId, status: 'recovered', line });
      }
      verdicts.push({
        loop: rawId,
        status,
        ageMin,
        staleAfterMin: loopPolicy.staleAfterMin,
        lastBeatAt: beat?.at ?? null,
        lastOkAt,
        lastError,
        woke: false,
        alerted: hadEpisode,
        line,
      });
      continue;
    }

    const staleSince = ep.staleSince ?? nowIso;
    let woke = false;
    let wakeNote = '';
    if (opts.wake && elapsedSinceMs(ep.lastWakeAt, nowMs) >= loopPolicy.wakeEveryMin * policy.msPerMin) {
      woke = true;
      try {
        const res = await opts.wake(rawId, { ageMin, lastError });
        wakeNote = ` · wake ${res.ok ? 'ok' : 'failed'}${res.detail ? ` (${res.detail})` : ''}`;
      } catch (e) {
        wakeNote = ` · wake failed (${(e instanceof Error ? e.message : String(e)).slice(0, policy.maxErrLen)})`;
      }
    }

    const sinceStaleMs = elapsedSinceMs(staleSince, nowMs);
    const sinceAlertMs = elapsedSinceMs(ep.lastAlertAt, nowMs);
    const alerted = sinceStaleMs >= loopPolicy.cardAfterMin * policy.msPerMin
      && sinceAlertMs >= loopPolicy.cardEveryH * policy.msPerHour;
    const ageLabel = ageMin === null ? 'never beat ok' : `last ok ${ageMin}m ago (> ${loopPolicy.staleAfterMin}m)`;
    const errLabel = lastError ? ` · err=${lastError}` : '';
    const line = `${rawId}: dead-man tripped — ${ageLabel}${errLabel}${wakeNote}`;
    if (alerted) {
      await emitAlert({ at: nowIso, loop: rawId, status: 'stale', line, ...(lastError ? { err: lastError } : {}) });
    }
    nextEpisodes[rawId] = {
      staleSince,
      unknownSince: null,
      lastWakeAt: woke ? nowIso : ep.lastWakeAt,
      lastAlertAt: alerted ? nowIso : ep.lastAlertAt,
      lastUnknownAlertAt: null,
    };
    stateChanged = true;
    verdicts.push({
      loop: rawId,
      status: 'stale',
      ageMin,
      staleAfterMin: loopPolicy.staleAfterMin,
      lastBeatAt: beat?.at ?? null,
      lastOkAt,
      lastError,
      woke,
      alerted,
      line,
    });
  }

  if (stateChanged) {
    writeJsonAtomic(statePath, { episodes: nextEpisodes });
  }

  return {
    checkedAt: nowIso,
    stateRoot: opts.stateRoot,
    sharedDbUsed: false,
    loops: verdicts,
    alerts,
    summary: {
      ok: verdicts.filter((v) => v.status === 'ok').length,
      recovered: verdicts.filter((v) => v.status === 'recovered').length,
      stale: verdicts.filter((v) => v.status === 'stale').length,
      unknown: verdicts.filter((v) => v.status === 'unknown').length,
      notInstalled: verdicts.filter((v) => v.status === 'not-installed').length,
      woke: verdicts.filter((v) => v.woke).length,
      alerted: verdicts.filter((v) => v.alerted).length,
    },
  };
}
