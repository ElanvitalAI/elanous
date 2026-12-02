/**
 * CAPSULE-C3-MAIL-ADAPTER — one owner for seat mail (내부 문서 `TURN-CAPSULE-EVENTS` §3.4 ③3 · D9 · D10 · L7).
 *
 * Seat mail reaches a turn by several paths: the per-message notice watcher (1a), the seat plan's absorb (mail → plan
 * item notice), the idle mail wake (1b) and herdr typing (1c, already off for runtime=eln). Without a shared owner the
 * same msgId can open two turns (D9 · #87012). Here a msgId is claimed by exactly one path; any other path that sees it
 * is a duplicate, and an answered msgId never opens a turn again in this process.
 *
 * Failures back off per path (D10): a failed turn parks its mail until the path's back-off time; after
 * {@link MAIL_CIRCUIT_AFTER} failed turns in a row the path's circuit opens and new mail waits too (no turn every 15s
 * against a dead provider). A cancelled or stopped turn is not a failure (contract v1.1): its mail is due again at once (it still spends one attempt: at most one re-injection).
 * A ledger read error (database is locked) is retried soon with its own short back-off, not after a whole poll period.
 *
 * Pure module: no ledger, no queue, no timers. The watcher and the plan share it.
 */
import { retryBackoffMs } from './retry-backoff.js';
import { emitTurnLife } from '../../debug/turn-life.js';
import type { TurnEvent, TurnEventBus, TurnEventOutcome } from '../../turn-capsule/contract.js';

export type MailPath = 'notice' | 'plan' | 'mail-wake' | 'herdr';

/** Turns one msgId may take before it is given up (left unseen for A217 overdue / ACK-SLA). Source: #38483 «one retry». */
export const MAIL_TURN_ATTEMPTS = 2;
/** Failed turns in a row from one path that open its circuit. Source: design L7 «requeue ≤ 2 per source». */
export const MAIL_CIRCUIT_AFTER = 2;
/** First failure back-off = one watch period (DEFAULT_SEAT_MAIL_POLL_MS); doubles per failure up to the cap. */
export const MAIL_BACKOFF_BASE_MS = 15_000;
/** Longest a path waits after failures. Source: #38219 REVIEW-2 ① back-off 15s × 2^4. */
export const MAIL_BACKOFF_MAX_MS = 240_000;
/** Ledger read retry after a read error: 1s, doubling, never beyond the watch period. */
export const MAIL_READ_RETRY_BASE_MS = 1_000;

export interface MailClaim {
  /** This path owns these now: it may open a turn for them. */
  readonly granted: readonly number[];
  /** Owned by another path, or already answered: never a second turn. */
  readonly duplicate: readonly number[];
  /** Waiting for this path's back-off (parked after a failure, or the circuit is open). */
  readonly waiting: readonly number[];
}

export interface MailSettle {
  /** Answered: record «seen». */
  readonly seen: readonly number[];
  /** Back to waiting; due again at `retryAt` (cancelled · stopped = now). */
  readonly retry: readonly number[];
  /** Out of attempts: left unseen, loudly. */
  readonly gaveUp: readonly number[];
  readonly retryAt: number;
}

/**
 * OP-FIRST-CLASS-DECISION-LANE (대표 12-02 «08:00 인증 실패 뒤 보류 · 사람 입력 전까지 재개 안 됨») — a failed turn (auth · provider ·
 * transport: a cause outside the mail) spends no attempt of these msgIds: they stay parked on the path's back-off (≤ 240 s) and are
 * offered again until a turn answers them. Cancel / stop still spend one attempt (the person's own choice).
 */
export interface MailSettleOptions { readonly keepOnFailure?: ReadonlySet<number> }

export interface SeatMailAdapter {
  /** `bypassCircuit` (OP-FIRST-CLASS-DECISION-LANE): new first-class mail is tried even while the path's circuit is open. */
  claim(path: MailPath, msgIds: readonly number[], opts?: { readonly bypassCircuit?: ReadonlySet<number> }): MailClaim;
  /** The turn that carried these msgIds ended. Only the owning path's ids are settled. */
  settle(path: MailPath, msgIds: readonly number[], outcome: TurnEventOutcome, opts?: MailSettleOptions): MailSettle;
  /** The path dropped these before any turn (queue cancel · ledger trim): the claim is released, no attempt counted. */
  release(path: MailPath, msgIds: readonly number[]): void;
  /** Parked mail of this path whose back-off is over — the path offers it again (claim re-grants it). */
  due(path: MailPath): readonly number[];
  /** The path's ledger read failed: how long until the next read (short, doubling, ≤ the poll period). */
  readFailed(path: MailPath): number;
  readOk(path: MailPath): void;
  owner(msgId: number): MailPath | 'done' | null;
  circuitOpen(path: MailPath): boolean;
}

