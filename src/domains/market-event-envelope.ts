// MKT-EVENT-ENVELOPE (0.4.13 P1 · MARKET-EVENT-GRAPH.md §4·§7·§9):
// Market event envelope `event@1` stored directly as a SignalPool row (zero new ledgers).
//   - Fail-closed: events lacking valid source{kind, url, ref, fetched_at} are refused (0 rows written).
//   - Deterministic entity linking via `linkEntities(kgDb, text)` (kg-recall.ts).
//   - Novelty scoring and duplicate cluster folding via signal-dedup embeddings (cosineSim + SEMANTIC_DUP_THRESHOLD)
//     with deterministic Jaccard fallback (breaking-signals.ts `normalizeSignalText` + `isNearDuplicate`).
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { debug } from '../debug/log.js';
import { isNearDuplicate, normalizeSignalText } from './breaking-signals.js';
import { linkEntities } from './kg-recall.js';
import type { EmbedFn } from './knowledge.js';
import { cosineSim, SEMANTIC_DUP_THRESHOLD } from './signal-dedup.js';
import { SEVERITIES, SignalPool, type Severity, type Signal, type SignalSource } from './signal-pool.js';

export const MARKET_EVENT_ENVELOPE_SCHEMA = 'event@1' as const;

export const MARKET_EVENT_CLASSES = [
  'geopolitical',
  'policy',
  'macro-print',
  'filing',
  'price-move',
  'flow',
  'supply-chain',
  'social',
] as const;

export type MarketEventClass = (typeof MARKET_EVENT_CLASSES)[number];

const VALID_CLASSES = new Set<string>(MARKET_EVENT_CLASSES);
const VALID_SIGNAL_SOURCES = new Set<string>(['community', 'news', 'sns', 'market', 'regime', 'disclosure', 'other']);
const VALID_SEVERITIES = new Set<string>(SEVERITIES);
const ISO_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

export interface MarketEventSource {
  readonly kind: SignalSource;
  readonly url: string;
  readonly ref: string;
  readonly fetched_at: string;
}

export interface MarketEventEnvelopeInput {
  readonly id?: string;
  readonly observed_at: string;
  readonly occurred_at: string;
  readonly source?: Partial<MarketEventSource> | null;
  readonly class: MarketEventClass | string;
  readonly text: string;
  readonly headline?: string;
  readonly entities?: readonly string[];
  readonly expected?: number;
  readonly actual?: number;
  readonly surprise?: number;
  readonly severity?: Severity;
  readonly confidence?: number;
  readonly ttl_ms?: number;
}

export interface MarketEventEnvelope {
  readonly schema: typeof MARKET_EVENT_ENVELOPE_SCHEMA;
  readonly id: string;
  readonly observed_at: string;
  readonly occurred_at: string;
  readonly source: MarketEventSource;
  readonly class: MarketEventClass;
  readonly text: string;
  readonly headline?: string;
  readonly entities: readonly string[];
  readonly expected?: number;
  readonly actual?: number;
  readonly surprise?: number;
  readonly novelty: number;
  readonly cluster_id: string;
  readonly severity?: Severity;
  readonly confidence: number;
}

export type MarketEventRefusalCode =
  | 'missing-source'
  | 'invalid-source-kind'
  | 'invalid-source-url'
  | 'missing-source-ref'
  | 'invalid-source-fetched-at'
  | 'invalid-observed-at'
  | 'invalid-occurred-at'
  | 'invalid-class'
  | 'empty-text'
  | 'invalid-confidence'
  | 'invalid-severity'
  | 'invalid-numeric-field';

export type MarketEventValidationResult =
  | { readonly ok: true; readonly source: MarketEventSource; readonly eventClass: MarketEventClass; readonly confidence: number; readonly surprise?: number }
  | { readonly ok: false; readonly code: MarketEventRefusalCode; readonly reason: string };

export interface IngestMarketEventOpts {
  readonly pool: SignalPool;
  readonly kgDb: Database;
  readonly embed?: EmbedFn;
  readonly similarityThreshold?: number;
}

export type IngestMarketEventResult =
  | {
      readonly ok: true;
      readonly inserted: boolean;
      readonly folded: boolean;
      readonly method: 'embedding' | 'jaccard';
      readonly envelope: MarketEventEnvelope;
    }
  | {
      readonly ok: false;
      readonly code: MarketEventRefusalCode;
      readonly reason: string;
    };

