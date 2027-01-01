// Pace tracking for multi-OS computer-use runs: median baseline, slow vs silent, external measurements, and selective continuation.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import officeFanoutPolicy from '../../../graphs/policies/office-fanout.yaml';

export type PaceAction = 'wait' | 'stop-side' | 'go-on-without-it';
export type PaceSideStatus = 'working' | 'slow' | 'does-not-answer' | 'done' | 'stopped' | 'left-out' | 'failed';

export interface PaceProbes {
  readonly macFreeMb?: () => number | null;
  readonly macLowMemoryMb?: number;
  readonly pcCpuLoadPct?: () => number | null;
  readonly diskFreePct?: () => number | null;
}

export interface MeasuredConditions {
  readonly reasons: readonly string[];
  readonly unmeasured: readonly string[];
  readonly summary: string;
}

export interface PaceSideInput {
  readonly id: string;
  readonly label: string;
  readonly stepKind: string;
  readonly needs?: string;
  readonly startedAt?: number;
}

export interface PaceSideView {
  readonly id: string;
  readonly label: string;
  readonly stepKind: string;
  readonly status: PaceSideStatus;
  readonly elapsedMs: number;
  readonly usualMs: number | null;
  readonly silenceMs: number;
  readonly comparedTo: 'median' | 'no earlier run to compare with' | 'could not read pace history';
  readonly line: string;
  readonly reasons: readonly string[];
  readonly unmeasured: readonly string[];
  readonly leftOutBy?: string;
}

export interface PaceButton {
  readonly action: PaceAction;
  readonly label: string;
}

export interface PaceCard {
  readonly sides: readonly PaceSideView[];
  readonly slowOrSilentIds: readonly string[];
  readonly needsAsk: boolean;
  readonly buttons: readonly PaceButton[];
  readonly unmeasured: readonly string[];
  readonly text: string;
}

const PACE_BUTTONS: readonly PaceButton[] = [
  { action: 'wait', label: 'Wait' },
  { action: 'stop-side', label: 'Stop this side' },
  { action: 'go-on-without-it', label: 'Go on without it' },
];

export function formatPaceDuration(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 1000) return `${safe} ms`;
  const totalSec = Math.round(safe / 1000);
  if (totalSec < 60) return `${totalSec} s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs === 0 ? `${mins} min` : `${mins} min ${secs} s`;
}

export function medianDurationMs(samples: readonly number[]): number | null {
  const valid = samples.filter(n => typeof n === 'number' && Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1 ? valid[mid]! : (valid[mid - 1]! + valid[mid]!) / 2;
}

interface PaceHistoryFile {
  readonly schema: 1;
  readonly durations: Record<string, number[]>;
}

export function readPaceHistory(historyPath: string): { ok: true; durations: Record<string, number[]> } | { ok: false; reason: string } {
  if (!existsSync(historyPath)) return { ok: true, durations: {} };
  try {
    const raw = JSON.parse(readFileSync(historyPath, 'utf8')) as Partial<PaceHistoryFile>;
    if (!raw || raw.schema !== 1 || !raw.durations || typeof raw.durations !== 'object' || Array.isArray(raw.durations)) {
      return { ok: false, reason: 'could not read pace history' };
    }
    const clean: Record<string, number[]> = {};
    for (const [kind, list] of Object.entries(raw.durations)) {
      if (!Array.isArray(list)) return { ok: false, reason: 'could not read pace history' };
      clean[kind] = list.filter(n => typeof n === 'number' && Number.isFinite(n) && n > 0);
    }
    return { ok: true, durations: clean };
  } catch {
    return { ok: false, reason: 'could not read pace history' };
  }
}

export function recordPaceDuration(historyPath: string, stepKind: string, durationMs: number): { ok: true } | { ok: false; reason: string } {
  if (!stepKind.trim() || !Number.isFinite(durationMs) || durationMs <= 0) {
    return { ok: false, reason: 'invalid pace duration' };
  }
  const existing = readPaceHistory(historyPath);
  if (!existing.ok) return existing;
  const prev = existing.durations[stepKind] ?? [];
  const next = [...prev, Math.round(durationMs)].slice(-officeFanoutPolicy.pace.maxSamplesPerKind);
  const payload: PaceHistoryFile = { schema: 1, durations: { ...existing.durations, [stepKind]: next } };
  try {
    mkdirSync(dirname(historyPath), { recursive: true });
    const tmp = `${historyPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    renameSync(tmp, historyPath);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'could not write pace history' };
  }
}

