import { redactAcpReasonText } from './errors.js';

export interface FailureBurstAlarm {
  backend: string;
  reason: string;
  count: number;
  windowMs: number;
  at: number;
}

interface BurstState {
  timestamps: number[];
  burstActive: boolean;
}

/**
 * Tracks failed ACP answers per (backend, redacted reason) over a sliding window.
 * Raises exactly one alarm when a burst reaches `threshold` failures within `windowMs`,
 * and resets only after the sliding window drops below `threshold`.
 */
export class FailureBurstDetector {
  private readonly states = new Map<string, BurstState>();
  private readonly windowMs: number;
  private readonly threshold: number;

  constructor(opts: { windowMs: number; threshold: number }) {
    this.windowMs = opts.windowMs;
    this.threshold = opts.threshold;
  }

  record(backend: string, rawReason: string, nowMs: number): FailureBurstAlarm | null {
    const reason = redactAcpReasonText(rawReason).slice(0, 200);
    const key = `${backend}\0${reason}`;
    let state = this.states.get(key);
    if (!state) {
      state = { timestamps: [], burstActive: false };
      this.states.set(key, state);
    }
    const cutoff = nowMs - this.windowMs;
    while (state.timestamps.length > 0 && state.timestamps[0]! < cutoff) {
      state.timestamps.shift();
    }
    state.timestamps.push(nowMs);
    if (state.timestamps.length < this.threshold) {
      state.burstActive = false;
      return null;
    }
    if (state.burstActive) return null;
    state.burstActive = true;
    return {
      backend,
      reason,
      count: state.timestamps.length,
      windowMs: this.windowMs,
      at: nowMs,
    };
  }

  clear(): void {
    this.states.clear();
  }
}