export interface MarketEventClusterSummary {
  readonly cluster_id: string;
  readonly class: MarketEventClass;
  readonly representative_id: string;
  readonly member_ids: readonly string[];
  readonly member_count: number;
  readonly sources: readonly string[];
  readonly entities: readonly string[];
  readonly first_occurred_at: string;
  readonly last_observed_at: string;
  readonly max_novelty: number;
}

export interface BatchIngestMarketEventSummary {
  readonly total: number;
  readonly accepted: number;
  readonly inserted: number;
  readonly refused: number;
  readonly folded: number;
  readonly results: readonly IngestMarketEventResult[];
  readonly clusters: readonly MarketEventClusterSummary[];
}

function isValidIsoWithTimezone(value: unknown): value is string {
  return typeof value === 'string' && ISO_TZ_RE.test(value.trim()) && Number.isFinite(Date.parse(value.trim()));
}

function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function isOptionalFinite(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

function round4(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 10_000) / 10_000;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function jaccardSimilarity(a: string, b: string): number {
  const ta = new Set(normalizeSignalText(a));
  const tb = new Set(normalizeSignalText(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const token of ta) if (tb.has(token)) inter += 1;
  return inter / (ta.size + tb.size - inter);
}

/** Fail-closed validation of `event@1` envelope input (rejects missing source/url/fetched_at/ref or bad timestamps). */
export function validateMarketEventEnvelopeInput(input: MarketEventEnvelopeInput): MarketEventValidationResult {
  const src = input.source;
  if (!src || typeof src !== 'object') {
    return { ok: false, code: 'missing-source', reason: 'event@1 requires source{kind, url, ref, fetched_at}' };
  }
  if (typeof src.kind !== 'string' || !VALID_SIGNAL_SOURCES.has(src.kind)) {
    return { ok: false, code: 'invalid-source-kind', reason: `invalid source.kind: ${String(src.kind ?? '')}` };
  }
  if (!isValidHttpUrl(src.url)) {
    return { ok: false, code: 'invalid-source-url', reason: 'event@1 requires an http(s) source.url' };
  }
  if (typeof src.ref !== 'string' || !src.ref.trim()) {
    return { ok: false, code: 'missing-source-ref', reason: 'event@1 requires non-empty source.ref' };
  }
  if (!isValidIsoWithTimezone(src.fetched_at)) {
    return { ok: false, code: 'invalid-source-fetched-at', reason: 'event@1 requires ISO-8601 source.fetched_at with timezone' };
  }
  if (!isValidIsoWithTimezone(input.observed_at)) {
    return { ok: false, code: 'invalid-observed-at', reason: 'event@1 requires ISO-8601 observed_at with timezone' };
  }
  if (!isValidIsoWithTimezone(input.occurred_at)) {
    return { ok: false, code: 'invalid-occurred-at', reason: 'event@1 requires ISO-8601 occurred_at with timezone' };
  }
  if (typeof input.class !== 'string' || !VALID_CLASSES.has(input.class)) {
    return { ok: false, code: 'invalid-class', reason: `invalid event@1 class: ${String(input.class ?? '')}` };
  }
  if (typeof input.text !== 'string' || !input.text.trim()) {
    return { ok: false, code: 'empty-text', reason: 'event@1 requires non-empty text' };
  }
  const confidence = input.confidence ?? 0.7;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, code: 'invalid-confidence', reason: `confidence must be finite in [0, 1]: ${String(input.confidence)}` };
  }
  if (input.severity !== undefined && !VALID_SEVERITIES.has(input.severity)) {
    return { ok: false, code: 'invalid-severity', reason: `invalid severity: ${String(input.severity)}` };
  }
  if (!isOptionalFinite(input.expected) || !isOptionalFinite(input.actual) || !isOptionalFinite(input.surprise)) {
    return { ok: false, code: 'invalid-numeric-field', reason: 'expected, actual, and surprise must be finite numbers when provided' };
  }

  const surprise = input.surprise !== undefined
    ? input.surprise
    : input.expected !== undefined && input.actual !== undefined
      ? Number((input.actual - input.expected).toFixed(6))
      : undefined;

  return {
    ok: true,
    source: {
      kind: src.kind as SignalSource,
      url: src.url.trim(),
      ref: src.ref.trim(),
      fetched_at: src.fetched_at.trim(),
    },
    eventClass: input.class as MarketEventClass,
    confidence: round4(confidence),
    ...(surprise !== undefined ? { surprise } : {}),
  };
}

