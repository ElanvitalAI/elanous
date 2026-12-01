// MSG-THREAD-AUTO (0.4.7 P1 · OP/claude):
// Structured-field automatic thread binding for actor-to-actor mail.
// - Never parses or regex-matches message body text.
// - Matches an open request from (to -> from) sharing a structured ref (cell:/pr:) within policy window_ms.
// - Automatically assigns correlationId on structured requests and binds replyTo + correlationId on new-mail replies.
import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export interface MsgThreadAutoPolicy {
  readonly version: number;
  readonly windowMs: number;
  readonly requestIntents: readonly string[];
  readonly structuredRefPrefixes: readonly string[];
  readonly requireSameCounterparty: boolean;
  readonly autoAssignRequestCorrelation: boolean;
}

export interface AutoThreadResolution {
  readonly replyTo?: number;
  readonly correlationId?: string;
  readonly autoBound: boolean;
  readonly matchedRequestId?: number;
  readonly matchedRef?: string;
}

const MODULE_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const policyCache = new Map<string, MsgThreadAutoPolicy>();

export function defaultMsgThreadAutoPolicyPath(repoRoot = MODULE_REPO_ROOT): string {
  return join(resolve(repoRoot), 'graphs', 'policies', 'msg-thread-auto.yaml');
}

export function loadMsgThreadAutoPolicy(policyPath = defaultMsgThreadAutoPolicyPath()): MsgThreadAutoPolicy {
  const abs = resolve(policyPath);
  const cached = policyCache.get(abs);
  if (cached) return cached;
  const raw = parseYaml(readFileSync(abs, 'utf8')) as Record<string, unknown>;
  const windowMs = Number(raw.window_ms);
  if (!Number.isFinite(windowMs) || windowMs <= 0) { // 출처: graphs/policies/msg-thread-auto.yaml
    throw new Error('msg-thread-auto policy window_ms must be > 0');
  }
  const requestIntents = Array.isArray(raw.request_intents)
    ? raw.request_intents.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : [];
  const structuredRefPrefixes = Array.isArray(raw.structured_ref_prefixes)
    ? raw.structured_ref_prefixes.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : [];
  const policy: MsgThreadAutoPolicy = {
    version: Number(raw.version ?? 1),
    windowMs,
    requestIntents,
    structuredRefPrefixes,
    requireSameCounterparty: raw.require_same_counterparty !== false,
    autoAssignRequestCorrelation: raw.auto_assign_request_correlation !== false,
  };
  policyCache.set(abs, policy);
  return policy;
}

/** Extract normalized structured thread refs (e.g. `cell:FOO`, `pr:123`) strictly from `refs`, never from body prose. */
export function extractStructuredThreadRefs(
  refs: readonly string[] | undefined,
  prefixes: readonly string[],
): string[] {
  if (!refs || refs.length === 0 || prefixes.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of refs) {
    if (typeof raw !== 'string') continue;
    const token = raw.trim();
    if (!token) continue;
    const lower = token.toLowerCase();
    for (const prefix of prefixes) {
      if (lower.startsWith(prefix.toLowerCase()) && token.length > prefix.length) {
        const canonical = `${prefix.toLowerCase()}${token.slice(prefix.length)}`;
        if (!seen.has(canonical)) {
          seen.add(canonical);
          out.push(canonical);
        }
        break;
      }
    }
  }
  return out;
}

