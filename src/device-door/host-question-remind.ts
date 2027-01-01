// HOST-QUESTION-REMINDS-THEN-SECOND-PERSON — Reminds the host when a question waits, then escalates to a second person.
// An answer at any time (before remind, between remind and escalation, or with queued work pending) stops all of this at once.
import type { Device } from './device-list.js';
import type { MakeDoorRule } from './door-rules.js';
import { guestQuestionVisible } from './guest-question.js';
import { answerable, stampOf, type RawAsk } from './what-it-sees.js';

export const REMIND_AFTER_MS = 30_000; // not-policy: remind the host after half a minute
export const ESCALATE_AFTER_MS = 60_000; // not-policy: escalate to a second person after one minute
const ANSWERED_KEPT = 200; // not-policy: bounded recent answered stamps

export type FollowUpStage = 'waiting' | 'reminded' | 'escalated' | 'cancelled';

interface TrackedAsk {
  ask: RawAsk;
  stamp: string;
  firstSeenAt: number;
  stage: FollowUpStage;
  remindedDeviceId?: string;
  epoch: number;
  queuedCancels: Set<() => void>;
}

export interface HostQuestionRemindOptions {
  readonly now?: () => number;
  readonly remindAfterMs?: number;
  readonly escalateAfterMs?: number;
  readonly schedule?: (fn: () => void) => () => void;
  readonly sendRemind: (ask: RawAsk, device: Device) => boolean | void;
  readonly sendEscalate: (ask: RawAsk, device: Device) => boolean | void;
}

const defaultSchedule = (fn: () => void): (() => void) => {
  let active = true;
  queueMicrotask(() => { if (active) fn(); });
  return () => { active = false; };
};

export function createHostQuestionRemind(o: HostQuestionRemindOptions) {
  const now = o.now ?? Date.now;
  const remindAfterMs = o.remindAfterMs ?? REMIND_AFTER_MS;
  const escalateAfterMs = o.escalateAfterMs ?? ESCALATE_AFTER_MS;
  const schedule = o.schedule ?? defaultSchedule;
  const open = new Map<string, TrackedAsk>();
  const answered = new Map<string, string>();

  const rememberAnswered = (key: string, stamp: string): void => {
    answered.delete(key);
    answered.set(key, stamp);
    if (answered.size > ANSWERED_KEPT) answered.delete(answered.keys().next().value!);
  };

  /** Cancel all pending reminders, second-person follow-ups, and queued work for one question at once. */
  const cancel = (key: string): boolean => {
    const entry = open.get(key);
    if (!entry) return false;
    entry.stage = 'cancelled';
    entry.epoch += 1;
    for (const stop of entry.queuedCancels) stop();
    entry.queuedCancels.clear();
    open.delete(key);
    rememberAnswered(key, entry.stamp);
    return true;
  };

  /** Cancel all tracked questions and any queued follow-ups. */
  const cancelAll = (): void => {
    for (const key of [...open.keys()]) cancel(key);
  };

  const enqueue = (entry: TrackedAsk, fn: () => void): void => {
    const expectedEpoch = entry.epoch;
    let stop: (() => void) | undefined;
    stop = schedule(() => {
      if (stop) entry.queuedCancels.delete(stop);
      if (entry.stage === 'cancelled' || entry.epoch !== expectedEpoch || open.get(entry.ask.key) !== entry) return;
      fn();
    });
    if (entry.stage !== 'cancelled' && entry.epoch === expectedEpoch) {
      entry.queuedCancels.add(stop);
    } else {
      stop();
    }
  };

  /** Reconcile the current open questions; any question that disappeared was answered or closed and stops at once. */
  const sync = (asks: readonly RawAsk[], nowMs = now()): void => {
    if (!Number.isFinite(nowMs)) return;
    const active = new Set(asks.map((a) => a.key));
    for (const key of [...open.keys()]) {
      if (!active.has(key)) cancel(key);
    }
    for (const ask of asks) {
      const stamp = stampOf(ask);
      if (answered.get(ask.key) === stamp) continue;
      const existing = open.get(ask.key);
      if (existing) {
        if (existing.stamp !== stamp) {
          for (const stop of existing.queuedCancels) stop();
          existing.queuedCancels.clear();
          existing.ask = ask;
          existing.stamp = stamp;
          existing.firstSeenAt = nowMs;
          existing.stage = 'waiting';
          existing.remindedDeviceId = undefined;
          existing.epoch += 1;
        } else {
          existing.ask = ask;
        }
      } else {
        open.set(ask.key, {
          ask,
          stamp,
          firstSeenAt: nowMs,
          stage: 'waiting',
          epoch: 0,
          queuedCancels: new Set(),
        });
      }
    }
  };

  /** Advance timers for open questions and queue at most one remind or second-person escalation per step. */
  const step = (nowMs = now(), devices: readonly Device[] = []): void => {
    if (!Number.isFinite(nowMs)) return;
    for (const entry of [...open.values()]) {
      if (entry.stage === 'cancelled') continue;
      const elapsed = nowMs - entry.firstSeenAt;
      const eligible = devices.filter((d) => answerable(entry.ask, d) && guestQuestionVisible(entry.ask, d));
      if (!eligible.length) continue;

      if (entry.stage === 'waiting' && elapsed >= remindAfterMs) {
        const target = eligible[0]!;
        entry.stage = 'reminded';
        entry.remindedDeviceId = target.id;
        enqueue(entry, () => { o.sendRemind(entry.ask, target); });
      } else if (entry.stage === 'reminded' && elapsed >= escalateAfterMs) {
        const second = eligible.find((d) => d.id !== entry.remindedDeviceId) ?? eligible[0]!;
        entry.stage = 'escalated';
        enqueue(entry, () => { o.sendEscalate(entry.ask, second); });
      }
    }
  };

  const stateOf = (key: string): FollowUpStage | 'idle' => open.get(key)?.stage ?? 'idle';
  const pendingCount = (key?: string): number => key ? (open.get(key)?.queuedCancels.size ?? 0) : [...open.values()].reduce((n, e) => n + e.queuedCancels.size, 0);

  return { sync, step, cancel, cancelAll, stateOf, pendingCount };
}

/** The door rule for host-question reminders and second-person escalation: stops at once when answered. */
export const hostQuestionRemind: MakeDoorRule = (house) => {
  const tracker = createHostQuestionRemind({
    now: house.now,
    sendRemind: (ask, device) => house.tell(device.id, { k: 'remind', i: ask.key, title: ask.title }),
    sendEscalate: (ask, device) => house.tell(device.id, { k: 'escalate', i: ask.key, title: ask.title }),
  });
  return {
    looked: ({ asks }) => { tracker.sync(asks, house.now()); },
    ticked: () => { tracker.step(house.now(), house.here()); },
    answered: (key) => { tracker.cancel(key); },
  };
};