/** Deterministic entity linking over kg_nodes via `linkEntities`, merged with optional explicit ids and sorted. */
export function resolveEnvelopeEntities(kgDb: Database, text: string, headline?: string, explicit?: readonly string[]): string[] {
  const combined = headline?.trim() ? `${headline.trim()}\n${text.trim()}` : text.trim();
  const linked = linkEntities(kgDb, combined);
  const extras = (explicit ?? []).map((id) => id.trim()).filter(Boolean);
  return [...new Set([...linked, ...extras])].sort();
}

function deterministicEventId(input: MarketEventEnvelopeInput, source: MarketEventSource, eventClass: MarketEventClass): string {
  const explicit = input.id?.trim();
  if (explicit) return explicit;
  const payload = `${MARKET_EVENT_ENVELOPE_SCHEMA}|${eventClass}|${input.occurred_at.trim()}|${source.url}|${source.ref}|${input.text.trim()}`;
  return `evt:${sha256Hex(payload).slice(0, 16)}`;
}

function deterministicClusterId(eventClass: MarketEventClass, entities: readonly string[], text: string): string {
  const tokens = [...new Set(normalizeSignalText(text))].sort().slice(0, 16).join(' ');
  const key = `${MARKET_EVENT_ENVELOPE_SCHEMA}|${eventClass}|${entities.join(',')}|${tokens}`;
  return `cl:${sha256Hex(key).slice(0, 12)}`;
}

/** Parse a stored `event@1` envelope from a SignalPool row (null for non-envelope rows). */
export function parseStoredEventEnvelope(signal: Signal): MarketEventEnvelope | null {
  if (signal.envelopeSchema !== MARKET_EVENT_ENVELOPE_SCHEMA || !signal.envelopeJson) return null;
  try {
    const parsed = JSON.parse(signal.envelopeJson) as Partial<MarketEventEnvelope>;
    if (parsed.schema !== MARKET_EVENT_ENVELOPE_SCHEMA || typeof parsed.id !== 'string' || typeof parsed.cluster_id !== 'string') {
      return null;
    }
    return parsed as MarketEventEnvelope;
  } catch {
    return null;
  }
}

function candidateText(envelope: { headline?: string; text: string }): string {
  return envelope.headline?.trim() ? `${envelope.headline.trim()} ${envelope.text.trim()}` : envelope.text.trim();
}

function sharedEntityOverlap(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const setA = new Set(a);
  return b.some((entity) => setA.has(entity));
}

