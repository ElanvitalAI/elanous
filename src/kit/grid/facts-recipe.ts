// GRID-RECIPE-FACTS: gather public facts across many bodies with source+date on every value,
// "not found" on empty values, 5% recheck by a different body, and a grid-wide per-minute limit per source.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { carrierLock } from '../fleet-conductor/lend-chunk.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { parseUnionSpec } from '../union-spec/schema.js';
import type { Chunk } from './captain-live.js';
import { parseEnvelope, type WorkEnvelope } from './envelope.js';

export interface PublicSource {
  readonly id: string;
  readonly perMinute: number;
  readonly public: boolean;
}

export interface FactQuery {
  readonly id: string;
  readonly question: string;
  readonly sourceId: string;
}

export interface RawFactAnswer {
  readonly value?: string | null;
  readonly source?: string | null;
  readonly date?: string | null;
}

export interface FactRecord {
  readonly id: string;
  readonly sourceId: string;
  readonly value: string;
  readonly source: string;
  readonly date: string;
  readonly status: 'found' | 'not-found' | 'failed';
  readonly gatheredBy: string;
  readonly error?: string;
}

export interface FactRecheckRecord {
  readonly id: string;
  readonly sourceId: string;
  readonly gatheredBy: string;
  readonly recheckedBy: string;
  readonly recheckedAt: string;
  readonly value: string;
  readonly source: string;
  readonly date: string;
  readonly agrees: boolean;
  readonly status: 'ok' | 'failed';
  readonly error?: string;
}

export interface SourceRateStat {
  readonly requests: number;
  readonly perMinute: number;
  readonly maxInWindow: number;
}

export interface FactsGridResult {
  readonly ok: boolean;
  readonly facts: readonly FactRecord[];
  readonly rechecks: readonly FactRecheckRecord[];
  readonly rateStats: Readonly<Record<string, SourceRateStat>>;
  readonly error?: string;
}

export interface FactsGridPorts {
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
  readonly fetchFact: (body: string, query: FactQuery, source: PublicSource) => Promise<RawFactAnswer>;
}

interface FactsBook {
  facts: Record<string, FactRecord>;
  rechecks: Record<string, FactRecheckRecord>;
}

const PRIVATE_SOURCE = /(?:localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\.internal\b|\.local\b)/iu;

export function isPublicSource(source: PublicSource): boolean {
  if (!source || typeof source.id !== 'string' || !source.id.trim()) return false;
  if (source.public !== true) return false;
  if (!Number.isInteger(source.perMinute) || source.perMinute < 1) return false;
  if (redactSecretText(source.id) !== source.id) return false;
  if (PRIVATE_SOURCE.test(source.id)) return false;
  return true;
}

function putWhole(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}

function readBook(path: string): FactsBook {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<FactsBook>;
    return { facts: parsed.facts ?? {}, rechecks: parsed.rechecks ?? {} };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { facts: {}, rechecks: {} };
    throw e;
  }
}

/** Shared across all bodies in the grid so combined requests per source never exceed perMinute in any 60s window. */
export class GridSourceRateLimiter {
  private readonly limits = new Map<string, number>();
  private readonly windows = new Map<string, number[]>();
  private readonly totals = new Map<string, number>();
  private readonly maxSeen = new Map<string, number>();
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    sources: readonly PublicSource[],
    private readonly clock: { readonly now: () => number; readonly wait: (ms: number) => Promise<void> },
  ) {
    for (const s of sources) {
      if (!isPublicSource(s)) throw new Error(`Invalid or non-public source: ${s?.id ?? 'unknown'}`);
      if (this.limits.has(s.id)) throw new Error(`Duplicate source: ${s.id}`);
      this.limits.set(s.id, s.perMinute);
      this.windows.set(s.id, []);
      this.totals.set(s.id, 0);
      this.maxSeen.set(s.id, 0);
    }
  }

  async acquire(sourceId: string, start?: () => void): Promise<void> {
    const limit = this.limits.get(sourceId);
    if (limit === undefined) throw new Error(`Unknown source: ${sourceId}`);
    const prev = this.queues.get(sourceId) ?? Promise.resolve();
    const next = prev.then(async () => {
      const timestamps = this.windows.get(sourceId)!;
      for (;;) {
        const now = this.clock.now();
        while (timestamps.length > 0 && timestamps[0]! <= now - 60_000) timestamps.shift();
        if (timestamps.length < limit) {
          timestamps.push(now);
          this.totals.set(sourceId, (this.totals.get(sourceId) ?? 0) + 1);
          if (timestamps.length > (this.maxSeen.get(sourceId) ?? 0)) this.maxSeen.set(sourceId, timestamps.length);
          start?.();
          return;
        }
        const waitMs = Math.max(1, timestamps[0]! + 60_000 - now);
        await this.clock.wait(waitMs);
      }
    });
    this.queues.set(sourceId, next.catch(() => {}));
    return next;
  }

  stats(): Record<string, SourceRateStat> {
    const out: Record<string, SourceRateStat> = {};
    for (const [id, perMinute] of this.limits) {
      out[id] = { requests: this.totals.get(id) ?? 0, perMinute, maxInWindow: this.maxSeen.get(id) ?? 0 };
    }
    return out;
  }
}

