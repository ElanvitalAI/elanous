// HAND-TURN-BOUNDARY-RESTART-STALL — pure helpers for aging hand TUIs from seat-control-relaunch events
// (execve keeps pid and ps etime) and batching desired-build migrations per min-interval.

export interface SeatRelaunchEvent {
  readonly seat?: string;
  readonly sessionId?: string;
  readonly pid?: number;
  readonly atMs: number;
  readonly eventId?: string;
  readonly outcome?: string;
}

export interface HandTuiAgeInput {
  readonly seat: string;
  readonly sessionId?: string | null;
  readonly pid?: number | null;
  readonly etimeMs?: number | null;
  readonly etime?: string | null;
  readonly relaunchEvents?: readonly SeatRelaunchEvent[];
  readonly nowMs: number;
  readonly policyMaxAgeMin: number;
}

export interface HandTuiAgeVerdict {
  readonly effectiveAgeMs: number | null;
  readonly ageSource: 'seat-control-relaunch' | 'ps-etime' | 'unknown';
  readonly lastRelaunchAtMs: number | null;
  readonly staleByAge: boolean;
  readonly freshRelaunch: boolean;
}

/** Parse `[[dd-]hh:]mm:ss` (ps etime) into milliseconds, or null when invalid/unreadable. */
export function parseEtimeMs(etime: string | null | undefined): number | null {
  if (typeof etime !== 'string') return null;
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/u.exec(etime.trim());
  if (!m) return null;
  const days = Number(m[1] ?? 0);
  const hours = Number(m[2] ?? 0);
  const mins = Number(m[3]);
  const secs = Number(m[4]);
  if (![days, hours, mins, secs].every(Number.isFinite)) return null;
  return (((days * 24 + hours) * 60 + mins) * 60 + secs) * 1_000;
}

function matchesHand(ev: SeatRelaunchEvent, seatUpper: string, sessionId?: string | null, pid?: number | null): boolean {
  if (ev.outcome !== 'success') return false;
  if (ev.seat && ev.seat.toUpperCase() !== seatUpper) return false;
  // A conflicting identity must not be rescued by a matching seat or pid.
  if (sessionId && ev.sessionId && ev.sessionId !== sessionId) return false;
  if (typeof pid === 'number' && pid > 0 && typeof ev.pid === 'number' && ev.pid !== pid) return false;
  return Boolean((sessionId && ev.sessionId === sessionId)
    || (typeof pid === 'number' && pid > 0 && ev.pid === pid));
}

/**
 * Age a hand TUI from its last `seat-control-relaunch` event when present (ignoring `ps etime`, which execve preserves).
 * Unknown age never becomes 0 or stale-by-age.
 */
export function ageHandTui(input: HandTuiAgeInput): HandTuiAgeVerdict {
  const seatUpper = input.seat.toUpperCase();
  let lastRelaunchAtMs: number | null = null;
  for (const ev of input.relaunchEvents ?? []) {
    if (!Number.isFinite(ev.atMs) || ev.atMs > input.nowMs) continue;
    if (!matchesHand(ev, seatUpper, input.sessionId, input.pid)) continue;
    if (lastRelaunchAtMs === null || ev.atMs > lastRelaunchAtMs) lastRelaunchAtMs = ev.atMs;
  }

  const rawEtimeMs = input.etimeMs !== undefined && input.etimeMs !== null
    ? input.etimeMs
    : parseEtimeMs(input.etime);

  let effectiveAgeMs: number | null = null;
  let ageSource: HandTuiAgeVerdict['ageSource'] = 'unknown';
  if (lastRelaunchAtMs !== null) {
    effectiveAgeMs = Math.max(0, input.nowMs - lastRelaunchAtMs);
    ageSource = 'seat-control-relaunch';
  } else if (rawEtimeMs !== null && Number.isFinite(rawEtimeMs) && rawEtimeMs >= 0) {
    effectiveAgeMs = rawEtimeMs;
    ageSource = 'ps-etime';
  }

  const validPolicy = Number.isFinite(input.policyMaxAgeMin) && input.policyMaxAgeMin >= 0;
  const maxAgeMs = validPolicy ? input.policyMaxAgeMin * 60_000 : null;
  const staleByAge = effectiveAgeMs !== null && maxAgeMs !== null && effectiveAgeMs > maxAgeMs;
  const freshRelaunch = ageSource === 'seat-control-relaunch' && effectiveAgeMs !== null && maxAgeMs !== null && effectiveAgeMs <= maxAgeMs;

  return { effectiveAgeMs, ageSource, lastRelaunchAtMs, staleByAge, freshRelaunch };
}

export interface MigrateMinIntervalCheck {
  readonly allowed: boolean;
  readonly remainingMs: number;
  readonly reason: 'ok' | 'min-interval';
}

/**
 * Enforce at most one migrate per hand per `minIntervalMin` window when desired build changes repeatedly.
 */
export function checkMigrateMinInterval(input: {
  readonly lastMigrateAtMs: number | null;
  readonly nowMs: number;
  readonly minIntervalMin: number;
}): MigrateMinIntervalCheck {
  if (!Number.isFinite(input.minIntervalMin) || input.minIntervalMin <= 0) {
    return { allowed: true, remainingMs: 0, reason: 'ok' };
  }
  const windowMs = input.minIntervalMin * 60_000;
  if (
    input.lastMigrateAtMs !== null
    && Number.isFinite(input.lastMigrateAtMs)
    && input.lastMigrateAtMs <= input.nowMs
    && input.nowMs - input.lastMigrateAtMs < windowMs
  ) {
    return {
      allowed: false,
      remainingMs: windowMs - (input.nowMs - input.lastMigrateAtMs),
      reason: 'min-interval',
    };
  }
  return { allowed: true, remainingMs: 0, reason: 'ok' };
}