function readNumberProbe(fn?: () => number | null, max = Infinity): number | null {
  if (!fn) return null;
  try {
    const val = fn();
    return typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= max ? val : null;
  } catch {
    return null;
  }
}

export function measurePaceConditions(probes?: PaceProbes): MeasuredConditions {
  const reasons: string[] = [];
  const unmeasured: string[] = [];
  const macFree = readNumberProbe(probes?.macFreeMb);
  if (macFree === null) unmeasured.push('Mac memory');
  else if (macFree <= (probes?.macLowMemoryMb ?? officeFanoutPolicy.pace.macLowMemoryMb)) {
    reasons.push(`memory short on the Mac (${Math.round(macFree)} MB free)`);
  }
  const pcCpu = readNumberProbe(probes?.pcCpuLoadPct, 100);
  if (pcCpu === null) unmeasured.push('PC load');
  else if (pcCpu >= officeFanoutPolicy.pace.pcHighCpuPct) {
    reasons.push(`PC under full load (${Math.round(pcCpu)}%)`);
  }
  const diskFree = readNumberProbe(probes?.diskFreePct, 100);
  if (diskFree === null) unmeasured.push('disk space');
  else if (diskFree <= officeFanoutPolicy.pace.diskLowPct) {
    reasons.push(`disk nearly full (${Math.round(diskFree)}% free)`);
  }
  const parts: string[] = [];
  if (reasons.length) parts.push(reasons.join('; '));
  if (unmeasured.length) parts.push(`unmeasured: ${unmeasured.join(', ')}`);
  return { reasons, unmeasured, summary: parts.join('; ') || 'no external bottleneck measured' };
}

interface InternalSide {
  readonly id: string;
  readonly label: string;
  readonly stepKind: string;
  readonly needs?: string;
  readonly usualMs: number | null;
  readonly comparedTo: 'median' | 'no earlier run to compare with' | 'could not read pace history';
  readonly startedAt: number;
  lastPictureChangeAt: number;
  lastResponseAt: number;
  lastPictureHash?: string;
  terminal?: 'done' | 'stopped' | 'left-out' | 'failed';
  leftOutBy?: string;
}

export class PaceMonitor {
  private readonly sides = new Map<string, InternalSide>();
  private readonly askedSteps = new Set<string>();
  private readonly historyError: string | null;
  private readonly historyDurations: Record<string, number[]>;
  private readonly historyPath?: string;
  private readonly silentAfterMs: number;
  private readonly now: () => number;
  private readonly probes?: PaceProbes;

  constructor(opts: {
    readonly historyPath?: string;
    readonly silentAfterMs: number;
    readonly now?: () => number;
    readonly probes?: PaceProbes;
  }) {
    this.historyPath = opts.historyPath;
    this.silentAfterMs = opts.silentAfterMs;
    this.now = opts.now ?? (() => Date.now());
    this.probes = opts.probes;
    if (opts.historyPath) {
      const loaded = readPaceHistory(opts.historyPath);
      if (loaded.ok) {
        this.historyDurations = loaded.durations;
        this.historyError = null;
      } else {
        this.historyDurations = {};
        this.historyError = loaded.reason;
      }
    } else {
      this.historyDurations = {};
      this.historyError = null;
    }
  }

  addSide(input: PaceSideInput): void {
    const start = input.startedAt ?? this.now();
    const samples = this.historyDurations[input.stepKind] ?? [];
    const usualMs = this.historyError ? null : medianDurationMs(samples);
    const comparedTo = this.historyError ? 'could not read pace history'
      : usualMs === null ? 'no earlier run to compare with' : 'median';
    this.sides.set(input.id, {
      id: input.id,
      label: input.label,
      stepKind: input.stepKind,
      needs: input.needs,
      usualMs,
      comparedTo,
      startedAt: start,
      lastPictureChangeAt: start,
      lastResponseAt: start,
    });
  }

  recordPicture(sideId: string, hash: string, at?: number): void {
    const side = this.sides.get(sideId);
    if (!side || side.terminal) return;
    if (side.lastPictureHash !== hash) {
      side.lastPictureHash = hash;
      side.lastPictureChangeAt = at ?? this.now();
    }
  }

  recordResponse(sideId: string, at?: number): void {
    const side = this.sides.get(sideId);
    if (!side || side.terminal) return;
    side.lastResponseAt = at ?? this.now();
  }

