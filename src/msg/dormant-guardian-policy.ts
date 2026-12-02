// Decision policy only: callers must persist transitions atomically and dispatch effects via a durable outbox.
// Policy values: graphs/policies/dormant-guardian.yaml (reply_timeout_min) — read by name; a malformed pack is loud, never a silent default.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { dormantReroute, type RerouteInput } from './dormant-reroute.js';

export const DORMANT_GUARDIAN_POLICY_FILE = join(import.meta.dir, '../../graphs/policies/dormant-guardian.yaml');
export interface DormantGuardianPolicy { readonly replyTimeoutMs: number }
/** The policy pack is the only source of the numbers — a missing or malformed value throws (YAML-FIRST-RATCHET). */
export function readDormantGuardianPolicy(file: string = DORMANT_GUARDIAN_POLICY_FILE): DormantGuardianPolicy {
  const o = (parseYaml(readFileSync(file, 'utf8')) ?? {}) as Record<string, unknown>;
  const v = o.reply_timeout_min;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error('dormant-guardian.yaml: reply_timeout_min must be a number > 0');
  return { replyTimeoutMs: v * 60_000 };
}

export const DORMANT_REPLY_TIMEOUT_MS = readDormantGuardianPolicy().replyTimeoutMs;

/** Select requests only; reuse existing live-seat and release-proof exceptions without changing delivery. */
export function shouldRouteToDormantGuardian(
  message: RerouteInput,
  options: { isLive?: (address: string) => boolean } = {},
): boolean {
  const kind = message.kind?.trim().toLowerCase();
  const intent = message.intent?.trim().toLowerCase();
  if (kind !== 'request' && kind !== 'question' && intent !== 'request') return false;
  return dormantReroute(message, options) !== null;
}

/** Stable across retries; persistence and effect handlers must enforce uniqueness for this key. */
export function dormantGuardianRunId(messageId: number): string {
  if (!Number.isSafeInteger(messageId) || messageId <= 0) throw new Error('invalid message id');
  return `dormant-guardian:${messageId}`;
}

export type GuardianState = 'pending' | 'running' | 'replied' | 'escalated';
export type GuardianAction = 'dispatch' | 'escalate' | 'none';

/** Receipt/ack is deliberately not a reply. A failed dispatch stays pending and may be retried. */
export function dormantGuardianAction(input: {
  state: GuardianState;
  createdAtMs: number;
  nowMs: number;
  hasReply: boolean;
}): GuardianAction {
  if (!Number.isFinite(input.createdAtMs) || !Number.isFinite(input.nowMs)) throw new Error('invalid timestamp');
  if (input.hasReply || input.state === 'replied' || input.state === 'escalated') return 'none';
  if (input.nowMs >= input.createdAtMs + DORMANT_REPLY_TIMEOUT_MS) return 'escalate';
  return input.state === 'pending' ? 'dispatch' : 'none';
}