export interface SeatMailAdapterDeps {
  readonly now?: () => number;
  readonly pollMs?: number;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  /** OBSERVE-TURN-LIFE — `turn-life:mail-deduped` · `:mail-backoff` · `:mail-read-retry` (default emitTurnLife · fail-open). */
  readonly turnLifeLog?: (event: string, data: Record<string, unknown>) => void;
}

type Owned = { path: MailPath; attempts: number; parkedUntil: number | null };
type PathState = { failures: number; notBefore: number; readFailures: number };

export function createSeatMailAdapter(deps: SeatMailAdapterDeps = {}): SeatMailAdapter {
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? MAIL_BACKOFF_BASE_MS;
  const log = deps.log ?? (() => {});
  const turnLife = (event: string, data: Record<string, unknown>): void => {
    try { (deps.turnLifeLog ?? emitTurnLife)(event, data); } catch { /* observability is fail-open */ }
  };
  const owned = new Map<number, Owned>();
  const done = new Set<number>();
  const paths = new Map<MailPath, PathState>();
  const pathOf = (path: MailPath): PathState => {
    let state = paths.get(path);
    if (!state) { state = { failures: 0, notBefore: 0, readFailures: 0 }; paths.set(path, state); }
    return state;
  };
  const circuitOpen = (path: MailPath): boolean => {
    const state = pathOf(path);
    return state.failures >= MAIL_CIRCUIT_AFTER && now() < state.notBefore;
  };

  return {
    claim(path, msgIds, opts) {
      const granted: number[] = [];
      const duplicate: number[] = [];
      const waiting: number[] = [];
      for (const id of new Set(msgIds)) {
        const held = owned.get(id);
        if (done.has(id) || (held && held.path !== path)) {
          duplicate.push(id);
          continue;
        }
        if (held && held.parkedUntil !== null && now() < held.parkedUntil) { waiting.push(id); continue; }
        if (!held && circuitOpen(path) && opts?.bypassCircuit?.has(id) !== true) { waiting.push(id); continue; }
        if (held) held.parkedUntil = null;
        else owned.set(id, { path, attempts: 0, parkedUntil: null });
        granted.push(id);
      }
      for (const id of duplicate) turnLife('turn-life:mail-deduped', { eventId: `mail:${id}`, msgId: id, path, owner: done.has(id) ? 'done' : owned.get(id)?.path ?? null });
      if (duplicate.length > 0) log('mail-adapter-duplicate', { path, msgIds: duplicate, owners: duplicate.map((id) => (done.has(id) ? 'done' : owned.get(id)?.path)) });
      if (waiting.length > 0) log('mail-adapter-waiting', { path, msgIds: waiting, circuitOpen: circuitOpen(path), notBefore: pathOf(path).notBefore });
      return { granted, duplicate, waiting };
    },
    settle(path, msgIds, outcome, opts) {
      const state = pathOf(path);
      const mine = [...new Set(msgIds)].filter((id) => owned.get(id)?.path === path);
      const seen: number[] = [];
      const retry: number[] = [];
      const gaveUp: number[] = [];
      let retryAt = now();
      if (outcome === 'responded') {
        state.failures = 0;
        state.notBefore = 0;
        for (const id of mine) { owned.delete(id); done.add(id); seen.push(id); }
        return { seen, retry, gaveUp, retryAt };
      }
      if (outcome === 'failed') {
        state.failures += 1;
        retryAt = now() + retryBackoffMs(state.failures, pollMs, MAIL_BACKOFF_MAX_MS);
        state.notBefore = retryAt;
      }
      for (const id of mine) {
        const held = owned.get(id)!;
        // SEAT-MAIL-COALESCE-NOTICE — every unanswered turn spends an attempt (failed · cancelled · stopped): a mail is
        // re-injected at most once (11-23 live: #135347 re-injected 7 turns in a row). Cancel/stop still skip the back-off.
        const keep = outcome === 'failed' && opts?.keepOnFailure?.has(id) === true;
        if (!keep) held.attempts += 1;
        if (!keep && held.attempts >= MAIL_TURN_ATTEMPTS) {
          owned.delete(id);
          done.add(id); // given up for this process: no path offers it again; the ledger keeps it unseen
          gaveUp.push(id);
          continue;
        }
        held.parkedUntil = retryAt;
        retry.push(id);
      }
      turnLife('turn-life:mail-backoff', { path, outcome, eventIds: mine.map((id) => `mail:${id}`), retry, gaveUp,
        failures: state.failures, retryAt, circuitOpen: circuitOpen(path) });
      log('mail-adapter-settle', { path, outcome, retry, gaveUp, failures: state.failures, retryAt, circuitOpen: circuitOpen(path) });
      return { seen, retry, gaveUp, retryAt };
    },
    release(path, msgIds) {
      for (const id of msgIds) if (owned.get(id)?.path === path) owned.delete(id);
    },
    due(path) {
      const at = now();
      return [...owned].filter(([, held]) => held.path === path && held.parkedUntil !== null && at >= held.parkedUntil).map(([id]) => id);
    },
    readFailed(path) {
      const state = pathOf(path);
      state.readFailures += 1;
      const inMs = retryBackoffMs(state.readFailures, MAIL_READ_RETRY_BASE_MS, pollMs);
      turnLife('turn-life:mail-read-retry', { path, readFailures: state.readFailures, inMs });
      return inMs;
    },
    readOk(path) { pathOf(path).readFailures = 0; },
    owner: (msgId) => (done.has(msgId) ? 'done' : owned.get(msgId)?.path ?? null),
    circuitOpen,
  };
}