  finishSide(sideId: string, status: 'done' | 'failed' | 'stopped' = 'done', recordDuration = status === 'done'): void {
    const side = this.sides.get(sideId);
    if (!side || side.terminal) return;
    side.terminal = status;
    if (recordDuration && this.historyPath) {
      const elapsed = this.now() - side.startedAt;
      if (elapsed > 0) recordPaceDuration(this.historyPath, side.stepKind, elapsed);
    }
  }

  isStoppedOrLeftOut(sideId: string): boolean {
    const t = this.sides.get(sideId)?.terminal;
    return t === 'stopped' || t === 'left-out';
  }

  chooseAction(sideId: string, action: PaceAction): { stoppedIds: string[]; leftOutIds: string[] } {
    const side = this.sides.get(sideId);
    if (!side) return { stoppedIds: [], leftOutIds: [] };
    this.askedSteps.add(`${side.id}:${side.stepKind}`);
    if (action === 'wait') return { stoppedIds: [], leftOutIds: [] };
    const stoppedIds: string[] = [];
    const leftOutIds: string[] = [];
    if (!side.terminal) {
      side.terminal = 'stopped';
      stoppedIds.push(side.id);
    }
    if (action === 'go-on-without-it') {
      for (const other of this.sides.values()) {
        if (!other.terminal && other.needs === side.id) {
          other.terminal = 'left-out';
          other.leftOutBy = side.label;
          leftOutIds.push(other.id);
        }
      }
    }
    return { stoppedIds, leftOutIds };
  }

  evaluate(nowMs = this.now()): PaceCard {
    const measured = measurePaceConditions(this.probes);
    const views: PaceSideView[] = [];
    const slowOrSilentIds: string[] = [];
    let needsAsk = false;
    for (const side of this.sides.values()) {
      const elapsedMs = Math.max(0, nowMs - side.startedAt);
      const lastActivity = Math.max(side.startedAt, side.lastPictureChangeAt, side.lastResponseAt);
      const silenceMs = Math.max(0, nowMs - lastActivity);
      let status: PaceSideStatus;
      let line: string;
      if (side.terminal === 'done') {
        status = 'done';
        line = `${side.label}: done (${formatPaceDuration(elapsedMs)})`;
      } else if (side.terminal === 'stopped') {
        status = 'stopped';
        line = `${side.label}: stopped`;
      } else if (side.terminal === 'left-out') {
        status = 'left-out';
        line = `${side.label}: left out (needs ${side.leftOutBy ?? 'skipped side'})`;
      } else if (side.terminal === 'failed') {
        status = 'failed';
        line = `${side.label}: failed`;
      } else if (silenceMs >= this.silentAfterMs) {
        status = 'does-not-answer';
        line = `${side.label} does not answer (${formatPaceDuration(silenceMs)} without picture change or response; ${measured.summary})`;
        slowOrSilentIds.push(side.id);
        if (!this.askedSteps.has(`${side.id}:${side.stepKind}`)) needsAsk = true;
      } else if (side.usualMs !== null && side.usualMs > 0 && elapsedMs >= 2 * side.usualMs) {
        status = 'slow';
        line = `${side.label} needs longer than usual (${formatPaceDuration(elapsedMs)} instead of ${formatPaceDuration(side.usualMs)}) — ${measured.summary}`;
        slowOrSilentIds.push(side.id);
        if (!this.askedSteps.has(`${side.id}:${side.stepKind}`)) needsAsk = true;
      } else {
        status = 'working';
        const cmp = side.usualMs !== null ? `usual ${formatPaceDuration(side.usualMs)}` : side.comparedTo;
        line = `${side.label}: working (${formatPaceDuration(elapsedMs)}; ${cmp})`;
      }
      views.push({
        id: side.id,
        label: side.label,
        stepKind: side.stepKind,
        status,
        elapsedMs,
        usualMs: side.usualMs,
        silenceMs,
        comparedTo: side.comparedTo,
        line,
        reasons: measured.reasons,
        unmeasured: measured.unmeasured,
        ...(side.leftOutBy ? { leftOutBy: side.leftOutBy } : {}),
      });
    }
    return {
      sides: views,
      slowOrSilentIds,
      needsAsk,
      buttons: PACE_BUTTONS,
      unmeasured: measured.unmeasured,
      text: views.map(v => v.line).join('\n'),
    };
  }
}