export function normalizeFactAnswer(query: FactQuery, raw: RawFactAnswer, body: string): FactRecord {
  const source = typeof raw.source === 'string' ? raw.source.trim() : '';
  const date = typeof raw.date === 'string' ? raw.date.trim() : '';
  if (!source) {
    return { id: query.id, sourceId: query.sourceId, value: '', source: '', date, status: 'failed', gatheredBy: body, error: 'missing source' };
  }
  if (!date || Number.isNaN(Date.parse(date))) {
    return { id: query.id, sourceId: query.sourceId, value: '', source, date: '', status: 'failed', gatheredBy: body, error: 'missing or invalid date' };
  }
  const value = typeof raw.value === 'string' ? raw.value.trim() : '';
  if (!value || value.toLowerCase() === 'not found') {
    return { id: query.id, sourceId: query.sourceId, value: 'not found', source, date, status: 'not-found', gatheredBy: body };
  }
  return { id: query.id, sourceId: query.sourceId, value, source, date, status: 'found', gatheredBy: body };
}

export function selectRecheckIndices(count: number, fraction = 0.05): number[] {
  if (count <= 0 || fraction <= 0) return [];
  const target = Math.min(count, Math.ceil(count * fraction));
  const step = Math.max(1, Math.floor(count / target));
  const picked: number[] = [];
  for (let i = 0; i < count && picked.length < target; i += step) picked.push(i);
  for (let i = 0; i < count && picked.length < target; i++) if (!picked.includes(i)) picked.push(i);
  return picked;
}

export function loadFactsTemplate(root = runtimeRoot()) {
  const yaml = readFileSync(join(root, 'graphs/unions/templates/facts.yaml'), 'utf8');
  const parsed = parseUnionSpec(yaml);
  if (Array.isArray(parsed)) throw new Error(`Invalid facts.yaml template: ${parsed.map(r => r.message).join('; ')}`);
  return parsed;
}

export function makeFactsChunk(input: {
  batch: string;
  captain: string;
  base: string;
  places: number;
  tries: number;
  queries: readonly FactQuery[];
  shardSize?: number;
}): Chunk {
  loadFactsTemplate();
  if (!input.queries.length) throw new Error('makeFactsChunk requires at least one query');
  if (!Number.isInteger(input.places) || input.places < 2) throw new Error('makeFactsChunk requires at least 2 places for independent recheck');
  const shardSize = Math.max(1, input.shardSize ?? 5);
  const envelopes: WorkEnvelope[] = [];
  for (let i = 0; i < input.queries.length; i += shardSize) {
    const slice = input.queries.slice(i, i + shardSize);
    const envelope: WorkEnvelope = {
      schema: 'grid-envelope@1',
      kind: 'facts',
      verb: 'research',
      gives: 'data',
      do: `Gather public facts ${i + 1}-${i + slice.length} with source and date, or "not found" when empty. Queries: ${JSON.stringify(slice)}`,
      done: [
        { id: 'D1', text: 'Every fact value records a non-empty source and date.' },
        { id: 'D2', text: 'Any empty or missing fact value records "not found".' },
      ],
      inputs: [],
      write: [],
      skills: [],
      brain: 'fast',
      limits: { minutes: 30, gb: 4, tries: input.tries },
      result: 'JSON array of {id, value, source, date} per query',
      never: ['Do not omit source or date.', 'Do not exceed the source per-minute rate limit.'],
      ask: 'captain',
    };
    const checked = parseEnvelope(envelope);
    if (!checked.ok) throw new Error(`Invalid facts envelope: ${checked.errors.join('; ')}`);
    envelopes.push(checked.envelope);
  }
  return { batch: input.batch, captain: input.captain, base: input.base, places: input.places, tries: input.tries, envelopes };
}