function parseStoredRefs(refsJson: string | null | undefined): string[] {
  if (!refsJson) return [];
  try {
    const parsed = JSON.parse(refsJson) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Resolve automatic thread binding (`replyTo` + `correlationId`) for an incoming message insert:
 * 1. If `replyTo` is already explicit, preserve caller's explicit threading.
 * 2. Look for the latest open request sent from `to` -> `from` within `policy.windowMs` sharing
 *    at least one structured ref (`cell:` / `pr:`). If found, auto-bind `replyTo` and `correlationId`
 *    (backfilling the parent request's `correlation_id` if it was previously null).
 * 3. Otherwise, if the outgoing message itself is a structured request without `correlationId`,
 *    assign a fresh correlation token (`thr-<uuid>`) so subsequent replies correlate cleanly.
 */
export function resolveAutoThread(
  db: Database,
  input: {
    readonly from: string;
    readonly to: string;
    readonly intent: string;
    readonly refs?: readonly string[];
    readonly replyTo?: number;
    readonly correlationId?: string;
    readonly createdAtMs: number;
    readonly policyPath?: string;
  },
): AutoThreadResolution {
  if (input.replyTo !== undefined) {
    return { replyTo: input.replyTo, correlationId: input.correlationId, autoBound: false };
  }

  let policy: MsgThreadAutoPolicy;
  try {
    policy = loadMsgThreadAutoPolicy(input.policyPath);
  } catch {
    return { replyTo: input.replyTo, correlationId: input.correlationId, autoBound: false };
  }

  const incomingRefs = extractStructuredThreadRefs(input.refs, policy.structuredRefPrefixes);
  if (incomingRefs.length === 0) {
    return { replyTo: input.replyTo, correlationId: input.correlationId, autoBound: false };
  }
  const incomingSet = new Set(incomingRefs);

  // Query recent open requests from counterparty (to -> from) within policy.windowMs.
  const cutoffIso = new Date(input.createdAtMs - policy.windowMs).toISOString();
  if (policy.requestIntents.length > 0 && input.from !== input.to) {
    const placeholders = policy.requestIntents.map(() => '?').join(', ');
    const sql = policy.requireSameCounterparty
      ? `SELECT id, refs_json, correlation_id, created_at
           FROM msg_messages
          WHERE sender = ? AND recipient = ?
            AND reply_to IS NULL
            AND intent IN (${placeholders})
            AND refs_json IS NOT NULL
            AND created_at >= ?
            AND (expires_at IS NULL OR expires_at > ?)
          ORDER BY id DESC`
      : `SELECT id, refs_json, correlation_id, created_at
           FROM msg_messages
          WHERE recipient = ?
            AND reply_to IS NULL
            AND intent IN (${placeholders})
            AND refs_json IS NOT NULL
            AND created_at >= ?
            AND (expires_at IS NULL OR expires_at > ?)
          ORDER BY id DESC`;
    const nowIso = new Date(input.createdAtMs).toISOString();
    const params = policy.requireSameCounterparty
      ? [input.to, input.from, ...policy.requestIntents, cutoffIso, nowIso]
      : [input.from, ...policy.requestIntents, cutoffIso, nowIso];
    const candidates = db.query(sql).all(...params) as Array<{
      id: number;
      refs_json: string | null;
      correlation_id: string | null;
      created_at: string;
    }>;

    for (const candidate of candidates) {
      const candMs = Date.parse(candidate.created_at);
      if (!Number.isFinite(candMs) || input.createdAtMs - candMs > policy.windowMs || candMs > input.createdAtMs) {
        continue;
      }
      const candRefs = extractStructuredThreadRefs(parseStoredRefs(candidate.refs_json), policy.structuredRefPrefixes);
      const overlap = candRefs.find((r) => incomingSet.has(r));
      if (!overlap) continue;
      // If caller already supplied a different explicit correlationId, do not cross-bind threads.
      if (input.correlationId && candidate.correlation_id && input.correlationId !== candidate.correlation_id) {
        continue;
      }
      const corr = input.correlationId ?? candidate.correlation_id ?? `thr-${candidate.id}`;
      if (!candidate.correlation_id) {
        db.query('UPDATE msg_messages SET correlation_id = ? WHERE id = ? AND correlation_id IS NULL').run(corr, candidate.id);
      }
      return {
        replyTo: candidate.id,
        correlationId: corr,
        autoBound: true,
        matchedRequestId: candidate.id,
        matchedRef: overlap,
      };
    }
  }

  // No open request matched: if this message is itself a structured request, auto-assign a correlationId.
  if (
    !input.correlationId
    && policy.autoAssignRequestCorrelation
    && policy.requestIntents.includes(input.intent)
  ) {
    return {
      replyTo: undefined,
      correlationId: `thr-${randomUUID().slice(0, 12)}`,
      autoBound: false,
    };
  }

  return { replyTo: undefined, correlationId: input.correlationId, autoBound: false };
}
