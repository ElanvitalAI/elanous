// HOST-SCHEDULE-INTERNAL — the registry tick's beat lives inside elanous (내부 문서 `HOST-SCHEDULE-INTERNAL`).
//
// S: every loop agent runs on `eln loop trigger tick`, driven by one crontab line (*/2). The nexus daemon (launchd KeepAlive)
//    only watched that line from outside (trigger-clock.ts · 5-min sweep).
// C: «crontab = the clock» means the host's schedule lives outside elanous: 75 crontab lines on the HQ on 12-01, each fenced
//    by hand, and a standby that promotes inherits none of them.
// A: flip it. The daemon beats the tick every `pulse.every_sec` (60) — it runs the tick schedule entry's own command (minus
//    `--if-stale`) unless a full pass beat less than `min_gap_sec` ago. The crontab line stays as the safety net with
//    `--if-stale crontab_if_stale_sec`: while the daemon beats it exits at once; once the daemon is gone it ticks.
//    External dependencies per host = launchd (daemon) ⊕ that one crontab line. Numbers: graphs/policies/trigger-clock.yaml `pulse:`.
//
// 세 얼굴: 관측 = the `trigger-tick` beat (written by every full pass, whoever started it) ⊕ `[nexus] trigger-pulse` line on a
//          failed spawn / 판단 근거 = the pulse block of trigger-clock.yaml / 수복과 인계 = the crontab safety net ticks when the
//          daemon stops; trigger-clock still wakes and cards the owner when both stop.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { triggerClockPolicyPath } from './trigger-clock.js';

export interface TriggerPulsePolicy { readonly everySec: number; readonly minGapSec: number; readonly crontabIfStaleSec: number }

/** Pure: the trigger-clock pack text → its `pulse:` block. Throws on a missing / non-positive key. */
export function parseTriggerPulsePolicy(text: string): TriggerPulsePolicy {
  const y = (parse(text) ?? {}) as { version?: unknown; pulse?: Record<string, unknown> };
  if (y.version !== 1) throw new Error('trigger-pulse policy: version must be 1');
  const num = (k: string): number => {
    const v = y.pulse?.[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`trigger-pulse policy: pulse.${k} must be a positive number`);
    return v;
  };
  const p = { everySec: num('every_sec'), minGapSec: num('min_gap_sec'), crontabIfStaleSec: num('crontab_if_stale_sec') };
  if (p.minGapSec >= p.everySec) throw new Error('trigger-pulse policy: pulse.min_gap_sec must be below every_sec');
  if (p.crontabIfStaleSec <= p.everySec) throw new Error('trigger-pulse policy: pulse.crontab_if_stale_sec must exceed every_sec (else cron and the daemon both tick)');
  return p;
}

export function loadTriggerPulsePolicy(path = triggerClockPolicyPath()): TriggerPulsePolicy {
  return parseTriggerPulsePolicy(readFileSync(path, 'utf8'));
}

/** Pure: should a tick that asked for `--if-stale <sec>` run? A tick that never beat (null) or an unreadable ledger runs. */
export function tickIsStale(lastBeatAt: string | null | undefined, now: Date, ifStaleSec: number): boolean {
  if (!lastBeatAt) return true;
  const t = Date.parse(lastBeatAt);
  return !Number.isFinite(t) || now.getTime() - t >= ifStaleSec * 1000;
}

export type PulseDecision = 'not-installed' | 'in-flight' | 'fresh' | 'run';

/** Pure: one daemon beat. */
export function pulseDecision(o: { installed: boolean; inFlight: boolean; lastBeatAt: string | null | undefined; now: Date; minGapSec: number }): PulseDecision {
  if (!o.installed) return 'not-installed';
  if (o.inFlight) return 'in-flight';
  return tickIsStale(o.lastBeatAt, o.now, o.minGapSec) ? 'run' : 'fresh';
}

/** Pure: the schedule entry's command as the daemon runs it — the crontab-only `--if-stale N` is dropped. */
export function pulseCommand(entryCommand: string): string {
  return entryCommand.replace(/\s--if-stale(?:\s+|=)\d+(?=\s|$)/u, '');
}

/** The last full-pass `trigger-tick` beat's start time (fall back to `at` when `last` is absent or non-ISO).
 *  Using the max start time stops an ancient slow tick finishing late from making `--if-stale` skip fresh ticks
 *  and stalling overdue `retry-wait` rows (LOOP-RETRY-WAIT-STUCK). */
export function lastTriggerTickBeat(stateRoot: string): string | null | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const hb = require('../kit/heartbeat/index.js') as typeof import('../kit/heartbeat/index.js');
    const beats = hb.readBeats(hb.beatLedgerPath(stateRoot)).filter(b => b.name === 'trigger-tick' && b.kind !== 'loop-signal');
    if (!beats.length) return null;
    let bestIso: string | null = null;
    let bestMs = -Infinity;
    for (const b of beats) {
      const lastMs = b.last ? Date.parse(b.last) : Number.NaN;
      const atMs = Date.parse(b.at);
      const iso = Number.isFinite(lastMs) ? b.last! : b.at;
      const ms = Number.isFinite(lastMs) ? lastMs : atMs;
      if (Number.isFinite(ms) && ms >= bestMs) { bestMs = ms; bestIso = iso; }
    }
    return bestIso ?? beats[beats.length - 1]!.at;
  } catch { return undefined; }
}