export async function runFactsGrid(
  input: {
    readonly queries: readonly FactQuery[];
    readonly sources: readonly PublicSource[];
    readonly bodies: readonly string[];
    readonly stateFile?: string;
    readonly recheckFraction?: number;
  },
  ports: FactsGridPorts,
): Promise<FactsGridResult> {
  const { queries, sources, bodies, stateFile } = input;
  const recheckFraction = input.recheckFraction ?? 0.05;
  if (!queries.length) return { ok: false, facts: [], rechecks: [], rateStats: {}, error: 'no fact queries' };
  const uniqueBodies = [...new Set(bodies.map(b => b.trim()).filter(Boolean))];
  if (uniqueBodies.length < 2) return { ok: false, facts: [], rechecks: [], rateStats: {}, error: 'at least two distinct bodies are required' };
  if (new Set(queries.map(q => q.id)).size !== queries.length) return { ok: false, facts: [], rechecks: [], rateStats: {}, error: 'duplicate query id' };

  let limiter: GridSourceRateLimiter;
  try {
    limiter = new GridSourceRateLimiter(sources, ports);
  } catch (e) {
    return { ok: false, facts: [], rechecks: [], rateStats: {}, error: e instanceof Error ? e.message : String(e) };
  }
  const sourceById = new Map(sources.map(s => [s.id, s]));
  for (const q of queries) {
    if (!q.id.trim() || !q.question.trim() || !sourceById.has(q.sourceId)) {
      return { ok: false, facts: [], rechecks: [], rateStats: limiter.stats(), error: `invalid query or unknown source: ${q.id}` };
    }
  }

  const release = stateFile ? carrierLock(`${stateFile}.lock`) : () => {};
  if (!release) return { ok: false, facts: [], rechecks: [], rateStats: limiter.stats(), error: 'facts grid already running' };

  try {
    const book: FactsBook = stateFile ? readBook(stateFile) : { facts: {}, rechecks: {} };
    const save = () => { if (stateFile) putWhole(stateFile, book); };

    // Phase 1: gather all facts across multiple bodies, sharing the grid-wide per-source rate limiter.
    let cursor = 0;
    const worker = async (body: string) => {
      for (;;) {
        const index = cursor++;
        if (index >= queries.length) return;
        const query = queries[index]!;
        const existing = book.facts[query.id];
        if (existing && existing.status !== 'failed') continue;
        const source = sourceById.get(query.sourceId)!;
        let record: FactRecord;
        try {
          let pending!: Promise<RawFactAnswer>;
          await limiter.acquire(query.sourceId, () => { pending = ports.fetchFact(body, query, source); });
          const raw = await pending;
          record = normalizeFactAnswer(query, raw, body);
        } catch (e) {
          record = {
            id: query.id, sourceId: query.sourceId, value: '', source: '', date: '',
            status: 'failed', gatheredBy: body, error: e instanceof Error ? e.message : String(e),
          };
        }
        book.facts[query.id] = record;
        save();
      }
    };
    await Promise.all(uniqueBodies.map(worker));

    const facts = queries.map(q => book.facts[q.id]!);

    // Phase 2: recheck 5% of facts using a different body, through the same grid-wide rate limiter.
    const recheckIndices = selectRecheckIndices(queries.length, recheckFraction);
    await Promise.all(recheckIndices.map(async idx => {
      const query = queries[idx]!;
      const gathered = book.facts[query.id]!;
      const existing = book.rechecks[query.id];
      if (existing && existing.status === 'ok') return;
      const otherBody = uniqueBodies.find(b => b !== gathered.gatheredBy);
      if (!otherBody) {
        book.rechecks[query.id] = {
          id: query.id, sourceId: query.sourceId, gatheredBy: gathered.gatheredBy, recheckedBy: '',
          recheckedAt: new Date(ports.now()).toISOString(), value: '', source: '', date: '',
          agrees: false, status: 'failed', error: 'no other body available to recheck',
        };
        save();
        return;
      }
      const source = sourceById.get(query.sourceId)!;
      try {
        let pending!: Promise<RawFactAnswer>;
        await limiter.acquire(query.sourceId, () => { pending = ports.fetchFact(otherBody, query, source); });
        const raw = await pending;
        const norm = normalizeFactAnswer(query, raw, otherBody);
        const recheckedAt = new Date(ports.now()).toISOString();
        if (norm.status === 'failed') {
          book.rechecks[query.id] = {
            id: query.id, sourceId: query.sourceId, gatheredBy: gathered.gatheredBy, recheckedBy: otherBody,
            recheckedAt, value: '', source: norm.source, date: norm.date,
            agrees: false, status: 'failed', error: norm.error,
          };
        } else {
          const agrees = gathered.status !== 'failed' && norm.value === gathered.value;
          book.rechecks[query.id] = {
            id: query.id, sourceId: query.sourceId, gatheredBy: gathered.gatheredBy, recheckedBy: otherBody,
            recheckedAt, value: norm.value, source: norm.source, date: norm.date,
            agrees, status: agrees ? 'ok' : 'failed', ...(agrees ? {} : { error: 'recheck value mismatch' }),
          };
        }
      } catch (e) {
        book.rechecks[query.id] = {
          id: query.id, sourceId: query.sourceId, gatheredBy: gathered.gatheredBy, recheckedBy: otherBody,
          recheckedAt: new Date(ports.now()).toISOString(), value: '', source: '', date: '',
          agrees: false, status: 'failed', error: e instanceof Error ? e.message : String(e),
        };
      }
      save();
    }));

    const rechecks = recheckIndices.map(idx => book.rechecks[queries[idx]!.id]!);
    const rateStats = limiter.stats();
    const rateExceeded = Object.values(rateStats).some(s => s.maxInWindow > s.perMinute);
    const allFactsOk = facts.every(f => f.status !== 'failed' && f.source.length > 0 && f.date.length > 0);
    const allRechecksOk = rechecks.length >= Math.ceil(queries.length * recheckFraction) &&
      rechecks.every(r => r.status === 'ok' && r.agrees && r.recheckedBy !== r.gatheredBy);
    const ok = allFactsOk && allRechecksOk && !rateExceeded;
    return { ok, facts, rechecks, rateStats };
  } finally {
    release();
  }
}