async function resolveClusterAndNovelty(
  existing: readonly MarketEventEnvelope[],
  incoming: { eventClass: MarketEventClass; entities: readonly string[]; text: string; headline?: string },
  opts: { embed?: EmbedFn; similarityThreshold?: number },
): Promise<{ clusterId: string; novelty: number; folded: boolean; method: 'embedding' | 'jaccard' }> {
  const incomingBody = candidateText(incoming);
  if (existing.length === 0) {
    return {
      clusterId: deterministicClusterId(incoming.eventClass, incoming.entities, incomingBody),
      novelty: 1,
      folded: false,
      method: opts.embed ? 'embedding' : 'jaccard',
    };
  }

  const threshold = opts.similarityThreshold ?? SEMANTIC_DUP_THRESHOLD;
  if (opts.embed) {
    try {
      const texts = [incomingBody, ...existing.map(candidateText)];
      const embedded = await Promise.all(texts.map((text) => opts.embed!(text)));
      const incomingVec = embedded[0]?.vector;
      if (incomingVec) {
        let bestSim = 0;
        let bestRow: MarketEventEnvelope | null = null;
        for (let i = 0; i < existing.length; i += 1) {
          const row = existing[i]!;
          const vec = embedded[i + 1]?.vector;
          if (!vec) continue;
          const sim = Math.max(0, Math.min(1, cosineSim(incomingVec, vec)));
          if (sim > bestSim) {
            bestSim = sim;
            bestRow = row;
          }
        }
        if (bestRow && bestSim >= threshold) {
          return {
            clusterId: bestRow.cluster_id,
            novelty: round4(1 - bestSim),
            folded: true,
            method: 'embedding',
          };
        }
        return {
          clusterId: deterministicClusterId(incoming.eventClass, incoming.entities, incomingBody),
          novelty: round4(1 - bestSim),
          folded: false,
          method: 'embedding',
        };
      }
    } catch {
      /* fail-soft to deterministic Jaccard fallback */
    }
  }

  let bestSim = 0;
  let bestMatch: MarketEventEnvelope | null = null;
  for (const row of existing) {
    const existingBody = candidateText(row);
    const sim = jaccardSimilarity(incomingBody, existingBody);
    const nearDup = isNearDuplicate(incomingBody, existingBody)
      || (row.class === incoming.eventClass && sharedEntityOverlap(row.entities, incoming.entities) && isNearDuplicate(incomingBody, existingBody, 0.4));
    if (sim > bestSim) bestSim = sim;
    if (nearDup && (!bestMatch || sim > jaccardSimilarity(incomingBody, candidateText(bestMatch)))) {
      bestMatch = row;
    }
  }

  if (bestMatch) {
    const matchedSim = Math.max(bestSim, jaccardSimilarity(incomingBody, candidateText(bestMatch)));
    return {
      clusterId: bestMatch.cluster_id,
      novelty: round4(1 - matchedSim),
      folded: true,
      method: 'jaccard',
    };
  }

  return {
    clusterId: deterministicClusterId(incoming.eventClass, incoming.entities, incomingBody),
    novelty: round4(1 - bestSim),
    folded: false,
    method: 'jaccard',
  };
}

/** Validate, link entities, compute novelty/cluster_id, and persist an `event@1` row into SignalPool (no new ledger). */
export async function ingestMarketEvent(
  input: MarketEventEnvelopeInput,
  opts: IngestMarketEventOpts,
): Promise<IngestMarketEventResult> {
  const checked = validateMarketEventEnvelopeInput(input);
  if (!checked.ok) {
    debug.log('market.event', 'refused', { id: input.id ?? null, code: checked.code, reason: checked.reason });
    return checked;
  }

  const id = deterministicEventId(input, checked.source, checked.eventClass);
  const existingSignal = opts.pool.getSignal(id);
  const existingEnvelope = existingSignal ? parseStoredEventEnvelope(existingSignal) : null;
  if (existingEnvelope) {
    return {
      ok: true,
      inserted: false,
      folded: opts.pool.dedupGroupCount(existingEnvelope.cluster_id) > 1,
      method: opts.embed ? 'embedding' : 'jaccard',
      envelope: existingEnvelope,
    };
  }

  const entities = resolveEnvelopeEntities(opts.kgDb, input.text, input.headline, input.entities);
  const priorEnvelopes = opts.pool
    .listByEnvelopeSchema(MARKET_EVENT_ENVELOPE_SCHEMA)
    .map(parseStoredEventEnvelope)
    .filter((env): env is MarketEventEnvelope => env !== null);

  const cluster = await resolveClusterAndNovelty(
    priorEnvelopes,
    { eventClass: checked.eventClass, entities, text: input.text.trim(), headline: input.headline?.trim() },
    { embed: opts.embed, similarityThreshold: opts.similarityThreshold },
  );

  const envelope: MarketEventEnvelope = {
    schema: MARKET_EVENT_ENVELOPE_SCHEMA,
    id,
    observed_at: input.observed_at.trim(),
    occurred_at: input.occurred_at.trim(),
    source: checked.source,
    class: checked.eventClass,
    text: input.text.trim(),
    ...(input.headline?.trim() ? { headline: input.headline.trim() } : {}),
    entities,
    ...(input.expected !== undefined ? { expected: input.expected } : {}),
    ...(input.actual !== undefined ? { actual: input.actual } : {}),
    ...(checked.surprise !== undefined ? { surprise: checked.surprise } : {}),
    novelty: cluster.novelty,
    cluster_id: cluster.clusterId,
    ...(input.severity !== undefined ? { severity: input.severity } : {}),
    confidence: checked.confidence,
  };

  const primaryAsset = entities.find((entity) => entity.startsWith('company:')) ?? entities[0];
  const signal: Signal = {
    eventId: envelope.id,
    source: envelope.source.kind,
    ...(primaryAsset ? { asset: primaryAsset } : {}),
    observedAt: envelope.occurred_at,
    collectedAt: envelope.observed_at,
    origin: envelope.source.ref,
    evidenceUrl: envelope.source.url,
    trust: envelope.confidence,
    ...(envelope.severity ? { severity: envelope.severity } : {}),
    ...(input.ttl_ms !== undefined ? { ttlMs: input.ttl_ms } : {}),
    dedupGroup: envelope.cluster_id,
    raw: candidateText(envelope),
    envelopeSchema: MARKET_EVENT_ENVELOPE_SCHEMA,
    eventClass: envelope.class,
    entities: [...envelope.entities],
    novelty: envelope.novelty,
    envelopeJson: JSON.stringify(envelope),
  };

  const { inserted } = opts.pool.ingest(signal);
  debug.log('market.event', 'ingested', {
    id: envelope.id,
    class: envelope.class,
    novelty: envelope.novelty,
    entities: envelope.entities,
    clusterId: envelope.cluster_id,
    folded: cluster.folded,
    method: cluster.method,
    inserted,
  });

  return {
    ok: true,
    inserted,
    folded: cluster.folded,
    method: cluster.method,
    envelope,
  };
}