/**
 * The daemon side (src/nexus/index.ts · one interval of `pulse.every_sec`). Finds the tick's schedule entry (installed and
 * enabled on this host — a host without it is never ticked by the daemon either), and runs its command when due.
 */
export function startTriggerPulse(o: {
  stateRoot: () => string;
  schedules: () => ReadonlyArray<{ enabled: number | boolean; command: string | null; raw: string | null }>;
  spawn(command: string): Promise<{ code: number; error?: string }>;
  log?: (line: string) => void;
  policy?: TriggerPulsePolicy;
  /** The listener that signs a cell on its record, and where it says that it is off. */
  judge?: { enabled(root: string): boolean; startWorker(root: string, role: 'listen'): import('node:worker_threads').Worker; say(state: 'on' | 'off', why: string): void };
}): { stop(): void; beat(): Promise<PulseDecision> } {
  const policy = o.policy ?? loadTriggerPulsePolicy();
  let listener: import('node:worker_threads').Worker | undefined;
  const endListener = () => { const ending = listener; listener = undefined; void ending?.terminate(); };
  let sayJudge: ((state: 'on' | 'off', why: string) => void) | undefined;
  let inFlight = false;
  // JUDGE-LISTENER-KNOWS-ITS-CLOCK — the listener follows the command of the clock line; the beat below still follows its mark.
  const judgeListener = async (mark: string): Promise<void> => {
    const { sayChanges, ticksRegistryOf } = await import('../kit/judge-queue/presence.js');
    const say = sayJudge ??= sayChanges(o.judge?.say ?? (await import('../debug/log.js').then(({ debug }) => (state: 'on' | 'off', why: string) => debug.log('judge-flow', state, { why }))));
    const root = o.stateRoot();
    const off = (why: string) => { endListener(); say('off', why); };
    if (!o.schedules().some(row => ticksRegistryOf(row, root, mark))) return off('no enabled schedule line ticks the triggers of this instance');
    const { enabled, startWorker } = o.judge ?? await import('../kit/judge-queue/resident.js');
    if (!enabled(root)) return off('the judge is not live on this instance');
    if (listener) return;
    const started = listener = startWorker(root, 'listen');
    started.once('exit', () => { if (listener === started) { listener = undefined; sayJudge?.('off', 'the listener ended; the next beat starts it again'); } });
    say('on', 'the listener runs and asks for the headquarters lease');
  };
  const beat = async (): Promise<PulseDecision> => {
    const { TRIGGER_TICK_MARKER } = await import('./trigger-cli.js');
    const entry = o.schedules().find(j => !!j.enabled && `${j.command ?? ''} ${j.raw ?? ''}`.includes(TRIGGER_TICK_MARKER)) ?? null;
    try { await judgeListener(TRIGGER_TICK_MARKER); } catch (e) { sayJudge?.('off', `the start failed: ${String(e).slice(0, 160)}`); o.log?.('[judge-flow] ' + String(e)); }
    const decision = pulseDecision({ installed: entry !== null, inFlight, lastBeatAt: lastTriggerTickBeat(o.stateRoot()), now: new Date(), minGapSec: policy.minGapSec });
    if (decision !== 'run') return decision;
    const raw = (entry!.command ?? '').includes(TRIGGER_TICK_MARKER) ? entry!.command! : (entry!.raw ?? '').replace(/^\s*\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+/u, '');
    inFlight = true;
    try {
      const r = await o.spawn(pulseCommand(raw));
      if (r.code !== 0) o.log?.(`[nexus] trigger-pulse tick rc=${r.code}${r.error ? ` ${r.error.slice(0, 120)}` : ''}`);
    } finally { inFlight = false; }
    return decision;
  };
  const timer = setInterval(() => { void beat().catch(() => { /* fail-open: the crontab safety net ticks */ }); }, policy.everySec * 1000);
  if (typeof (timer as { unref?: () => void }).unref === 'function') (timer as { unref: () => void }).unref();
  return { stop: () => { clearInterval(timer); endListener(); }, beat };
}

/** The beat of the running daemon, on this instance's own schedule. The daemon calls it whether or not it has workflows. */
export async function startDaemonBeat(judge?: Parameters<typeof startTriggerPulse>[0]['judge']): Promise<ReturnType<typeof startTriggerPulse>> {
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  const { listSchedules, openSchedulesDb } = await import('../domains/schedule-registry.js');
  const { defaultSpawnJob } = await import('../domains/schedule-runner.js');
  const db = openSchedulesDb();
  return startTriggerPulse({ stateRoot: effectiveInstanceRoot, schedules: () => listSchedules(db), spawn: defaultSpawnJob, log: line => console.log(line), ...(judge ? { judge } : {}) });
}
