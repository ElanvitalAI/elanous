// HAND-CONTRACT-SPEC (내부 문서 `HAND-CONTRACT` §1d) — provider-independent hand
// event contract and single-turn lifecycle validator. Zero provider-name branching.
import Ajv2020 from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';

// Read at load (not a JSON module import): graphs/ sits outside the src type roots.
const eventSchema = JSON.parse(readFileSync(new URL('../../../graphs/hands/hand-event.schema.json', import.meta.url), 'utf8')) as Record<string, unknown>;

/** Closed set of hand contract event kinds (HAND-CONTRACT.md §1d). */
export const HAND_EVENT_TYPES = [
  'session.updated',
  'turn.started',
  'message.delta',
  'tool.updated',
  'command.output',
  'request.opened',
  'request.resolved',
  'plan.updated',
  'usage.updated',
  'turn.terminal',
] as const;

export type HandEventType = typeof HAND_EVENT_TYPES[number];

/** Closed set of turn.terminal status values. */
export const HAND_TERMINAL_STATUSES = [
  'completed',
  'interrupted',
  'cancelled',
  'failed',
] as const;

export type HandTerminalStatus = typeof HAND_TERMINAL_STATUSES[number];

/** Closed set of turn.terminal disposition values (reusable session vs broken session). */
export const HAND_TERMINAL_DISPOSITIONS = [
  'reusable',
  'broken',
] as const;

export type HandTerminalDisposition = typeof HAND_TERMINAL_DISPOSITIONS[number];

/** Closed set of structured failure classes when turn.terminal.status === 'failed'. */
export const HAND_FAILURE_CLASSES = [
  'usage_limit',
  'gatekeeper',
  'auth',
  'protocol',
  'crash',
  'timeout',
  'policy',
] as const;

export type HandFailureClass = typeof HAND_FAILURE_CLASSES[number];

export interface HandFailure {
  readonly class: HandFailureClass;
  readonly message?: string;
  readonly resetAt?: string;
  readonly pool?: string;
}

export interface HandTerminalEvent {
  readonly type: 'turn.terminal';
  readonly status: HandTerminalStatus;
  readonly disposition: HandTerminalDisposition;
  readonly failure?: HandFailure;
  readonly [key: string]: unknown;
}

export interface HandEvent {
  readonly type: HandEventType;
  readonly [key: string]: unknown;
}

export type HandCheckResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

const EVENT_TYPE_SET: ReadonlySet<string> = new Set(HAND_EVENT_TYPES);
const STATUS_SET: ReadonlySet<string> = new Set(HAND_TERMINAL_STATUSES);
const DISPOSITION_SET: ReadonlySet<string> = new Set(HAND_TERMINAL_DISPOSITIONS);
const FAILURE_CLASS_SET: ReadonlySet<string> = new Set(HAND_FAILURE_CLASSES);

const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateEventSchema = ajv.compile(eventSchema);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Strict ISO-8601 timestamp check (valid format and real calendar date/time). */
export function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_TIMESTAMP_RE.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

/** Validate one hand contract event against graphs/hands/hand-event.schema.json and semantic rules. */
export function validateHandEvent(value: unknown): asserts value is HandEvent {
  if (!isRecord(value) || typeof value.type !== 'string' || !EVENT_TYPE_SET.has(value.type)) {
    throw new Error('event.type: unknown or missing');
  }
  if (value.type === 'turn.terminal') {
    if (typeof value.status !== 'string' || !STATUS_SET.has(value.status)) {
      throw new Error('terminal.status: invalid');
    }
    if (typeof value.disposition !== 'string' || !DISPOSITION_SET.has(value.disposition)) {
      throw new Error('terminal.disposition: invalid');
    }
    if (value.status === 'failed') {
      if (!isRecord(value.failure) || typeof value.failure.class !== 'string' || !FAILURE_CLASS_SET.has(value.failure.class)) {
        throw new Error('terminal.failure.class: required for failed');
      }
      if (value.failure.class === 'usage_limit') {
        if (!isIsoTimestamp(value.failure.resetAt)) {
          throw new Error('terminal.failure.resetAt: required ISO timestamp for usage_limit');
        }
      } else if (value.failure.resetAt !== undefined && !isIsoTimestamp(value.failure.resetAt)) {
        throw new Error('terminal.failure.resetAt: invalid ISO timestamp');
      }
    } else if (value.failure !== undefined) {
      throw new Error('terminal.failure: only valid for failed');
    }
  }
  if (!validateEventSchema(value)) {
    const detail = (validateEventSchema.errors ?? []).map((e) => `${e.instancePath || 'event'} ${e.message}`).join('; ');
    throw new Error(`event.schema: ${detail}`);
  }
}

/** Validate a complete single-turn event stream including lifecycle ordering. */
export function validateHandTurn(events: unknown): asserts events is HandEvent[] {
  if (!Array.isArray(events) || events.length === 0) {
    throw new Error('turn: empty stream');
  }
  let started = false;
  let terminal = false;
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    validateHandEvent(event);
    if (terminal) {
      throw new Error(`turn[${i}]: event after terminal`);
    }
    if (event.type === 'turn.started') {
      if (started) {
        throw new Error(`turn[${i}]: duplicate start`);
      }
      started = true;
    } else if (event.type === 'session.updated' && !started) {
      continue;
    } else if (!started) {
      if (event.type === 'turn.terminal' && event.status === 'failed' && isRecord(event.failure) && event.failure.class === 'gatekeeper') { terminal = true; continue; }
      throw new Error(`turn[${i}]: event before start`);
    }
    if (event.type === 'turn.terminal') {
      terminal = true;
    }
  }
  if (!terminal || (!started && !(events.length === 1 && isRecord(events[0]) && isRecord(events[0].failure) && events[0].failure.class === 'gatekeeper'))) {
    throw new Error('turn: missing start or terminal');
  }
}

/** Non-throwing single-event check for callers that record structured verdicts. */
export function checkHandEvent(value: unknown): HandCheckResult<HandEvent> {
  try {
    validateHandEvent(value);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Non-throwing single-turn stream check returning the validated terminal event on pass. */
export function checkHandTurn(events: unknown): HandCheckResult<HandTerminalEvent> {
  try {
    validateHandTurn(events);
    const terminal = events[events.length - 1] as HandTerminalEvent;
    return { ok: true, value: terminal };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