/** A seat mail as a bus event (CAPSULE-C1 bus): one dedupe key per msgId, whichever path saw it. */
export function mailTurnEvent(input: { msgId: number; text: string; arrivedAt: number; urgent: boolean }): TurnEvent {
  return { id: `mail-${input.msgId}`, source: input.urgent ? 'urgent-mail' : 'mail', dedupeKey: `mail:${input.msgId}`,
    arrivedAt: input.arrivedAt, text: input.text };
}

/**
 * INBOX-1E-A — the bus leg of seat mail: arrival → publish · the turn that carries the msgIds → take · turn end → ack.
 * The queue's deliveryOrder stays the only ordering path: the bus never decides which mail runs first.
 */
export interface SeatMailBusBridge {
  /** Arrival → one bus event per kept mail (dedupeKey mail:<msgId>); a repeat arrival is ignored by the bus. */
  arrive(input: { msgId: number; text: string; urgent: boolean }): void;
  /** The seat turn carrying these msgIds started: its events are taken (bus receipt turn-life:event-dequeued); the rest wait on. */
  turnStarted(msgIds: readonly number[]): void;
  /** The turn ended: the taken events are acknowledged — failed → bus back-off · cancelled/stopped → due at once. */
  turnEnded(outcome: TurnEventOutcome): void;
}

/** INBOX-1E-A — CAPSULE-C1: seat mail rides the turn-event bus end to end (arrival → enqueue → take → settle). */
export function createSeatMailBusBridge(deps: {
  bus: Pick<TurnEventBus, 'publish' | 'take' | 'ack'>;
  now?: () => number;
}): SeatMailBusBridge {
  const now = deps.now ?? Date.now;
  let inflight: string[] = [];
  const msgIdOf = (event: TurnEvent): number | null => {
    const match = /^mail-(\d+)$/.exec(event.id);
    return match ? Number(match[1]) : null;
  };
  return {
    arrive(input) {
      deps.bus.publish(mailTurnEvent({ msgId: input.msgId, text: input.text, urgent: input.urgent, arrivedAt: now() }));
    },
    turnStarted(msgIds) {
      if (inflight.length > 0) { deps.bus.ack(inflight, 'cancelled'); inflight = []; } // a turn that never ended: hand its events back at once
      if (msgIds.length === 0) return;
      const wanted = new Set(msgIds);
      for (const event of deps.bus.take(1024)) {
        const msgId = msgIdOf(event);
        if (msgId !== null && wanted.has(msgId)) inflight.push(event.id); // this turn's mail: taken, one receipt per event
        else deps.bus.ack([event.id], 'cancelled'); // another turn's mail or another source: back to the bus, not judged here
      }
    },
    turnEnded(outcome) {
      if (inflight.length === 0) return;
      deps.bus.ack(inflight, outcome);
      inflight = [];
    },
  };
}
