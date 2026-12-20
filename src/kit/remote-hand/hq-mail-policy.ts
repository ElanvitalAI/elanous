// REMOTE-SEAT-MAIL-HQ — the numbers of the remote seat mail link (hq-mail.yaml). Unreadable YAML → the same numbers in code.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface HqMailPolicy {
  readonly holderTtlSeconds: number;
  readonly holderAskMinMs: number;
  readonly keepaliveMs: number;
  readonly silenceMs: number;
  readonly bellDebounceMs: number;
  readonly reconnectInitialMs: number;
  readonly reconnectMaxMs: number;
  readonly connectTimeoutMs: number;
  readonly offlineReadMs: number;
  readonly writeBatchMs: number;
  readonly outboxMaxItems: number;
  readonly trappedReplayMaxAgeMs: number;
}

/** The guard numbers when the YAML is unreadable — the same as hq-mail.yaml (never «no limit»). */
export const FALLBACK_HQ_MAIL_POLICY: HqMailPolicy = {
  holderTtlSeconds: 60, holderAskMinMs: 5_000,
  keepaliveMs: 15_000, silenceMs: 45_000, bellDebounceMs: 250, reconnectInitialMs: 1_000, reconnectMaxMs: 60_000,
  connectTimeoutMs: 8_000, offlineReadMs: 60_000, writeBatchMs: 1_000, outboxMaxItems: 2_000, trappedReplayMaxAgeMs: 48 * 3_600_000,
};

function positive(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) throw new Error(`hq-mail.yaml: ${field} must be a positive number`);
  return raw;
}

export function parseHqMailPolicy(text: string): HqMailPolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('hq-mail.yaml: not a mapping');
  if (raw.version !== 1) throw new Error('hq-mail.yaml: version must be 1');
  const keepaliveMs = positive(raw.keepaliveSeconds, 'keepaliveSeconds') * 1000;
  const silenceMs = positive(raw.silenceSeconds, 'silenceSeconds') * 1000;
  if (silenceMs <= keepaliveMs) throw new Error('hq-mail.yaml: silenceSeconds must exceed keepaliveSeconds');
  const reconnectInitialMs = positive(raw.reconnectInitialMs, 'reconnectInitialMs');
  const reconnectMaxMs = positive(raw.reconnectMaxMs, 'reconnectMaxMs');
  if (reconnectMaxMs < reconnectInitialMs) throw new Error('hq-mail.yaml: reconnectMaxMs must be >= reconnectInitialMs');
  return {
    holderTtlSeconds: Math.max(1, Math.min(3600, Math.floor(positive(raw.holderTtlSeconds, 'holderTtlSeconds')))),
    holderAskMinMs: Math.max(1, Math.min(reconnectMaxMs, positive(raw.holderAskMinMs, 'holderAskMinMs'))),
    keepaliveMs, silenceMs, reconnectInitialMs, reconnectMaxMs,
    bellDebounceMs: positive(raw.bellDebounceMs, 'bellDebounceMs'),
    connectTimeoutMs: positive(raw.connectTimeoutMs, 'connectTimeoutMs'),
    offlineReadMs: positive(raw.offlineReadSeconds, 'offlineReadSeconds') * 1000,
    writeBatchMs: positive(raw.writeBatchMs, 'writeBatchMs'),
    outboxMaxItems: Math.floor(positive(raw.outboxMaxItems, 'outboxMaxItems')),
    trappedReplayMaxAgeMs: positive(raw.trappedReplayMaxAgeHours, 'trappedReplayMaxAgeHours') * 3_600_000,
  };
}

export const hqMailPolicyPath = (): string => join(import.meta.dir, 'hq-mail.yaml');

let memo: { mtimeMs: number; policy: HqMailPolicy } | undefined;
export function liveHqMailPolicy(path: string = hqMailPolicyPath()): HqMailPolicy {
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (memo?.mtimeMs === mtimeMs) return memo.policy;
    const policy = parseHqMailPolicy(readFileSync(path, 'utf8'));
    memo = { mtimeMs, policy };
    return policy;
  } catch { return FALLBACK_HQ_MAIL_POLICY; }
}