/** Fold stored `event@1` SignalPool rows by `cluster_id` into deterministic cluster summaries. */
export function listEventClusters(pool: SignalPool, limit = 500): MarketEventClusterSummary[] {
  const envelopes = pool
    .listByEnvelopeSchema(MARKET_EVENT_ENVELOPE_SCHEMA, limit)
    .map(parseStoredEventEnvelope)
    .filter((env): env is MarketEventEnvelope => env !== null);

  const grouped = new Map<string, MarketEventEnvelope[]>();
  for (const env of envelopes) {
    const list = grouped.get(env.cluster_id) ?? [];
    list.push(env);
    grouped.set(env.cluster_id, list);
  }

  const summaries: MarketEventClusterSummary[] = [];
  for (const [clusterId, members] of grouped.entries()) {
    const rep = members[0]!;
    const entitySet = new Set<string>();
    const sourceSet = new Set<string>();
    let firstOccurred = rep.occurred_at;
    let lastObserved = rep.observed_at;
    let maxNovelty = rep.novelty;
    for (const m of members) {
      for (const e of m.entities) entitySet.add(e);
      sourceSet.add(`${m.source.ref}:${m.source.url}`);
      if (m.occurred_at < firstOccurred) firstOccurred = m.occurred_at;
      if (m.observed_at > lastObserved) lastObserved = m.observed_at;
      if (m.novelty > maxNovelty) maxNovelty = m.novelty;
    }
    summaries.push({
      cluster_id: clusterId,
      class: rep.class,
      representative_id: rep.id,
      member_ids: members.map((m) => m.id),
      member_count: members.length,
      sources: [...sourceSet].sort(),
      entities: [...entitySet].sort(),
      first_occurred_at: firstOccurred,
      last_observed_at: lastObserved,
      max_novelty: maxNovelty,
    });
  }
  return summaries;
}

/** Sequentially ingest a batch of market events into SignalPool (preserving cluster order) and summarize. */
export async function ingestMarketEventBatch(
  inputs: readonly MarketEventEnvelopeInput[],
  opts: IngestMarketEventOpts,
): Promise<BatchIngestMarketEventSummary> {
  const results: IngestMarketEventResult[] = [];
  let accepted = 0;
  let inserted = 0;
  let refused = 0;
  let folded = 0;
  for (const item of inputs) {
    const res = await ingestMarketEvent(item, opts);
    results.push(res);
    if (res.ok) {
      accepted += 1;
      if (res.inserted) inserted += 1;
      if (res.folded) folded += 1;
    } else {
      refused += 1;
    }
  }
  return {
    total: inputs.length,
    accepted,
    inserted,
    refused,
    folded,
    results,
    clusters: listEventClusters(opts.pool),
  };
}
